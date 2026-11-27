// File-backed store for the latest signed revocation list of each owner (gatekeeper Requirement 12).
// One file per owner, named <sha256(did) hex>.jws, holding the JWS text unchanged. The Registry
// never signs, interprets or modifies a list: it only verifies it with the Seal and keeps it.
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { base64url } from 'jose';
import {
  acceptRevocationList,
  verifyRevocationList,
  type SignedRevocationList,
} from '@trick-or-trust/seal';

export const MAX_REVOCATION_OWNERS = 1000;
export const MAX_REVOCATION_FILE_BYTES = 100 * 1024;
export const MAX_REVOCATION_TOTAL_BYTES = 16 * 1024 * 1024;

const FILE_PATTERN = /^[0-9a-f]{64}\.jws$/;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

export interface RevocationStoreLimits {
  maxOwners: number;
  maxFileBytes: number;
  maxTotalBytes: number;
}

export const DEFAULT_REVOCATION_LIMITS: RevocationStoreLimits = {
  maxOwners: MAX_REVOCATION_OWNERS,
  maxFileBytes: MAX_REVOCATION_FILE_BYTES,
  maxTotalBytes: MAX_REVOCATION_TOTAL_BYTES,
};

export type RevocationPutResult =
  | { kind: 'stored' }
  | { kind: 'unchanged' }
  /** The stored version is not lower than the candidate (or same version, other content). */
  | { kind: 'conflict'; stored: number }
  /** The list does not verify for this DID, or exceeds the size bound. Nothing was stored. */
  | { kind: 'invalid' }
  /** A new owner or a larger entry would pass a cap. Nothing was evicted or stored. */
  | { kind: 'full' }
  /** A file for this owner exists but did not verify on start. It is left untouched. */
  | { kind: 'blocked' };

export interface RevocationStore {
  /** The stored JWS text for `did`, or undefined when unknown or not verified on start. */
  get(did: string): string | undefined;
  put(did: string, jws: string): Promise<RevocationPutResult>;
}

interface Entry {
  readonly jws: string;
  readonly parsed: SignedRevocationList;
}

export function revocationFileName(did: string): string {
  return `${createHash('sha256').update(did, 'utf8').digest('hex')}.jws`;
}

/** Reads `iss` from the payload of a compact JWS without verifying it. */
function peekIssuer(jws: string): string | undefined {
  const parts = jws.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const payload: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(base64url.decode(parts[1] as string)),
    );
    if (typeof payload !== 'object' || payload === null) return undefined;
    const iss = (payload as Record<string, unknown>)['iss'];
    return typeof iss === 'string' ? iss : undefined;
  } catch {
    return undefined;
  }
}

class Mutex {
  private tail: Promise<void> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn, fn);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/**
 * Opens (and creates) `<dataDir>/revocations/`, verifies every file with the Seal and serves only
 * the ones that verify. A file that fails is neither deleted nor rewritten. Rejects only on
 * I/O errors of the directory itself.
 */
export async function openRevocationStore(
  dataDir: string,
  limits: RevocationStoreLimits = DEFAULT_REVOCATION_LIMITS,
): Promise<RevocationStore> {
  const dir = join(dataDir, 'revocations');
  await mkdir(dir, { recursive: true, mode: DIR_MODE });

  const entries = new Map<string, Entry>(); // key: file name, only verified files
  const sizes = new Map<string, number>(); // every owner file on disk, verified or not
  const mutex = new Mutex();

  for (const name of await readdir(dir)) {
    if (!FILE_PATTERN.test(name)) continue;
    const path = join(dir, name);
    const info = await lstat(path);
    if (!info.isFile()) continue;
    sizes.set(name, info.size);
    if (info.size > limits.maxFileBytes) continue;
    let jws: string;
    try {
      jws = await readFile(path, 'utf8');
    } catch {
      continue;
    }
    const iss = peekIssuer(jws);
    if (iss === undefined || revocationFileName(iss) !== name) continue;
    const verified = await verifyRevocationList({ jws, expectedOwner: iss });
    if (verified.ok) entries.set(name, { jws, parsed: verified.value });
  }

  let total = 0;
  for (const size of sizes.values()) total += size;

  async function writeAtomic(name: string, jws: string): Promise<void> {
    const tmp = join(dir, `${name}.${randomBytes(8).toString('hex')}.tmp`);
    try {
      const handle = await open(tmp, 'wx', FILE_MODE);
      try {
        await handle.writeFile(jws, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(tmp, join(dir, name));
    } catch (error) {
      await unlink(tmp).catch(() => undefined);
      throw error;
    }
  }

  async function putLocked(did: string, jws: string): Promise<RevocationPutResult> {
    const name = revocationFileName(did);
    const size = Buffer.byteLength(jws, 'utf8');
    const verified = await verifyRevocationList({ jws, expectedOwner: did });
    if (!verified.ok || size > limits.maxFileBytes) return { kind: 'invalid' };

    const cached = entries.get(name);
    if (cached === undefined && sizes.has(name)) return { kind: 'blocked' };
    if (cached !== undefined) {
      const decision = acceptRevocationList(cached.parsed, verified.value);
      if (decision.kind === 'unchanged') return { kind: 'unchanged' };
      if (decision.kind === 'rollback') return { kind: 'conflict', stored: cached.parsed.version };
    } else if (sizes.size >= limits.maxOwners) {
      return { kind: 'full' };
    }
    const oldSize = sizes.get(name) ?? 0;
    if (total - oldSize + size > limits.maxTotalBytes) return { kind: 'full' };

    await writeAtomic(name, jws);
    entries.set(name, { jws, parsed: verified.value });
    sizes.set(name, size);
    total = total - oldSize + size;
    return { kind: 'stored' };
  }

  return {
    get(did: string): string | undefined {
      return entries.get(revocationFileName(did))?.jws;
    },
    put(did: string, jws: string): Promise<RevocationPutResult> {
      return mutex.run(() => putLocked(did, jws));
    },
  };
}
