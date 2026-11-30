import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

// Feature: wallet-video-design, Property 2: No new inline styles in the restyled source files
// Validates: Requirements 6.8

const here = dirname(fileURLToPath(import.meta.url));

/** Paths relative to this test file; baselines counted from `git show HEAD:<path>` (0 for new files). */
const BASELINES: ReadonlyArray<readonly [string, number]> = [
  ['../App.tsx', 0],
  ['screens/GuardApproval.tsx', 3],
  ['screens/PaymentSummary.tsx', 3],
  ['screens/Approve.tsx', 0],
  ['screens/Connect.tsx', 2],
  ['screens/Agents.tsx', 4],
  ['screens/agents-grouping.ts', 0],
  ['screens/ScreenFrame.tsx', 0],
  ['screens/Sheet.tsx', 0],
];

const countInlineStyles = (source: string): number => source.match(/style=\{|style="/g)?.length ?? 0;

describe('inline styles (Property 2)', () => {
  it('never exceeds the pre-change baseline in any restyled source file', () => {
    const present = BASELINES.filter(([path]) => existsSync(resolve(here, path)));
    expect(present.length).toBeGreaterThanOrEqual(8);
    fc.assert(
      fc.property(fc.constantFrom(...present), ([path, baseline]) => {
        const source = readFileSync(resolve(here, path), 'utf8');
        return countInlineStyles(source) <= baseline;
      }),
      { numRuns: 100 },
    );
  });
});
