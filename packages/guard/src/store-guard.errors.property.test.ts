import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Fs } from './deps.js';
import { pathCheck, resolveCandidate, type StoreCheckCtx } from './store-guard.js';
import { createMemoryFs, createVirtualClock, FsError } from './testing/index.js';

const STORE = 'C:\\Users\\me\\.trick-or-trust\\agent';
const MARK = 'zz';

/** Memory fs whose `realpathNative` fails with `code` for every path containing the marker segment. */
function world(code: string) {
  const base = createMemoryFs({ platform: 'win32', cwd: 'C:\\work' });
  base.seedFile(`${STORE}\\agent-key.json`, '{}');
  base.seedDir('C:\\work');
  const fs: Fs = {
    ...base,
    realpathNative: async (path: string) => {
      if (path.toLowerCase().includes(`\\${MARK}`)) throw new FsError(code, path);
      return base.realpathNative(path);
    },
  };
  const ctx = (input: unknown): StoreCheckCtx => ({
    fs,
    clock: createVirtualClock(),
    env: { USERPROFILE: 'C:\\Users\\me' },
    storeDir: STORE,
    toolName: 'fs_read',
    toolInput: input,
    declared: 'fs_read',
  });
  return { fs, ctx };
}

const name = fc.stringMatching(/^[a-z0-9]{1,8}$/).map((s) => `${MARK}${s}`);
const failingCode = fc.oneof(
  fc.constantFrom('EACCES', 'EPERM', 'EIO', 'ELOOP', 'EMFILE', 'ENAMETOOLONG', 'EBUSY', 'UNKNOWN'),
  fc.stringMatching(/^E[A-Z]{2,8}$/).filter((c) => c !== 'ENOENT' && c !== 'ENOTDIR'),
);
const missingCode = fc.constantFrom('ENOENT', 'ENOTDIR');

describe('store-guard resolution errors', () => {
  // Feature: agent-key-store-protection, Property 14: Resolution errors fail closed
  // **Validates: Requirements 13.7, 16.8**
  it('reports an error other than ENOENT/ENOTDIR as inside, and pathCheck denies', async () => {
    await fc.assert(
      fc.asyncProperty(failingCode, name, async (code, n) => {
        const { fs, ctx } = world(code);
        const path = `C:\\work\\${n}\\file.txt`;
        expect((await resolveCandidate(fs, path, [])).failed).toBe(true);
        expect((await resolveCandidate(fs, n, ['C:\\work'])).failed).toBe(true);
        expect((await pathCheck(ctx({ path }))).allow).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  // Feature: agent-key-store-protection, Property 14: Resolution errors fail closed
  // **Validates: Requirements 13.7, 16.8**
  it('resolves ENOENT/ENOTDIR normally and allows a path outside the store', async () => {
    await fc.assert(
      fc.asyncProperty(missingCode, name, async (code, n) => {
        const { fs, ctx } = world(code);
        const path = `C:\\work\\${n}\\file.txt`;
        expect((await resolveCandidate(fs, path, [])).failed).toBe(false);
        expect((await pathCheck(ctx({ path }))).allow).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});
