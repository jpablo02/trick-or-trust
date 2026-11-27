import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseRevocationList } from '@trick-or-trust/seal';
import { BASE_URL, CACHE_PATH, makePorts, memFs, newOwner, signList } from './verifier.fixture.js';
import { syncGuardFile } from './guard-sync.js';
import { createRevocationVerifier } from './verifier.js';

const owner = newOwner();
const GUARD = '/guard/revoked.json';
const idArb = fc.string({ unit: 'grapheme-ascii', minLength: 1, maxLength: 12 });
const idsArb = fc.uniqueArray(idArb, { maxLength: 12 });

async function setup(fileText: string | undefined, listIds: readonly string[]) {
  const fs = memFs(fileText === undefined ? {} : { [GUARD]: fileText });
  const body = await signList(owner, 1, listIds);
  const ports = makePorts(fs, async () => ({ status: 200, body }));
  const verifier = createRevocationVerifier(
    { baseUrl: BASE_URL, cachePath: CACHE_PATH, refreshMs: 0, fetchTimeoutMs: 1000 },
    ports,
  );
  return { fs, ports, verifier };
}

function fileIdsOf(text: string | undefined): string[] {
  const parsed = parseRevocationList(text);
  if (!parsed.ok) throw new Error('unparsable');
  return [...parsed.value.ids];
}

describe('Feature: gatekeeper, Property 11: Guard file sync', () => {
  it('never removes an id, writes the union, and a second run writes nothing', async () => {
    await fc.assert(
      fc.asyncProperty(idsArb, idsArb, async (inFile, inList) => {
        const { fs, ports, verifier } = await setup(
          JSON.stringify({ v: 1, ids: inFile }),
          inList,
        );
        const opts = { guardFilePath: GUARD, did: owner.did };
        await syncGuardFile(verifier, ports, opts);
        const after = fileIdsOf(fs.files.get(GUARD));
        const expected = [...new Set([...inFile, ...inList])].sort();
        expect(after).toEqual(expected);
        for (const id of inFile) expect(after).toContain(id);

        const writesBefore = fs.writes.length;
        const again = await syncGuardFile(verifier, ports, opts);
        expect(again.wrote).toBe(false);
        expect(fs.writes.length).toBe(writesBefore);
      }),
      { numRuns: 100 },
    );
  });

  it('never overwrites a file that does not parse', async () => {
    const junk = fc.oneof(
      fc.string(),
      fc.constant('{"v":2,"ids":[]}'),
      fc.constant('{"v":1,"ids":[1]}'),
      fc.constant('[]'),
      fc.constant(''),
    ).filter((text) => !parseRevocationList(text).ok);
    await fc.assert(
      fc.asyncProperty(junk, idsArb, async (text, inList) => {
        const { fs, ports, verifier } = await setup(text, inList);
        const result = await syncGuardFile(verifier, ports, { guardFilePath: GUARD, did: owner.did });
        expect(result).toEqual({ wrote: false, reason: 'unparsable' });
        expect(fs.files.get(GUARD)).toBe(text);
        expect(fs.writes).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
});

describe('syncGuardFile', () => {
  it('creates the file when it is missing and the list has ids', async () => {
    const { fs, ports, verifier } = await setup(undefined, ['x', 'a']);
    const result = await syncGuardFile(verifier, ports, { guardFilePath: GUARD, did: owner.did });
    expect(result).toEqual({ wrote: true, ids: 2 });
    expect(fs.files.get(GUARD)).toBe('{"v":1,"ids":["a","x"]}');
    expect(fs.modes.get(GUARD)).toBe(0o600);
  });

  it('writes nothing when the verified list is unavailable', async () => {
    const fs = memFs({ [GUARD]: '{"v":1,"ids":["a"]}' });
    const verifier = createRevocationVerifier(
      { baseUrl: BASE_URL, cachePath: CACHE_PATH, refreshMs: 0, fetchTimeoutMs: 100 },
      makePorts(fs, async () => undefined),
    );
    const result = await syncGuardFile(verifier, { fs: fs.port }, { guardFilePath: GUARD, did: owner.did });
    expect(result).toEqual({ wrote: false, reason: 'unavailable' });
    expect(fs.files.get(GUARD)).toBe('{"v":1,"ids":["a"]}');
  });

  it('reports a failed write without throwing and keeps the file', async () => {
    const { fs, ports, verifier } = await setup('{"v":1,"ids":[]}', ['n']);
    const failing = { fs: { read: ports.fs.read, writeAtomic: async () => { throw new Error('disk'); } } };
    const result = await syncGuardFile(verifier, failing, { guardFilePath: GUARD, did: owner.did });
    expect(result).toEqual({ wrote: false, reason: 'write_failed' });
    expect(fs.files.get(GUARD)).toBe('{"v":1,"ids":[]}');
  });
});
