import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { hardenStore } from './acl.js';
import { parseWhoami } from './core/acl.js';
import { createFakeProcess, createFakeRunner, createMemoryFs } from './testing/index.js';

const SID_SHAPE = /^S-1-\d+(-\d+)+$/;
const DIR = 'C:\\Users\\ana\\.trick-or-trust\\agent';

const validSid = fc
  .array(fc.nat({ max: 2_000_000_000 }), { minLength: 2, maxLength: 6 })
  .map((parts) => `S-1-${parts.join('-')}`);

// Text that mixes csv-like lines, near-miss SIDs and arbitrary noise.
const anyText = fc.oneof(
  fc.string({ maxLength: 80 }),
  fc.string({ maxLength: 20 }).map((s) => `"pc\\ana","${s}"`),
  fc.string({ maxLength: 20 }).map((s) => `"pc\\ana","S-1-${s}"`),
  fc.tuple(fc.string({ maxLength: 20 }), validSid).map(([s, sid]) => `${s}\n"pc\\ana","${sid}"\n`),
);

function setup(stdout: string) {
  const runner = createFakeRunner((call) =>
    call.file.endsWith('whoami.exe') ? { code: 0, stdout, timedOut: false } : { code: 0, stdout: '', timedOut: false },
  );
  const fs = createMemoryFs({ platform: 'win32' });
  fs.seedDir(DIR);
  const proc = createFakeProcess({ env: { SystemRoot: 'C:\\Windows' } });
  return { runner, deps: { fs, proc, runner } };
}

describe('acl edge properties', () => {
  // Feature: agent-key-store-protection, Property 4: Only a valid SID reaches icacls
  // **Validates: Requirements 2.6, 3.2**
  it('parseWhoami returns a SID only for valid SID text', () => {
    fc.assert(
      fc.property(anyText, (text) => {
        const res = parseWhoami(text);
        if (res !== undefined) {
          expect(res.sid).toMatch(SID_SHAPE);
          expect(text).toContain(res.sid);
        }
      }),
      { numRuns: 200 },
    );
    fc.assert(
      fc.property(validSid, fc.string({ maxLength: 10 }).filter((s) => !/["\r\n]/.test(s)), (sid, name) => {
        expect(parseWhoami(`"${name}","${sid}"\r\n`)).toEqual({ sid });
      }),
      { numRuns: 100 },
    );
  });

  // Feature: agent-key-store-protection, Property 4: Only a valid SID reaches icacls
  // **Validates: Requirements 2.6, 3.2**
  it('hardenStore runs no icacls call and fails when whoami yields invalid text', async () => {
    await fc.assert(
      fc.asyncProperty(
        anyText.filter((t) => parseWhoami(t) === undefined),
        async (text) => {
          const { runner, deps } = setup(text);
          const res = await hardenStore(deps, DIR);
          expect(res.ok).toBe(false);
          expect(runner.calls.some((c) => c.file.endsWith('icacls.exe'))).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });

  // Feature: agent-key-store-protection, Property 4: Only a valid SID reaches icacls
  // **Validates: Requirements 2.6, 3.2**
  it('hardenStore reaches icacls with the SID when whoami output is valid', async () => {
    await fc.assert(
      fc.asyncProperty(validSid, async (sid) => {
        const { runner, deps } = setup(`"pc\\ana","${sid}"\r\n`);
        const res = await hardenStore(deps, DIR);
        expect(res.ok).toBe(true);
        const icacls = runner.calls.filter((c) => c.file.endsWith('icacls.exe'));
        expect(icacls.length).toBeGreaterThan(0);
        expect(icacls.some((c) => c.args.includes(`*${sid}:(OI)(CI)F`))).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});
