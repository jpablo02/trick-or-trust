/**
 * Bootstrap and request header sizes (Requirements 5.8, 1.1).
 * The real app runs on the real Node HTTP server, on a free port of 127.0.0.1.
 * The facilitator is a spy and no key exists: test keys are generated at run time and never printed.
 */
import { generateKeyPairSync } from 'node:crypto';
import { request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jwkToDid, PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildGatekeeper, listen, nodeAdapters, MAX_REQUEST_HEADER_BYTES } from './adapters.js';
import type { RunningServer } from './adapters.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import { encodeApprovalChallenge, MAX_APPROVAL_BYTES, MAX_CHAIN_BYTES } from './gatekeeper/message.js';
import { PAYER, PAY_TO, REVIEWED_PAGE_PATH, fixturePages, spyFacilitator } from './x402.fixture.js';

const PAYMENT_SIGNATURE_TARGET = 1536;

function registryDid(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  // Public part only; the private part is dropped at once and never printed.
  const j = privateKey.export({ format: 'jwk' });
  const pub = { kty: 'EC', crv: 'P-256', x: j.x as string, y: j.y as string } as PublicJwk;
  const did = jwkToDid(pub);
  if (!did.ok) throw new Error('did');
  return did.value;
}

interface Reply {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

/** Raw GET with the exact headers given (fetch would add its own and hide the size). */
function rawGet(port: number, path: string, headers: Record<string, string>): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}

/** Bytes of the request line and headers as Node counts them against `maxHeaderSize`. */
function headerBytes(path: string, headers: Record<string, string>): number {
  let total = `GET ${path} HTTP/1.1\r\n`.length;
  for (const [k, v] of Object.entries(headers)) total += `${k}: ${v}\r\n`.length;
  return total + 2;
}

const header = (v: string | string[] | undefined): string => (Array.isArray(v) ? (v[0] ?? '') : (v ?? ''));

describe('bootstrap and header sizes (Requirements 5.8, 1.1)', () => {
  let dir: string;
  let config: Config;
  let running: RunningServer;
  const facilitator = spyFacilitator();

  const nonceOf = (challenge: string): string => /nonce=([A-Za-z0-9_-]{22})/.exec(challenge)?.[1] ?? '';

  /** A first request gives the requirements and a fresh Library nonce. */
  async function challenge(): Promise<{ nonce: string; accepted: Record<string, unknown> }> {
    const first = await rawGet(running.port, REVIEWED_PAGE_PATH, {});
    expect(first.status).toBe(402);
    const required = first.headers['payment-required'];
    const accepts = decodePaymentRequiredHeader(header(required)).accepts[0] as unknown as Record<string, unknown>;
    return { nonce: nonceOf(header(first.headers['ttt-challenge'])), accepted: accepts };
  }

  /** `PAYMENT-SIGNATURE` padded (in the signature field) to about `target` bytes. */
  function signature(acceptedReq: Record<string, unknown>, target: number): string {
    const build = (pad: number): string =>
      encodePaymentSignatureHeader({
        x402Version: 2,
        accepted: acceptedReq,
        payload: {
          signature: `0x${'ab'.repeat(65)}${'cd'.repeat(pad)}`,
          authorization: {
            from: PAYER,
            to: PAY_TO,
            value: String(acceptedReq['amount']),
            validAfter: '0',
            validBefore: '9999999999',
            nonce: `0x${'11'.repeat(32)}`,
          },
        },
      } as unknown as Parameters<typeof encodePaymentSignatureHeader>[0]);
    const base = build(0);
    const missing = Math.max(0, target - base.length);
    return build(Math.floor((missing * 3) / 4 / 2));
  }

  /** TTT-Chain of exactly `size` bytes with the grammar of the parser. */
  function chainHeader(nonce: string, size: number): string {
    const prefix = `v=1; nonce=${nonce}; person=`;
    const rest = size - prefix.length - '; binding='.length - '; agent='.length;
    const each = Math.floor(rest / 3);
    const person = 'p'.repeat(each);
    const binding = 'b'.repeat(each);
    const agent = 'a'.repeat(rest - 2 * each);
    return `${prefix}${person}; binding=${binding}; agent=${agent}`;
  }

  /** TTT-Approval of exactly `size` bytes with the grammar of the parser. */
  function approvalHeader(nonce: string, size: number): string {
    const enc = encodeApprovalChallenge({
      nonce,
      audience: config.origin,
      purpose: `ttt-pay/2 ${'x'.repeat(200)}`,
    });
    const prefix = `v=1; challenge=${enc}; answer=`;
    const rest = size - prefix.length - 2;
    const a = Math.floor(rest / 3);
    return `${prefix}${'h'.repeat(a)}.${'p'.repeat(a)}.${'s'.repeat(rest - 2 * a)}`;
  }

  const client = (): Record<string, string> => ({
    Host: `127.0.0.1:${running.port}`,
    'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
    Accept: 'text/markdown,text/html;q=0.9,*/*;q=0.8',
    'Accept-Encoding': 'gzip, deflate, br',
    'Accept-Language': 'en-US,en;q=0.9',
    Connection: 'close',
  });

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ttt-gatekeeper-'));
    const loaded = loadConfig({
      GATEKEEPER_PUBLIC_ORIGIN: 'http://localhost:8790',
      GATEKEEPER_PAY_TO: PAY_TO,
      GATEKEEPER_REGISTRY_DID: registryDid(),
      // Nothing listens here: a list lookup fails fast and closed.
      GATEKEEPER_REVOCATIONS_URL: 'http://127.0.0.1:9/v1/revocations',
      GATEKEEPER_DATA_DIR: dir,
    });
    if (!loaded.ok) throw new Error(loaded.error.variable);
    config = loaded.value;
    const gatekeeper = buildGatekeeper(config, nodeAdapters(), { pages: fixturePages(), facilitator });
    running = await listen(gatekeeper, config, { port: 0, hostname: '127.0.0.1' });
  });

  afterAll(async () => {
    await running.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('uses Base Sepolia test USDC and the 16 KiB Node header limit', () => {
    expect(config.network).toBe(PAYMENT_NETWORK);
    expect(config.asset).toBe(PAYMENT_ASSET);
    expect(MAX_REQUEST_HEADER_BYTES).toBe(16 * 1024);
  });

  it('serves the free routes with the default log size of 50', async () => {
    const res = await rawGet(running.port, '/api/log', client());
    expect(res.status).toBe(200);
    expect((JSON.parse(res.body) as { size: number }).size).toBe(50);
  });

  it('reads and decides a typical-size paid retry', async () => {
    const { nonce, accepted: req } = await challenge();
    const headers = {
      ...client(),
      'PAYMENT-SIGNATURE': signature(req, 900),
      'TTT-Chain': chainHeader(nonce, 2000),
    };
    const res = await rawGet(running.port, REVIEWED_PAGE_PATH, headers);
    expect(res.status).toBe(402);
    expect(header(res.headers['ttt-rejection'])).not.toBe('');
    expect(header(res.headers['ttt-rejection'])).not.toBe('oversized_message');
  });

  it('reads and decides a paid retry at the maximum sizes, below 16 KiB in total', async () => {
    const { nonce, accepted: req } = await challenge();
    const headers = {
      ...client(),
      'PAYMENT-SIGNATURE': signature(req, PAYMENT_SIGNATURE_TARGET),
      'TTT-Chain': chainHeader(nonce, MAX_CHAIN_BYTES),
      'TTT-Approval': approvalHeader(nonce, MAX_APPROVAL_BYTES),
    };
    expect(headers['TTT-Chain'].length).toBe(MAX_CHAIN_BYTES);
    expect(headers['TTT-Approval'].length).toBe(MAX_APPROVAL_BYTES);
    expect(headers['PAYMENT-SIGNATURE'].length).toBeGreaterThan(1400);
    const total = headerBytes(REVIEWED_PAGE_PATH, headers);
    expect(total).toBeGreaterThan(10 * 1024);
    expect(total).toBeLessThan(MAX_REQUEST_HEADER_BYTES);

    const res = await rawGet(running.port, REVIEWED_PAGE_PATH, headers);
    expect(res.status).not.toBe(431);
    // Decided by the pipeline: a closed-list rejection (the chain here is filler, so a rejection is expected).
    expect(res.status).toBe(402);
    const code = header(res.headers['ttt-rejection']);
    expect(code).not.toBe('');
    expect(code).not.toBe('oversized_message');
    expect(facilitator.calls.settle).toBe(0);
  });

  it('answers a clean 431 above the header limit', async () => {
    const { nonce, accepted: req } = await challenge();
    const headers = {
      ...client(),
      'PAYMENT-SIGNATURE': signature(req, PAYMENT_SIGNATURE_TARGET),
      'TTT-Chain': chainHeader(nonce, MAX_CHAIN_BYTES),
      'X-Padding': 'z'.repeat(MAX_REQUEST_HEADER_BYTES),
    };
    expect(headerBytes(REVIEWED_PAGE_PATH, headers)).toBeGreaterThan(MAX_REQUEST_HEADER_BYTES);
    const res = await rawGet(running.port, REVIEWED_PAGE_PATH, headers).catch(() => undefined);
    // Node answers 431 and closes; a reset of the socket before the reply is read is the only other clean end.
    if (res !== undefined) {
      expect(res.status).toBe(431);
      expect(res.body).not.toContain('PAYMENT');
    }
    // The server is still serving afterwards.
    const after = await rawGet(running.port, '/healthz', client());
    expect(after.status).toBe(200);
    expect(facilitator.calls.settle).toBe(0);
  });
});
