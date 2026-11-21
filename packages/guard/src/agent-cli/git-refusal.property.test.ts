import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createFakeProcess, createFakeTty, createMemoryFs, createVirtualClock } from '../testing/index.js';
import { runInit, type AgentCliDeps } from './init.js';

// Feature: guard, Property 41: Keys are never written inside a Git work tree
// **Validates: Requirements 15.4**

const segment = fc
  .stringMatching(/^[a-z0-9_-]{1,8}$/)
  .filter((s) => s !== '.git');

const scenario = fc.record({
  platform: fc.constantFrom('posix' as const, 'win32' as const),
  segs: fc.array(segment, { minLength: 0, maxLength: 5 }),
  gitLevel: fc.nat(),
  gitIsFile: fc.boolean(),
});

describe('Property 41: Keys are never written inside a Git work tree', () => {
  it('init writes nothing, names the path and exits non-zero when .git is at the store or any ancestor', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ({ platform, segs, gitLevel, gitIsFile }) => {
        const win = platform === 'win32';
        const sep = win ? '\\' : '/';
        const root = win ? 'C:\\' : '/';
        const build = (n: number): string => `${root}${segs.slice(0, n).join(sep)}`;
        const store = segs.length === 0 ? `${root}keys` : build(segs.length);
        // Levels 0..segs.length: root, each ancestor, or the store directory itself.
        const level = gitLevel % (segs.length + 1);
        const owner = level === 0 ? root : build(level);
        const gitPath = `${owner.replace(/[\\/]+$/, '')}${sep}.git`;
        const storeDir = segs.length === 0 ? store : build(segs.length);

        const fs = createMemoryFs({ platform });
        const tty = createFakeTty();
        const deps: AgentCliDeps = {
          fs,
          tty,
          clock: createVirtualClock(1_700_000_000_000, false),
          proc: createFakeProcess({ env: {} }),
        };
        if (gitIsFile) fs.seedFile(gitPath, 'gitdir: ../elsewhere');
        else fs.seedDir(gitPath);
        const before = fs.list();
        const writesBefore = { ...fs.calls };

        const code = await runInit(deps, { store: storeDir });

        expect(code).toBe(1);
        expect(tty.errors.join('')).toContain(storeDir);
        expect(tty.written).toEqual([]);
        expect(fs.list()).toEqual(before);
        expect(fs.calls['writeFileAtomic'] ?? 0).toBe(writesBefore['writeFileAtomic'] ?? 0);
        expect(fs.calls['mkdirp'] ?? 0).toBe(writesBefore['mkdirp'] ?? 0);
      }),
      { numRuns: 200 },
    );
  });
});
