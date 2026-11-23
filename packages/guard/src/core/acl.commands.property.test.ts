import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildAclCalls, SYSTEM_SID } from './acl.js';

const sidArb = fc
  .tuple(fc.nat(9999), fc.array(fc.nat(2_000_000_000), { minLength: 1, maxLength: 6 }))
  .map(([a, rest]) => `S-1-${a}-${rest.join('-')}`);

const pathArb = fc.oneof(
  fc.string({ minLength: 1, maxLength: 60 }),
  fc.string({ unit: 'grapheme', minLength: 1, maxLength: 40 }),
  fc
    .array(fc.constantFrom('a', ' ', '"', "'", 'é', 'ñ', '日本', '\\', '/', '&', ';', '$', '`'), {
      minLength: 1,
      maxLength: 20,
    })
    .map((p) => `C:\\Users\\${p.join('')}`),
);

const kindArb = fc.constantFrom('dir', 'file') as fc.Arbitrary<'dir' | 'file'>;

describe('buildAclCalls properties', () => {
  // Feature: agent-key-store-protection, Property 3: ACL commands use SIDs, argument arrays and inheritance removal
  // **Validates: Requirements 2.3, 2.4, 2.5, 17.1**
  it('uses SIDs, argument arrays and inheritance removal for any path', () => {
    fc.assert(
      fc.property(pathArb, kindArb, sidArb, (path, kind, sid) => {
        const calls = buildAclCalls(path, kind, sid);
        expect(calls.length).toBeGreaterThan(0);
        for (const call of calls) {
          expect(call[0]).toBe(path);
          for (const arg of call.slice(1)) {
            expect(arg).not.toMatch(/^(cmd|powershell|pwsh|sh|bash)(\.exe)?$/i);
            expect(arg).not.toMatch(/^\/c$|^-command$|^-c$/i);
          }
        }
        expect(calls.some((c) => c.includes('/inheritance:r'))).toBe(true);

        const grants = calls.flatMap((c) =>
          c.flatMap((arg, i) => (c[i - 1] === '/grant:r' ? [arg] : [])),
        );
        const rights = kind === 'dir' ? '(OI)(CI)F' : 'F';
        expect(grants).toContain(`*${sid}:${rights}`);
        expect(grants).toContain(`*${SYSTEM_SID}:${rights}`);
        for (const g of grants) {
          expect(g).toMatch(/^\*S-1-\d+(-\d+)+:(\(OI\)\(CI\))?F$/);
          expect(g.includes('(OI)(CI)')).toBe(kind === 'dir');
        }
      }),
      { numRuns: 200 },
    );
  });
});
