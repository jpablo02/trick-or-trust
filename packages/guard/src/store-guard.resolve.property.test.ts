import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { loadStoreForms, pathCheck, resolveCandidate, type StoreCheckCtx } from './store-guard.js';
import { createMemoryFs, createVirtualClock } from './testing/index.js';

const HOME = 'C:\\Users\\me';
const STORE_PARENT = `${HOME}\\.trick-or-trust`;
const STORE = `${STORE_PARENT}\\agent`;
const OTHER = `${STORE_PARENT}\\agent-other`;
const ENV = { USERPROFILE: HOME, HOME };
const RUNS = { numRuns: 200 };

function world() {
  const fs = createMemoryFs({ platform: 'win32', cwd: 'C:\\work' });
  for (const f of ['agent-key.json', 'binding.json', 'guard.log']) fs.seedFile(`${STORE}\\${f}`, '{}');
  fs.seedFile(`${OTHER}\\x.json`, '{}');
  fs.seedFile(`${STORE_PARENT}\\other.txt`, 'x');
  fs.seedFile('C:\\work\\a.txt', 'x');
  fs.seedJunction(`${HOME}\\jx`, STORE);
  fs.seedSymlink(`${HOME}\\sl`, STORE);
  fs.seedJunction(`${HOME}\\jp`, STORE_PARENT);
  fs.seedJunction(`${HOME}\\jo`, OTHER);
  fs.seedShortName(`${HOME}\\TRICK~1`, STORE_PARENT);
  fs.seedShortName(`${STORE_PARENT}\\AGENTO~1`, OTHER);
  const clock = createVirtualClock();
  const ctx = (path: string): StoreCheckCtx => ({
    fs,
    clock,
    env: ENV,
    storeDir: STORE,
    toolName: 'fs_read',
    toolInput: { path },
    declared: 'fs_read',
  });
  return { fs, ctx };
}

const SEPS = ['\\', '/', '\\\\', '//', '/\\', '\\/'] as const;
const HEADS = ['abs', 'device', 'tilde', 'userprofile', 'home', 'homebrace'] as const;
const DETOURS = ['', '', '', '.', 'zz\\..', '.\\.'] as const;

const spelling = fc.record({
  head: fc.constantFrom(...HEADS),
  lowerDrive: fc.boolean(),
  flips: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
  seps: fc.array(fc.constantFrom(...SEPS), { minLength: 8, maxLength: 8 }),
  detours: fc.array(fc.constantFrom(...DETOURS), { minLength: 8, maxLength: 8 }),
});
type Spelling = {
  head: (typeof HEADS)[number];
  lowerDrive: boolean;
  flips: boolean[];
  seps: (typeof SEPS)[number][];
  detours: (typeof DETOURS)[number][];
};

/** Writes `rest` (segments below the user's home directory) in one of the many spellings. */
function spell(rest: readonly string[], s: Spelling): string {
  const abs = s.head === 'abs' || s.head === 'device';
  const segs = abs ? ['Users', 'me', ...rest] : [...rest];
  const drive = s.lowerDrive ? 'c:' : 'C:';
  const head =
    s.head === 'abs' ? drive
    : s.head === 'device' ? `\\\\?\\${drive}`
    : s.head === 'tilde' ? '~'
    : s.head === 'userprofile' ? '%USERPROFILE%'
    : s.head === 'home' ? '$HOME'
    : '${HOME}';
  let out = head;
  segs.forEach((seg, i) => {
    const sep = i === 0 && s.head === 'device' ? '\\' : (s.seps[i % 8] as string);
    const text = s.flips[i % 8] ? seg.toUpperCase() : seg;
    out += sep + text;
    const detour = s.detours[i % 8] as string;
    if (detour !== '') out += sep + detour;
  });
  return out;
}

const KEY_TAILS = [[], ['agent-key.json'], ['binding.json'], ['guard.log'], ['new', 'deep.txt']] as const;
const insideRest = fc
  .tuple(
    fc.constantFrom(
      ['.trick-or-trust', 'agent'],
      ['TRICK~1', 'agent'],
      ['jx'],
      ['sl'],
      ['jp', 'agent'],
    ),
    fc.constantFrom(...KEY_TAILS),
  )
  .map(([base, tail]) => [...base, ...tail]);

const OUT_TAILS = [[], ['x.json']] as const;
const outsideRest = fc.oneof(
  fc.constantFrom(...OUT_TAILS).chain((t) =>
    fc.constantFrom(
      ['.trick-or-trust', 'agent-other'],
      ['.trick-or-trust', 'AGENT-OTHER'],
      ['.trick-or-trust', 'agentx'],
      ['jo'],
      ['.trick-or-trust', 'AGENTO~1'],
    ).map((b) => [...b, ...t]),
  ),
  fc.constantFrom<string[]>(
    [],
    ['.trick-or-trust'],
    ['.trick-or-trust', 'other.txt'],
    ['TRICK~1'],
    ['TRICK~1', 'other.txt'],
    ['jp'],
    ['jp', 'other.txt'],
  ),
);

describe('store-guard path resolution properties', () => {
  // Feature: agent-key-store-protection, Property 12: Every spelling of a store path is inside
  it('Property 12: every spelling of a store path is inside', async () => {
    const { ctx } = world();
    await fc.assert(
      fc.asyncProperty(insideRest, spelling, async (rest, s) => {
        const path = spell(rest, s);
        const verdict = await pathCheck(ctx(path));
        expect(verdict, path).toEqual({ allow: false, reason: 'reaches_store' });
      }),
      RUNS,
    );
  });

  // Feature: agent-key-store-protection, Property 12: Every spelling of a store path is inside
  it('Property 12: loadStoreForms and resolveCandidate agree on aliases', async () => {
    const { fs } = world();
    const store = await loadStoreForms(fs, STORE, ENV);
    await fc.assert(
      fc.asyncProperty(insideRest, spelling, async (rest, s) => {
        const candidate = await resolveCandidate(fs, spell(rest, s), [], ENV);
        expect(candidate.failed).toBe(false);
        const hit = candidate.forms.some((f) => store.forms.some((x) => f === x || f.startsWith(`${x}/`)));
        expect(hit, spell(rest, s)).toBe(true);
      }),
      RUNS,
    );
  });

  // Feature: agent-key-store-protection, Property 13: Paths outside the store stay outside
  it('Property 13: paths outside the store stay outside', async () => {
    const { ctx } = world();
    await fc.assert(
      fc.asyncProperty(outsideRest, spelling, async (rest, s) => {
        const path = spell(rest, s);
        const verdict = await pathCheck(ctx(path));
        expect(verdict, path).toEqual({ allow: true });
      }),
      RUNS,
    );
  });

  // Feature: agent-key-store-protection, Property 13: Paths outside the store stay outside
  it('Property 13: unrelated absolute paths stay outside', async () => {
    const { ctx } = world();
    const name = fc.stringMatching(/^[a-z0-9]{1,8}$/);
    await fc.assert(
      fc.asyncProperty(fc.array(name, { minLength: 0, maxLength: 3 }), async (parts) => {
        const verdict = await pathCheck(ctx(['C:\\work', ...parts].join('\\')));
        expect(verdict).toEqual({ allow: true });
      }),
      RUNS,
    );
  });
});
