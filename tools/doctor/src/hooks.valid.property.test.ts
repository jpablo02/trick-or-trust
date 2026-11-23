import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ASSUME_SENSITIVE_FLAG,
  CHECK_PATHS_FLAG,
  CREW_MATCHERS,
  PROTECTED_TOOLS,
} from '@trick-or-trust/guard/hooks-check';
import { validateGuardHooks } from './hooks.js';

const segArb = fc.stringMatching(/^[A-Za-z0-9_-]{1,8}$/);
const platformArb = fc.constantFrom<NodeJS.Platform>('win32', 'linux', 'darwin');

function flagFor(matcher: string): string {
  return PROTECTED_TOOLS.includes(matcher) ? `${CHECK_PATHS_FLAG}=${matcher}` : ASSUME_SENSITIVE_FLAG;
}

describe('hooks: a correct Guard hook set passes', () => {
  // Feature: doctor-command, Property 14: Correct hook set passes
  it('yields no finding for the Guard_Hook_Set with correct commands', () => {
    // Validates: Requirements 9.2, 9.6, 9.7, 9.8, 9.18
    fc.assert(
      fc.property(
        platformArb,
        fc.array(segArb, { minLength: 1, maxLength: 4 }),
        fc.constantFrom('C', 'D'),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.array(fc.stringMatching(/^[a-z]{1,8}$/), { maxLength: 3 }),
        fc.infiniteStream(fc.nat()),
        (platform, segs, drive, backslash, lowerDrive, trailingSlash, extraNames, rnd) => {
          const win = platform === 'win32';
          const sep = win && backslash ? '\\' : '/';
          const driveChar = lowerDrive ? drive.toLowerCase() : drive;
          const root = win ? `${driveChar}:${sep}` : '/';
          const body = segs.join(sep);
          const checkout = `${root}${body}`;
          const checkoutInput = win ? `${drive}:${sep}${body}` : checkout;
          const guardJs = `${checkout}${sep}packages${sep}guard${sep}dist${sep}bin${sep}guard.js`;

          const guardHooks = CREW_MATCHERS.map((matcher) => ({
            id: `ttt-${matcher.replace(/\W/g, '')}`,
            name: `Guard ${matcher}`,
            event: 'PreToolUse',
            matcher,
            command: `node "${guardJs}" ${flagFor(matcher)}`,
            timeout: 10,
            enabled: true,
          }));
          const others = extraNames.map((n) => ({
            id: `other-${n}`,
            event: 'PreToolUse',
            matcher: `other_${n}`,
            command: `echo ${n}`,
            enabled: true,
          }));
          const all = [...guardHooks, ...others];
          const it2 = rnd[Symbol.iterator]();
          const shuffled = all
            .map((h) => ({ h, k: it2.next().value as number }))
            .sort((a, b) => a.k - b.k)
            .map((x) => x.h);

          const checkoutArg = trailingSlash ? `${checkoutInput}${sep}` : checkoutInput;
          const f = validateGuardHooks({ hooks: shuffled }, { checkout: checkoutArg, platform });
          expect(f.fileValid).toBe(true);
          expect(f.missing).toEqual([]);
          expect(f.duplicated).toEqual([]);
          expect(f.extra).toEqual([]);
          expect(f.disabled).toEqual([]);
          expect(f.badFlags).toEqual([]);
          expect(f.foreignPaths).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });
});
