/**
 * The edge of the Library: Node file system, `fetch`, clock, random and the HTTP server.
 * Everything that decides is injected into the pure modules; this file only connects the ports.
 *
 * The Library holds no private key. Nothing here prints a secret or a request header.
 */
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, open, rename, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import {
  createRevocationVerifier,
  MAX_CACHE_BYTES,
  MAX_FETCH_BYTES,
  REVOCATION_CACHE_FILE,
} from '@trick-or-trust/revocation';
import type { FetchedList, RevocationPorts, RevocationVerifier } from '@trick-or-trust/revocation';
import type { FacilitatorClient } from '@x402/core/server';
import type { Hono } from 'hono';
import { createApp } from './app.js';
import { ExpiringNonceStore, NonceBook } from './challenge.js';
import type { Config } from './config.js';
import { loadContentDir } from './content/load.js';
import type { Page } from './content/load.js';
import { AcceptedPayloads } from './gatekeeper/accepted.js';
import { DailyLedger } from './gatekeeper/ledger.js';
import { createVerifier } from './gatekeeper/verify.js';
import { createVerificationLog } from './log.js';
import type { VerificationLog } from './log.js';
import { registerPublicRoutes } from './public-routes.js';
import { httpFacilitator, priceTable } from './x402.js';

/** Node's own limit on the request line plus all headers. Written out so the limit is visible. */
export const MAX_REQUEST_HEADER_BYTES = 16 * 1024;

/** Extra seconds an approval nonce is remembered after the Library nonce it is tied to has expired. */
const APPROVAL_NONCE_GRACE_SECONDS = 60;

export interface Adapters {
  readonly clock: () => number;
  readonly randomBytes: (size: number) => Uint8Array;
  readonly fetch: typeof fetch;
  /** Directory with `<shelf>/<page>.md`. */
  readonly contentDir: string;
}

/** The real clock, CSPRNG, `fetch` and the `content` directory next to `src` or `dist`. */
export function nodeAdapters(): Adapters {
  return {
    clock: () => Date.now(),
    randomBytes: (size) => new Uint8Array(randomBytes(size)),
    fetch: (input, init) => fetch(input, init),
    contentDir: fileURLToPath(new URL('../content', import.meta.url)),
  };
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';
}

/** Reads at most `limit` bytes of a file. `undefined` when it does not exist. */
async function readLimited(path: string, limit: number): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(path, 'r');
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  try {
    const buffer = Buffer.alloc(limit);
    const { bytesRead } = await handle.read(buffer, 0, limit, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

async function writeAtomic(path: string, text: string, mode: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const handle = await open(tmp, 'w', mode);
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await chmod(tmp, mode);
    await rename(tmp, path);
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
}

/** Reads a body and stops after `limit` bytes; a longer body is returned cut, which the verifier then refuses. */
async function readBodyLimited(res: Response, limit: number): Promise<string> {
  if (res.body === null) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
      if (total > limit) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Ports of `packages/revocation` over Node `fs` and `fetch`. `revocationsUrl` is the full list URL; config resolves a base URL to it. */
export function revocationPorts(adapters: Pick<Adapters, 'clock' | 'fetch'>): RevocationPorts {
  return {
    async fetchList(did, signal, baseUrl): Promise<FetchedList | undefined> {
      try {
        const res = await adapters.fetch(`${baseUrl}?did=${encodeURIComponent(did)}`, {
          method: 'GET',
          signal,
          redirect: 'error',
          headers: { Accept: 'application/jose' },
        });
        return { status: res.status, body: await readBodyLimited(res, MAX_FETCH_BYTES) };
      } catch {
        return undefined;
      }
    },
    fs: {
      read: (path) => readLimited(path, MAX_CACHE_BYTES + 1),
      writeAtomic,
    },
    clock: adapters.clock,
  };
}

export interface GatekeeperOverrides {
  /** Tests give their own pages; the real content has none reviewed until the Owner says so. */
  readonly pages?: readonly Page[];
  readonly facilitator?: FacilitatorClient;
}

export interface Gatekeeper {
  readonly app: Hono;
  readonly log: VerificationLog;
  readonly revocations: RevocationVerifier;
}

/** Wires config, nonce book, ledger, revocation verifier, verifier, app and the free routes. Throws on bad content. */
export function buildGatekeeper(
  config: Config,
  adapters: Adapters = nodeAdapters(),
  overrides: GatekeeperOverrides = {},
): Gatekeeper {
  let pages: readonly Page[];
  if (overrides.pages !== undefined) {
    pages = overrides.pages;
  } else {
    const loaded = loadContentDir(adapters.contentDir);
    // The app refuses to start on a bad page. Only file names are named, never the text.
    if (loaded.errors.length > 0) throw new Error(`content: ${loaded.errors.join(', ')}`);
    pages = loaded.pages;
  }

  const clock = adapters.clock;
  const nonces = new NonceBook({ clock, lifetimeSeconds: config.nonceSeconds, randomBytes: adapters.randomBytes });
  const approvalNonces = new ExpiringNonceStore({
    clock,
    ttlSeconds: config.nonceSeconds + APPROVAL_NONCE_GRACE_SECONDS,
  });
  const accepted = new AcceptedPayloads({ clock });
  const ledger = new DailyLedger({ dir: config.dataDir, clock });
  const revocations = createRevocationVerifier(
    { baseUrl: config.revocationsUrl, cachePath: join(config.dataDir, REVOCATION_CACHE_FILE) },
    revocationPorts(adapters),
  );
  const table = priceTable(pages);
  const verifier = createVerifier({
    clock,
    config: {
      origin: config.origin,
      payTo: config.payTo,
      network: config.network,
      asset: config.asset,
      scheme: config.scheme,
      registryDid: config.registryDid,
    },
    nonces,
    revocations,
    ledger,
    approvalNonces,
    accepted,
    priceOf: (path) => table.get(path)?.price,
  });
  const log = createVerificationLog(config.logSize);

  const app = createApp({
    config,
    pages,
    nonces,
    verifier,
    accepted,
    facilitator: overrides.facilitator ?? httpFacilitator(config.facilitatorUrl),
    onDecision: (event) => log.record({ at: clock(), ...event }),
    registerFreeRoutes: (hono) =>
      registerPublicRoutes(hono, {
        origin: config.origin,
        network: config.network,
        asset: config.asset,
        pages,
        log,
      }),
  });
  return { app, log, revocations };
}

export interface ListenOptions {
  /** Default: the configured port. 0 picks a free one (tests). */
  readonly port?: number;
  readonly hostname?: string;
}

export interface RunningServer {
  readonly server: Server;
  readonly port: number;
  close(): Promise<void>;
}

/** Starts the real Node HTTP server. Over-long request headers get Node's own 431. */
export function listen(gatekeeper: Pick<Gatekeeper, 'app'>, config: Pick<Config, 'port'>, options: ListenOptions = {}): Promise<RunningServer> {
  return new Promise((resolve, reject) => {
    // `createServer` below makes this a plain HTTP/1.1 server; the library types allow an HTTP/2 one too.
    const server = serve(
      {
        createServer,
        fetch: gatekeeper.app.fetch,
        port: options.port ?? config.port,
        ...(options.hostname === undefined ? {} : { hostname: options.hostname }),
        serverOptions: { maxHeaderSize: MAX_REQUEST_HEADER_BYTES },
      },
      (info) => {
        server.off('error', reject);
        resolve({
          server,
          port: info.port,
          close: () =>
            new Promise<void>((done) => {
              server.close(() => done());
              server.closeAllConnections();
            }),
        });
      },
    ) as unknown as Server;
    server.once('error', reject);
  });
}

/** Ensures the data directory exists before the first request needs it. */
export async function prepareDataDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}
