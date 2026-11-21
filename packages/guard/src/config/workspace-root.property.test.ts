import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Platform } from './paths.js';
import { resolveWorkspaceRoot } from './workspace.js';

// Feature: guard, Property 52: Workspace root resolution
// **Validates: Requirements 13.13, 13.14**

const seg = fc.stringMatching(/^[A-Za-z0-9_-]{1,8}$/);
const platformArb = fc.constantFrom<Platform>('posix', 'win32');

function absPath(platform: Platform) {
  return fc.array(seg, { minLength: 1, maxLength: 4 }).map((s) =>
    platform === 'win32' ? `C:\\${s.join('\\')}` : `/${s.join('/')}`,
  );
}
function relPath() {
  return fc.array(seg, { minLength: 1, maxLength: 4 }).map((s) => s.join('/'));
}

const INVALID = { ok: false, error: { code: 'workspace_invalid' } };

describe('Property 52: Workspace root resolution', () => {
  it('returns the value when it is an absolute existing directory', async () => {
    await fc.assert(
      fc.asyncProperty(platformArb.chain((p) => fc.tuple(fc.constant(p), absPath(p), absPath(p))), async ([platform, value, cwd]) => {
        const r = await resolveWorkspaceRoot({ value, cwd, platform, isDirectory: async (p) => p === value });
        expect(r).toEqual({ ok: true, value });
      }),
      { numRuns: 100 },
    );
  });

  it('returns the working directory when the variable is unset', async () => {
    await fc.assert(
      fc.asyncProperty(platformArb.chain((p) => fc.tuple(fc.constant(p), absPath(p))), async ([platform, cwd]) => {
        const r = await resolveWorkspaceRoot({ value: undefined, cwd, platform, isDirectory: async () => true });
        expect(r).toEqual({ ok: true, value: cwd });
      }),
      { numRuns: 100 },
    );
  });

  it('rejects a relative value, even when it names a directory', async () => {
    await fc.assert(
      fc.asyncProperty(platformArb, relPath(), async (platform, value) => {
        const r = await resolveWorkspaceRoot({ value, cwd: platform === 'win32' ? 'C:\\w' : '/w', platform, isDirectory: async () => true });
        expect(r).toEqual(INVALID);
      }),
      { numRuns: 100 },
    );
  });

  it('rejects an empty value when it is set', async () => {
    await fc.assert(
      fc.asyncProperty(platformArb, async (platform) => {
        const r = await resolveWorkspaceRoot({ value: '', cwd: platform === 'win32' ? 'C:\\w' : '/w', platform, isDirectory: async () => true });
        expect(r).toEqual(INVALID);
      }),
      { numRuns: 100 },
    );
  });

  it('rejects an absolute path that is missing or is a file', async () => {
    await fc.assert(
      fc.asyncProperty(
        platformArb.chain((p) => fc.tuple(fc.constant(p), absPath(p))),
        fc.boolean(),
        async ([platform, value], throws) => {
          const r = await resolveWorkspaceRoot({
            value,
            cwd: platform === 'win32' ? 'C:\\w' : '/w',
            platform,
            isDirectory: async () => {
              if (throws) throw new Error('ENOENT');
              return false;
            },
          });
          expect(r).toEqual(INVALID);
        },
      ),
      { numRuns: 100 },
    );
  });
});
