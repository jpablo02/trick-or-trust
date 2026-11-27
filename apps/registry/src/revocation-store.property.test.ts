import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { signRevocationList } from '@trick-or-trust/seal';
import { openRevocationStore, type RevocationPutResult } from './revocation-store.js';
import { createTestWallet, type TestWallet } from './test-wallet.js';

// Feature: gatekeeper, Property 10: Registry store
// Versions only rise, invalid lists are never stored, a simulated restart gives back the exact
// text, and a full store rejects a new owner and evicts nothing.
// **Validates: Requirements 12.2, 12.3, 12.4, 12.6, 12.7, 12.8**

const OWNERS = 5;
const OWNER_CAP = 3;
const ID_POOL = ['a', 'b', 'c', 'd', 'e'].map((c) => `urn:ttt:${c}`);

type Op =
  | { type: 'put'; owner: number; version: number; ids: number[] }
  | { type: 'foreign'; owner: number; signer: number; version: number }
  | { type: 'restart' };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      type: fc.constant('put' as const),
      owner: fc.integer({ min: 0, max: OWNERS - 1 }),
      version: fc.integer({ min: 1, max: 4 }),
      ids: fc.uniqueArray(fc.integer({ min: 0, max: ID_POOL.length - 1 }), { maxLength: 3 }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      type: fc.constant('foreign' as const),
      owner: fc.integer({ min: 0, max: OWNERS - 1 }),
      signer: fc.integer({ min: 0, max: OWNERS - 1 }),
      version: fc.integer({ min: 1, max: 4 }),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ type: 'restart' as const }) },
);

let wallets: TestWallet[] = [];

beforeAll(async () => {
  wallets = await Promise.all(Array.from({ length: OWNERS }, () => createTestWallet()));
});

async function sign(owner: TestWallet, ids: string[], version: number): Promise<string> {
  const signed = await signRevocationList(
    { ownerKey: owner.privateJwk, ownerDid: owner.did, ids, version },
    { clock: () => 1_700_000_000_000 },
  );
  if (!signed.ok) throw new Error('test: could not sign list');
  return signed.value.jws;
}

describe('Registry revocation store', () => {
  const dirs: string[] = [];
  afterAll(async () => {
    await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  });

  it('Property 10: versions only rise, invalid lists are never stored, restart round trips, no eviction', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { maxLength: 14 }), async (ops) => {
        const dataDir = await mkdtemp(join(tmpdir(), 'ttt-revocations-'));
        dirs.push(dataDir);
        const limits = { maxOwners: OWNER_CAP, maxFileBytes: 100 * 1024, maxTotalBytes: 16 * 1024 * 1024 };
        let store = await openRevocationStore(dataDir, limits);
        const model = new Map<number, { version: number; ids: string; jws: string }>();

        for (const op of ops) {
          if (op.type === 'restart') {
            store = await openRevocationStore(dataDir, limits);
          } else if (op.type === 'put') {
            const owner = wallets[op.owner] as TestWallet;
            const ids = op.ids.map((i) => ID_POOL[i] as string).sort();
            const jws = await sign(owner, ids, op.version);
            const before = model.get(op.owner);
            let expected: RevocationPutResult;
            if (before === undefined) {
              expected = model.size >= OWNER_CAP ? { kind: 'full' } : { kind: 'stored' };
            } else if (op.version > before.version) {
              expected = { kind: 'stored' };
            } else if (op.version === before.version && JSON.stringify(ids) === before.ids) {
              expected = { kind: 'unchanged' };
            } else {
              expected = { kind: 'conflict', stored: before.version };
            }
            const got = await store.put(owner.did, jws);
            expect(got).toEqual(expected);
            if (expected.kind === 'stored') {
              model.set(op.owner, { version: op.version, ids: JSON.stringify(ids), jws });
            }
          } else {
            // A list signed by another key, filed under this owner's DID, is invalid.
            const owner = wallets[op.owner] as TestWallet;
            const signer = wallets[op.signer] as TestWallet;
            const jws = await sign(signer, [], op.version);
            const got = await store.put(owner.did, jws);
            if (signer.did !== owner.did) expect(got).toEqual({ kind: 'invalid' });
            else if (got.kind === 'stored') {
              const before = model.get(op.owner);
              expect(before === undefined || op.version > before.version).toBe(true);
              model.set(op.owner, { version: op.version, ids: '[]', jws });
            }
          }

          // The store always serves exactly the model, text unchanged, for every owner.
          for (let i = 0; i < OWNERS; i += 1) {
            expect(store.get((wallets[i] as TestWallet).did)).toBe(model.get(i)?.jws);
          }
        }

        store = await openRevocationStore(dataDir, limits);
        for (let i = 0; i < OWNERS; i += 1) {
          expect(store.get((wallets[i] as TestWallet).did)).toBe(model.get(i)?.jws);
        }
        const files = (await readdir(join(dataDir, 'revocations'))).filter((f) => f.endsWith('.jws'));
        expect(files.length).toBe(model.size);
        expect((await readdir(join(dataDir, 'revocations'))).some((f) => f.endsWith('.tmp'))).toBe(false);
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
