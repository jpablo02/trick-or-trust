import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY } from '../policy/index.js';
import { createMemoryFs, type MemoryFs } from '../testing/index.js';
import { classify, type Sensitivity } from './classify.js';
import type { HookInput } from './hook-input.js';
import { resolvePaths, type WorkspaceSource } from './resolve.js';

type Platform = 'posix' | 'win32';

// ---- Fixture: an in-memory file system with symlinks, sibling prefixes and (win32) two drives ----

function buildFs(platform: Platform): MemoryFs {
  if (platform === 'posix') {
    const fs = createMemoryFs({ platform, cwd: '/work/app' });
    for (const d of ['/work/app/src/deep', '/work/app2', '/outside/sub']) fs.seedDir(d);
    fs.seedFile('/work/app/src/a.ts', 'x');
    fs.seedSymlink('/work/app/out', '/outside');
    fs.seedSymlink('/work/app/in', '/work/app/src');
    fs.seedSymlink('/work/app/src/up', '/work');
    fs.seedSymlink('/work/app/rel', '../app2');
    return fs;
  }
  const fs = createMemoryFs({ platform, cwd: 'C:\\work\\app', drives: ['C', 'D'] });
  for (const d of ['C:\\work\\app\\src\\deep', 'C:\\work\\app2', 'C:\\outside\\sub', 'D:\\other']) {
    fs.seedDir(d);
  }
  fs.seedFile('C:\\work\\app\\src\\a.ts', 'x');
  fs.seedSymlink('C:\\work\\app\\out', 'D:\\other');
  fs.seedSymlink('C:\\work\\app\\in', 'C:\\work\\app\\src');
  fs.seedSymlink('C:\\work\\app\\src\\up', 'C:\\work');
  fs.seedSymlink('C:\\work\\app\\outc', 'C:\\outside');
  return fs;
}

const WORKSPACE: Record<Platform, string> = { posix: '/work/app', win32: 'C:\\work\\app' };

// ---- Independent oracle: lexical normalization, then link substitution, then containment ----

type Abs = string[]; // [root, ...segments], lower-cased on win32 (root is '/' or 'c:')

const LINKS: Record<Platform, Record<string, Abs>> = {
  posix: {
    '/|work|app|out': ['/', 'outside'],
    '/|work|app|in': ['/', 'work', 'app', 'src'],
    '/|work|app|src|up': ['/', 'work'],
    '/|work|app|rel': ['/', 'work', 'app2'],
  },
  win32: {
    'c:|work|app|out': ['d:', 'other'],
    'c:|work|app|in': ['c:', 'work', 'app', 'src'],
    'c:|work|app|src|up': ['c:', 'work'],
    'c:|work|app|outc': ['c:', 'outside'],
  },
};
const LINK_NAMES = new Set(['out', 'in', 'up', 'rel', 'outc']);

function oracleResolve(platform: Platform, abs: Abs): Abs {
  let cur: Abs = [abs[0] as string];
  for (const seg of abs.slice(1)) {
    cur.push(seg);
    for (let hops = 0; hops < 8; hops++) {
      const target = LINKS[platform][cur.join('|')];
      if (target === undefined) break;
      cur = [...target];
    }
  }
  return cur;
}

function oracleInside(platform: Platform, abs: Abs): boolean {
  const ws: Abs = platform === 'posix' ? ['/', 'work', 'app'] : ['c:', 'work', 'app'];
  const real = oracleResolve(platform, abs);
  return ws.every((s, i) => real[i] === s);
}

// ---- Generators ----

const NAMES = ['work', 'app', 'app2', 'src', 'deep', 'out', 'in', 'up', 'rel', 'outc', 'outside',
  'other', 'sub', 'a.ts', 'new.txt', 'nested', '.', '..'];

interface Case {
  platform: Platform;
  tokens: string[]; // path segments after the root
  root: 'abs' | 'rel' | 'rootless' | { drive: string };
  seps: boolean[]; // true = backslash (win32 only)
  upper: boolean[]; // per-token upper-casing (win32 only)
}

const caseArb = (platform: Platform): fc.Arbitrary<Case> =>
  fc
    .record({
      tokens: fc.array(fc.constantFrom(...NAMES), { minLength: 0, maxLength: 7 }),
      root:
        platform === 'posix'
          ? fc.constantFrom<Case['root']>('abs', 'rel')
          : fc.constantFrom<Case['root']>(
              'rel',
              'rootless',
              { drive: 'C' },
              { drive: 'c' },
              { drive: 'D' },
              { drive: 'Z' },
            ),
      seps: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
      upper: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
    })
    .map((r) => ({ platform, ...r }))
    // Real file systems resolve `..` after a symlink; the in-memory Fs is lexical. Keep the model valid.
    .filter((c) => {
      const firstDotDot = c.tokens.indexOf('..');
      return firstDotDot === -1 || !c.tokens.slice(0, firstDotDot).some((t) => LINK_NAMES.has(t));
    })
    // An empty string is a missing path (sensitive by Req 9.10), covered by the malformed property.
    .filter((c) => c.root !== 'rel' || c.tokens.length > 0);

function render(c: Case): string {
  const win = c.platform === 'win32';
  const parts = c.tokens.map((t, i) => (win && c.upper[i] ? t.toUpperCase() : t));
  const sep = (i: number): string => (win && c.seps[i] ? '\\' : '/');
  let out = '';
  const prefix =
    c.root === 'abs' ? '/' : c.root === 'rel' ? '' : c.root === 'rootless' ? sep(7) : `${c.root.drive}:${sep(7)}`;
  out = prefix;
  parts.forEach((p, i) => {
    out += (i > 0 ? sep(i) : '') + p;
  });
  return out;
}

function expectedInside(c: Case): boolean {
  const win = c.platform === 'win32';
  const ws = WORKSPACE[c.platform];
  const wsAbs: Abs = win ? ['c:', 'work', 'app'] : ['/', 'work', 'app'];
  void ws;
  let root: string;
  let base: string[];
  if (c.root === 'rel') {
    root = wsAbs[0] as string;
    base = wsAbs.slice(1);
  } else if (c.root === 'abs' || c.root === 'rootless') {
    root = win ? 'c:' : '/';
    base = [];
  } else {
    root = `${c.root.drive.toLowerCase()}:`;
    base = [];
  }
  const segs = [...base];
  for (const t of c.tokens) {
    const tt = win ? t.toLowerCase() : t;
    if (tt === '.') continue;
    if (tt === '..') segs.pop();
    else segs.push(tt);
  }
  if (win && typeof c.root === 'object' && !['c', 'd'].includes(c.root.drive.toLowerCase())) {
    return false; // drive does not exist: cannot be resolved, hence sensitive
  }
  return oracleInside(c.platform, [root, ...segs]);
}

const fieldArb = fc.constantFrom('path', 'file_path', 'filePath', 'target', 'targetFile', 'destination');
const toolArb = fc.constantFrom(...DEFAULT_POLICY.fileWriteTools);

async function run(
  platform: Platform,
  toolName: string,
  toolInput: Record<string, unknown>,
  source: WorkspaceSource = { kind: 'configured', path: WORKSPACE[platform] },
): Promise<Sensitivity> {
  const fs = buildFs(platform);
  const hook: HookInput = { toolName, toolInput };
  const resolved = await resolvePaths(fs, hook, DEFAULT_POLICY, source);
  return classify(hook, DEFAULT_POLICY, resolved);
}

const label = (inside: boolean): Sensitivity => (inside ? 'not_sensitive' : 'sensitive');

describe('Property 26: File writes are sensitive exactly when the canonical path leaves the workspace', () => {
  for (const platform of ['posix', 'win32'] as const) {
    // Feature: guard, Property 26
    // **Validates: Requirements 9.4, 9.9**
    it(`classifies a single target by its canonical location (${platform})`, async () => {
      await fc.assert(
        fc.asyncProperty(caseArb(platform), toolArb, fieldArb, async (c, tool, field) => {
          const raw = render(c);
          expect(await run(platform, tool, { [field]: raw })).toBe(label(expectedInside(c)));
        }),
        { numRuns: 200 },
      );
    });

    // Feature: guard, Property 26
    // **Validates: Requirements 9.4, 9.9**
    it(`is not_sensitive for several targets only when every target is inside (${platform})`, async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(caseArb(platform), { minLength: 1, maxLength: 4 }),
          toolArb,
          async (cases, tool) => {
            const raw = cases.map(render);
            const expected = cases.every(expectedInside);
            expect(await run(platform, tool, { paths: raw })).toBe(label(expected));
          },
        ),
        { numRuns: 150 },
      );
    });
  }

  // Feature: guard, Property 26
  // **Validates: Requirements 9.10**
  it('is sensitive for malformed tool_input, missing fields and an unresolved workspace', async () => {
    const badValue = fc.oneof(
      fc.constant(undefined),
      fc.integer(),
      fc.boolean(),
      fc.constant(null),
      fc.constant(''),
      fc.constant('\0'),
      fc.array(fc.oneof(fc.integer(), fc.constant(null)), { maxLength: 3 }),
      fc.constant({}),
      fc.constant([]),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Platform>('posix', 'win32'),
        toolArb,
        fieldArb,
        badValue,
        fc.dictionary(fc.constantFrom('other', 'content', 'text'), fc.string(), { maxKeys: 2 }),
        async (platform, tool, field, bad, extra) => {
          const input: Record<string, unknown> = { ...extra };
          if (bad !== undefined) input[field] = bad;
          expect(await run(platform, tool, input)).toBe('sensitive');
        },
      ),
      { numRuns: 150 },
    );

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Platform>('posix', 'win32'),
        toolArb,
        fc.constantFrom('src/a.ts', 'new.txt', ''),
        async (platform, tool, raw) => {
          const inside = platform === 'posix' ? `/work/app/${raw}` : `C:\\work\\app\\${raw}`;
          const input = { path: inside };
          expect(await run(platform, tool, input, { kind: 'unresolved' })).toBe('sensitive');
          expect(
            await run(platform, tool, input, {
              kind: 'configured',
              path: platform === 'posix' ? '/missing/ws' : 'Z:\\missing',
            }),
          ).toBe('sensitive');
        },
      ),
      { numRuns: 100 },
    );
  });
});
