import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createMemoryFs } from '../testing/fs.js';
import { loadEnvSources } from './sources.js';

// Feature: guard, Property 51: Env file path and Git work tree guard
// Validates: Requirements 13.8, 13.9, 13.11

const segArb = fc.stringMatching(/^[a-z]{1,6}$/);
const dirsArb = fc.array(segArb, { minLength: 1, maxLength: 5 });
const platformArb = fc.constantFrom('posix', 'win32') as fc.Arbitrary<'posix' | 'win32'>;
const gitKindArb = fc.constantFrom('dir', 'file') as fc.Arbitrary<'dir' | 'file'>;

function toPath(platform: 'posix' | 'win32', segs: readonly string[]): string {
  return platform === 'win32' ? `C:\\${segs.join('\\')}` : `/${segs.join('/')}`;
}

const scenarioArb = fc.record({
  platform: platformArb,
  home: dirsArb,
  dirs: dirsArb,
  fileName: segArb.map((s) => `${s}.env`),
  useVar: fc.boolean(),
  exists: fc.boolean(),
  // Index of the directory (0 = first segment, -1 = root) that holds a `.git` entry; undefined means none.
  gitLevel: fc.option(fc.integer({ min: -1, max: 4 }), { nil: undefined }),
  gitKind: gitKindArb,
  gitSegment: fc.boolean(),
});

describe('Property 51: Env file path and Git work tree guard', () => {
  it('refuses any path with a .git entry in itself or an ancestor, reads nothing, and treats a missing file as environment alone', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (s) => {
        const home = s.home;
        const homedir = toPath(s.platform, home);
        const fs = createMemoryFs({ platform: s.platform, homedir, cwd: toPath(s.platform, ['work']) });
        const sep = s.platform === 'win32' ? '\\' : '/';

        const dirs = s.useVar ? (s.gitSegment ? [...s.dirs, '.git'] : s.dirs) : [...home, '.trick-or-trust'];
        const filePath = s.useVar
          ? `${toPath(s.platform, dirs)}${sep}${s.fileName}`
          : `${toPath(s.platform, dirs)}${sep}guard.env`;

        if (s.exists) fs.seedFile(filePath, 'TTT_X=secret');

        let hasGit = s.useVar && s.gitSegment;
        if (s.gitLevel !== undefined) {
          const level = Math.min(s.gitLevel, dirs.length - 1);
          const holder = level < 0 ? toPath(s.platform, []).replace(/[\\/]$/, '') + sep : toPath(s.platform, dirs.slice(0, level + 1));
          const gitPath = holder.endsWith(sep) ? `${holder}.git` : `${holder}${sep}.git`;
          if (s.gitKind === 'dir') fs.seedDir(gitPath);
          else fs.seedFile(gitPath, 'gitdir: x');
          hasGit = true;
        }

        const env = (n: string): string | undefined => (n === 'TTT_GUARD_ENV_FILE' && s.useVar ? filePath : undefined);
        const r = await loadEnvSources({ fs, env });

        if (hasGit) {
          expect(r).toEqual({ ok: false, error: { code: 'env_file_in_repo' } });
          expect(fs.calls['readFile']).toBeUndefined();
        } else if (s.exists) {
          expect(r).toEqual({ ok: true, value: { fileValues: { TTT_X: 'secret' }, secrets: ['secret'] } });
        } else {
          expect(r).toEqual({ ok: true, value: { fileValues: {}, secrets: [] } });
          expect(fs.calls['readFile']).toBeUndefined();
        }
      }),
      { numRuns: 200 },
    );
  });

  it('uses the default <homedir>/.trick-or-trust/guard.env when the variable is unset or empty', async () => {
    await fc.assert(
      fc.asyncProperty(platformArb, dirsArb, fc.constantFrom(undefined, ''), async (platform, home, value) => {
        const fs = createMemoryFs({ platform, homedir: toPath(platform, home) });
        const sep = platform === 'win32' ? '\\' : '/';
        fs.seedFile(`${toPath(platform, home)}${sep}.trick-or-trust${sep}guard.env`, 'A=b');
        const r = await loadEnvSources({ fs, env: (n) => (n === 'TTT_GUARD_ENV_FILE' ? value : undefined) });
        expect(r.ok && r.value.fileValues).toEqual({ A: 'b' });
      }),
      { numRuns: 100 },
    );
  });
});
