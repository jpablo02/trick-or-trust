import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { protectionLevel } from './acl.js';

// Feature: agent-key-store-protection, Property 6: Protection level follows the three conditions
// **Validates: Requirements 3.4, 3.5, 19.3**
describe('protectionLevel (property)', () => {
  const versionArb = fc.constantFrom(1, 2) as fc.Arbitrary<1 | 2>;

  it('is mode-only on any non-Windows platform', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constantFrom('linux', 'darwin', 'freebsd'), fc.string().filter((s) => s !== 'win32')),
        fc.boolean(),
        versionArb,
        fc.boolean(),
        (platform, aclVerified, keyVersion, inWorkspace) => {
          expect(protectionLevel({ platform, aclVerified, keyVersion, inWorkspace })).toBe('mode-only');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('on Windows is strong iff ACL verified, key V2 and store outside workspace, else weak', () => {
    fc.assert(
      fc.property(fc.boolean(), versionArb, fc.boolean(), (aclVerified, keyVersion, inWorkspace) => {
        const expected = aclVerified && keyVersion === 2 && !inWorkspace ? 'strong' : 'weak';
        expect(protectionLevel({ platform: 'win32', aclVerified, keyVersion, inWorkspace })).toBe(expected);
      }),
      { numRuns: 100 },
    );
  });
});
