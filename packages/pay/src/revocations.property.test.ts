// Feature: gatekeeper, Property 11: Guard file sync (pay side). Validates: Requirements 15.2, 15.3, 15.4, 15.6, 19.1
import { NetworkError, type Network } from '@trick-or-trust/guard';
import { parseRevocationList, signRevocationList } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadRevocationList } from './mandates.js';
import { readVerifiedCache, syncRevocations } from './revocations.js';
import { NOW } from './testing/arbitraries.js';
import { makeKey, type TestKey } from './testing/credentials.js';
import { createMemoryPayFs } from './testing/memory-fs.js';

const STORE = '/store';
const GUARD_FILE = '/guard/revoked.json';
let owner: TestKey;

beforeAll(async () => {
  owner = await makeKey();
});

const ids = fc.uniqueArray(fc.string({ unit: 'grapheme-ascii', minLength: 1, maxLength: 12 }), { maxLength: 12 });

async function world(listIds: readonly string[], online = true) {
  const signed = await signRevocationList({ ownerKey: owner.privateJwk, ownerDid: owner.did, ids: listIds, version: 1 }, { clock: () => NOW });
  if (!signed.ok) throw new Error('sign failed');
  const net: Network = {
    async request() {
      if (!online) throw new NetworkError('connect');
      return { status: 200, body: signed.value.jws, headers: {} };
    },
  };
  const fs = createMemoryPayFs();
  return { fs, edge: { fs, net, clock: { now: () => NOW } } };
}

const setup = { baseUrl: 'https://registry.example', storeDir: STORE, revocationsPath: GUARD_FILE, ownerDid: '' };

describe('Feature: gatekeeper, Property 11: Guard file sync (pay side)', () => {
  it('only adds ids, and a second run writes nothing', async () => {
    await fc.assert(
      fc.asyncProperty(ids, ids, async (inFile, inList) => {
        const { fs, edge } = await world(inList);
        fs.seed(GUARD_FILE, JSON.stringify({ v: 1, ids: inFile }));
        const input = { ...setup, ownerDid: owner.did };
        await syncRevocations(edge, input);
        const parsed = parseRevocationList(fs.text(GUARD_FILE));
        expect(parsed.ok && parsed.value.ids).toEqual([...new Set([...inFile, ...inList])].sort());
        const writes = fs.log.filter((l) => l === `write ${GUARD_FILE}`).length;
        await syncRevocations(edge, input);
        expect(fs.log.filter((l) => l === `write ${GUARD_FILE}`).length).toBe(writes);
      }),
      { numRuns: 100 },
    );
  });

  it('never overwrites a Guard file that does not parse', async () => {
    const junk = fc.string().filter((text) => !parseRevocationList(text).ok);
    await fc.assert(
      fc.asyncProperty(junk, ids, async (text, inList) => {
        const { fs, edge } = await world(inList);
        fs.seed(GUARD_FILE, text);
        await syncRevocations(edge, { ...setup, ownerDid: owner.did });
        expect(fs.text(GUARD_FILE)).toBe(text);
      }),
      { numRuns: 100 },
    );
  });

  it('a failed sync leaves the Guard file untouched and the file decision unchanged (no Gatekeeper)', async () => {
    await fc.assert(
      fc.asyncProperty(ids, async (inFile) => {
        const { fs, edge } = await world([], false);
        const text = JSON.stringify({ v: 1, ids: inFile });
        fs.seed(GUARD_FILE, text);
        const out = await syncRevocations(edge, { ...setup, ownerDid: owner.did });
        expect(out.ok).toBe(false);
        expect(fs.text(GUARD_FILE)).toBe(text);
        const loaded = await loadRevocationList(fs, GUARD_FILE, undefined);
        expect(loaded.ok && loaded.value.ids).toEqual([...inFile].sort());
      }),
      { numRuns: 100 },
    );
  });

  it('the decision list is the union of the Guard file and the verified cache', async () => {
    await fc.assert(
      fc.asyncProperty(ids, ids, async (inFile, inList) => {
        const { fs, edge } = await world(inList);
        await syncRevocations(edge, { ...setup, revocationsPath: undefined, ownerDid: owner.did });
        const cached = await readVerifiedCache(edge, STORE, owner.did);
        fs.seed(GUARD_FILE, JSON.stringify({ v: 1, ids: inFile }));
        const loaded = await loadRevocationList(fs, GUARD_FILE, cached?.list);
        expect(loaded.ok && loaded.value.ids).toEqual([...new Set([...inFile, ...inList])].sort());
      }),
      { numRuns: 100 },
    );
  });
});
