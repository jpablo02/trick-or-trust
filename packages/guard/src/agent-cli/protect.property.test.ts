import { jwkToDid } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { exportJWK, generateKeyPair } from 'jose';
import { describe, expect, it } from 'vitest';
import type { Dpapi } from '../deps.js';
import { AGENT_KEY_FILE, BINDING_FILE } from '../keystore.js';
import {
  createFakeDpapi,
  createFakeProcess,
  createFakeRunner,
  createFakeTty,
  createMemoryFs,
  createVirtualClock,
} from '../testing/index.js';
import type { AgentCliDeps } from './init.js';
import { runProtect } from './protect.js';

const STORE = 'C:\\Users\\tester\\.trick-or-trust\\agent';
const KEY_PATH = `${STORE}\\${AGENT_KEY_FILE}`;
const BINDING_PATH = `${STORE}\\${BINDING_FILE}`;

interface PrivateJwkShape {
  kty: string;
  crv: string;
  x: string;
  y: string;
  d: string;
}

async function newKey(): Promise<PrivateJwkShape> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const { kty, crv, x, y, d } = await exportJWK(privateKey);
  return { kty, crv, x, y, d } as PrivateJwkShape;
}

function world(dpapi: Dpapi) {
  const fs = createMemoryFs({ platform: 'win32' });
  fs.seedDir(STORE);
  const tty = createFakeTty();
  const deps: AgentCliDeps = {
    fs,
    tty,
    clock: createVirtualClock(1_700_000_000_000, false),
    proc: createFakeProcess({ env: { SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\tester' } }),
    runner: createFakeRunner(),
  };
  return { fs, tty, deps, options: { store: STORE, dpapi } };
}

/** Behaves like the fake DPAPI, but `unprotect` call number `failAt` (1-based) fails. */
function flakyDpapi(failAt: number): Dpapi {
  const inner = createFakeDpapi();
  let n = 0;
  return {
    protect: (plain) => inner.protect(plain),
    unprotect: async (blob) => {
      n += 1;
      return n === failAt ? { ok: false, code: 'dpapi_failed' } : inner.unprotect(blob);
    },
  };
}

function hasKeyD(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasKeyD);
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).some(([k, v]) => k === 'd' || hasKeyD(v));
  }
  return false;
}

const BINDING_TEXT = '{"binding":"opaque"}\n';

describe('protect (property)', () => {
  // Feature: agent-key-store-protection, Property 9: Protect preserves identity, leaves no plaintext and is idempotent
  // **Validates: Requirements 7.2, 8.1, 8.2, 8.3, 8.4, 8.5, 8.8, 16.6**
  it('migrates V1 to V2 with the same DID, no plaintext d, and is idempotent', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(0), async () => {
        const jwk = await newKey();
        const did = jwkToDid({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } as never);
        expect(did.ok).toBe(true);
        const dpapi = createFakeDpapi();
        const { fs, deps, options } = world(dpapi);
        fs.seedFile(KEY_PATH, `${JSON.stringify({ v: 1, privateJwk: jwk })}\n`, 0o600);
        fs.seedFile(BINDING_PATH, BINDING_TEXT, 0o600);

        expect(await runProtect(deps, options)).toBe(0);

        const v2 = JSON.parse(fs.read(KEY_PATH) as string) as {
          v: number;
          did: string;
          publicJwk: Record<string, string>;
          blob: string;
        };
        expect(v2.v).toBe(2);
        expect(did.ok && v2.did).toBe(did.ok && did.value);
        expect(v2.publicJwk).toEqual({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y });

        const plain = await dpapi.unprotect(v2.blob);
        expect(plain.ok).toBe(true);
        const recovered = plain.ok ? JSON.parse(Buffer.from(plain.value, 'base64').toString('utf8')) : undefined;
        expect(recovered).toEqual(jwk);

        for (const path of fs.list()) {
          const text = fs.read(path);
          if (text === undefined) continue;
          expect(text).not.toContain(jwk.d);
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            continue;
          }
          expect(hasKeyD(parsed)).toBe(false);
        }
        expect(fs.read(BINDING_PATH)).toBe(BINDING_TEXT);

        const snapshot = new Map(fs.list().map((p) => [p, fs.read(p)]));
        expect(await runProtect(deps, options)).toBe(0);
        expect(new Map(fs.list().map((p) => [p, fs.read(p)]))).toEqual(snapshot);
      }),
      { numRuns: 100 },
    );
  }, 120_000);

  // Feature: agent-key-store-protection, Property 9: Protect preserves identity, leaves no plaintext and is idempotent
  // **Validates: Requirements 8.8**
  it('leaves the original V1 text when verification fails', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(1, 2), async (failAt) => {
        const jwk = await newKey();
        const { fs, deps, options } = world(flakyDpapi(failAt));
        const original = `${JSON.stringify({ v: 1, privateJwk: jwk })}\n`;
        fs.seedFile(KEY_PATH, original, 0o600);
        fs.seedFile(BINDING_PATH, BINDING_TEXT, 0o600);
        const before = fs.list().length;

        expect(await runProtect(deps, options)).toBe(1);

        expect(fs.read(KEY_PATH)).toBe(original);
        expect(fs.read(BINDING_PATH)).toBe(BINDING_TEXT);
        expect(fs.list()).toHaveLength(before);
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
