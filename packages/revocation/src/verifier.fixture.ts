// Test support only. Run-time keys (never printed), an in-memory file system and fake ports.
import { generateKeyPairSync } from 'node:crypto';
import {
  jwkToDid,
  signRevocationList,
  type Did,
  type PrivateJwk,
} from '@trick-or-trust/seal';
import type { FetchedList, RevocationPorts } from './verifier.js';

export interface TestOwner {
  readonly key: PrivateJwk;
  readonly did: Did;
}

export function newOwner(): TestOwner {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  const key: PrivateJwk = {
    kty: 'EC',
    crv: 'P-256',
    x: jwk.x as string,
    y: jwk.y as string,
    d: jwk.d as string,
  };
  const did = jwkToDid({ kty: 'EC', crv: 'P-256', x: key.x, y: key.y });
  if (!did.ok) throw new Error('did failed');
  return { key, did: did.value };
}

export async function signList(
  owner: TestOwner,
  version: number,
  ids: readonly string[],
  nowMs = 1_800_000_000_000,
): Promise<string> {
  const result = await signRevocationList(
    { ownerKey: owner.key, ownerDid: owner.did, ids, version },
    { clock: () => nowMs },
  );
  if (!result.ok) throw new Error(`sign failed: ${result.reason}`);
  return result.value.jws;
}

/** Flips one character of the signature part. */
export function tamper(jws: string): string {
  const last = jws.length - 2;
  const c = jws[last] === 'A' ? 'B' : 'A';
  return jws.slice(0, last) + c + jws.slice(last + 1);
}

export interface MemFs {
  readonly files: Map<string, string>;
  readonly modes: Map<string, number>;
  readonly writes: string[];
  failRead: boolean;
  failWrite: boolean;
  readonly port: RevocationPorts['fs'];
}

export function memFs(initial: Record<string, string> = {}): MemFs {
  const state: MemFs = {
    files: new Map(Object.entries(initial)),
    modes: new Map(),
    writes: [],
    failRead: false,
    failWrite: false,
    port: {
      read: async (path) => {
        if (state.failRead) throw new Error('read failed');
        return state.files.get(path);
      },
      writeAtomic: async (path, text, mode) => {
        if (state.failWrite) throw new Error('write failed');
        state.files.set(path, text);
        state.modes.set(path, mode);
        state.writes.push(text);
      },
    },
  };
  return state;
}

export function makePorts(
  fs: MemFs,
  fetchList: (did: string, signal: AbortSignal) => Promise<FetchedList | undefined>,
  clock: () => number = () => 1_800_000_000_000,
): RevocationPorts {
  return { fetchList, fs: fs.port, clock };
}

export const CACHE_PATH = '/store/revocation-cache.json';
export const BASE_URL = 'https://registry.example';
