import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { verifyRevocationList } from '@trick-or-trust/seal';
import {
  BASE_URL,
  CACHE_PATH,
  makePorts,
  memFs,
  newOwner,
  signList,
  tamper,
} from './verifier.fixture.js';
import { createRevocationVerifier } from './verifier.js';
import type { FetchedList } from './verifier.js';

const owner = newOwner();
const stranger = newOwner();
const cfg = { baseUrl: BASE_URL, cachePath: CACHE_PATH, refreshMs: 0, fetchTimeoutMs: 100 };
const NO_ANSWER_GOOD: FetchedList | undefined = undefined;

let pool: FetchedList[] = [];

beforeAll(async () => {
  const lists: FetchedList[] = [];
  for (let version = 1; version <= 5; version++) {
    lists.push({ status: 200, body: await signList(owner, version, [`a${version}`]) });
    lists.push({ status: 200, body: await signList(owner, version, [`b${version}`, `c${version}`]) });
  }
  const v3 = await signList(owner, 3, ['a3']);
  lists.push({ status: 200, body: tamper(v3) });
  lists.push({ status: 200, body: await signList(stranger, 9, []) });
  lists.push({ status: 500, body: await signList(owner, 8, []) });
  lists.push({ status: 200, body: 'garbage' });
  pool = lists;
});

/** An answer is an index into the pool, or -1 for "host unreachable". */
const answerArb = fc.integer({ min: -1, max: 14 });
const stepArb = fc.record({ answer: answerArb, restart: fc.boolean() });

async function cachedVersion(text: string | undefined): Promise<number> {
  if (text === undefined) return 0;
  const parsed = JSON.parse(text) as { owners: Record<string, string> };
  const jws = parsed.owners[owner.did];
  if (jws === undefined) return 0;
  const r = await verifyRevocationList({ jws, expectedOwner: owner.did });
  return r.ok ? r.value.version : -1;
}

describe('Feature: gatekeeper, Property 9: Anti-rollback', () => {
  it('the cached version never decreases for any sequence of host answers, also across restarts', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 1, maxLength: 25 }), async (steps) => {
        const fs = memFs();
        let current: FetchedList | undefined;
        const ports = makePorts(fs, async () => current);
        let verifier = createRevocationVerifier(cfg, ports);
        let floor = 0;
        for (const step of steps) {
          if (step.restart) verifier = createRevocationVerifier(cfg, ports);
          current = step.answer < 0 ? NO_ANSWER_GOOD : pool[step.answer % pool.length];
          const result = await verifier.get(owner.did);
          const onDisk = await cachedVersion(fs.files.get(CACHE_PATH));
          expect(onDisk).toBeGreaterThanOrEqual(floor);
          floor = onDisk;
          if (result.ok) {
            expect(result.value.version).toBe(onDisk);
            expect(result.value.owner).toBe(owner.did);
          } else {
            expect(onDisk).toBe(0);
          }
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('Feature: gatekeeper, Property 7: Fail closed (revocation list)', () => {
  const junkArb = fc.oneof(
    fc.string({ maxLength: 200 }),
    fc.constant(JSON.stringify({ v: 2, owners: {} })),
    fc.constant(JSON.stringify({ v: 1, owners: [] })),
    fc.constant(JSON.stringify({ v: 1, owners: { [owner.did]: 7 } })),
    fc.constant(JSON.stringify({ v: 1 })),
    fc.constant('null'),
  );

  it('never seen: no verified list means revocation_unavailable for any host answer', async () => {
    const unusable = fc.oneof(
      fc.constant<FetchedList | undefined>(undefined),
      fc.record({ status: fc.integer({ min: 100, max: 599 }).filter((s) => s !== 200), body: fc.string() }),
      fc.record({ status: fc.constant(200), body: fc.string({ maxLength: 300 }) }),
    );
    await fc.assert(
      fc.asyncProperty(unusable, async (answer) => {
        const fs = memFs();
        const v = createRevocationVerifier(cfg, makePorts(fs, async () => answer));
        expect(await v.get(owner.did)).toEqual({ ok: false, code: 'revocation_unavailable' });
        expect(fs.writes).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });

  it('bad cache file: every owner fails closed even when the host answers a valid list; file untouched', async () => {
    await fc.assert(
      fc.asyncProperty(junkArb, fc.integer({ min: 0, max: 9 }), async (junk, idx) => {
        const fs = memFs({ [CACHE_PATH]: junk });
        const v = createRevocationVerifier(cfg, makePorts(fs, async () => pool[idx]));
        for (const did of [owner.did, stranger.did]) {
          expect(await v.get(did)).toEqual({ ok: false, code: 'revocation_unavailable' });
        }
        expect(fs.writes).toEqual([]);
        expect(fs.files.get(CACHE_PATH)).toBe(junk);
      }),
      { numRuns: 100 },
    );
  });

  it('throwing ports never throw out of get and never yield a list that was not verified and stored', async () => {
    const portsArb = fc.record({
      readThrows: fc.boolean(),
      fetchThrows: fc.boolean(),
      writeThrows: fc.boolean(),
      clockThrows: fc.boolean(),
      idx: fc.integer({ min: 0, max: 9 }),
    });
    await fc.assert(
      fc.asyncProperty(portsArb, async (p) => {
        const fs = memFs();
        fs.failRead = p.readThrows;
        fs.failWrite = p.writeThrows;
        const ports = makePorts(
          fs,
          async () => {
            if (p.fetchThrows) throw new Error('boom');
            return pool[p.idx];
          },
          () => {
            if (p.clockThrows) throw new Error('clock');
            return 1_800_000_000_000;
          },
        );
        const result = await createRevocationVerifier(cfg, ports).get(owner.did);
        const mustFail = p.readThrows || p.fetchThrows || p.writeThrows || p.clockThrows;
        if (mustFail) expect(result).toEqual({ ok: false, code: 'revocation_unavailable' });
        else expect(result.ok).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});
