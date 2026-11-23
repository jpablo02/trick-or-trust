import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { FsPort } from './ports.js';
import { scanFiles } from './scan.js';
import { detectSecretKinds, type SecretKind } from './secret-patterns.js';
import {
  githubSecretArb,
  githubSecretAssignmentArb,
  privateJwkTextArb,
  telegramTokenArb,
} from './testing/secrets.js';

// Surrounding text that cannot touch the embedded secret: no braces, digits, hex-ish
// letters, quotes or token characters, so it neither joins nor breaks a detector match.
const padArb = fc.string({ unit: fc.constantFrom(' ', '\n', '.', '!', '#', '/', 'x', 'z', 'q'), maxLength: 30 });

describe('secret detection properties', () => {
  // Feature: doctor-command, Property 11: Secret detection by kind
  it('detects each secret kind in surrounding text, ignores bare hex and public JWKs, and reports only path and kind', async () => {
    // **Validates: Requirements 6.3, 6.4, 6.5**
    const sep = fc.constantFrom(' ', '\n', ' ');
    const embed = (secret: string) =>
      fc.tuple(padArb, sep, padArb, sep).map(([a, s1, b, s2]) => `${a}${s1}${secret}${s2}${b}`);

    const cases: ReadonlyArray<readonly [SecretKind, fc.Arbitrary<string>]> = [
      ['p256-private-jwk', privateJwkTextArb.chain(embed)],
      ['github-client-secret', githubSecretAssignmentArb.chain(embed)],
      ['telegram-bot-token', telegramTokenArb.chain(embed)],
    ];
    const publicJwkText = privateJwkTextArb.map((t) => {
      const { d: _d, ...pub } = JSON.parse(t) as Record<string, unknown>;
      return JSON.stringify(pub);
    });

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...cases).chain(([kind, arb]) => arb.map((text) => ({ kind, text }))),
        githubSecretArb.chain(embed),
        publicJwkText.chain(embed),
        fc.stringMatching(/^[a-z0-9_./-]{1,20}$/),
        async ({ kind, text }, bareHex, publicJwk, path) => {
          expect(detectSecretKinds(text)).toContain(kind);
          expect(detectSecretKinds(bareHex)).toEqual([]);
          expect(detectSecretKinds(publicJwk)).toEqual([]);

          const fs = {
            readText: async () => ({ kind: 'ok', text }),
          } as unknown as FsPort;
          const findings = await scanFiles({ fs }, '/repo', [path]);
          expect(findings.length).toBeGreaterThan(0);
          for (const f of findings) {
            expect(Object.keys(f).sort()).toEqual(['kind', 'path']);
            expect(f.path).toBe(path);
          }
          const rendered = JSON.stringify(findings);
          expect(rendered).not.toContain(text.trim());
        },
      ),
      { numRuns: 100 },
    );
  });
});
