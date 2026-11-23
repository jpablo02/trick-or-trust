// Feature: doctor-command, Property 13: Oversize and non-text files are skipped
import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { MAX_SCAN_BYTES, scanFiles } from './scan.js';
import { createFakeFs } from './testing/fakes.js';
import { githubSecretAssignmentArb, telegramTokenArb } from './testing/secrets.js';

describe('scan skip property', () => {
  // **Validates: Requirements 6.6**
  it('Property 13: oversize and non-text files are skipped', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(telegramTokenArb, githubSecretAssignmentArb),
        fc.integer({ min: 1, max: 4096 }),
        fc.constantFrom('oversize', 'not_utf8'),
        async (secret, extra, mode) => {
          const root = '/repo';
          const small = `${root}/small.txt`;
          const bad = `${root}/bad.txt`;
          const badContent =
            mode === 'oversize'
              ? `${secret}\n${'a'.repeat(MAX_SCAN_BYTES + extra)}`
              : ({ kind: 'not_utf8' } as const);
          const fs = createFakeFs({ files: { [small]: secret, [bad]: badContent } });

          const findings = await scanFiles({ fs }, root, ['small.txt', 'bad.txt']);

          // Control: the same secret in a small text file is found.
          expect(findings.some((f) => f.path === 'small.txt')).toBe(true);
          // The skipped file yields no finding.
          expect(findings.some((f) => f.path === 'bad.txt')).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });
});
