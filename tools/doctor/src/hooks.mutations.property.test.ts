import { CREW_MATCHERS, PROTECTED_TOOLS } from '@trick-or-trust/guard/hooks-check';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { validateGuardHooks, type HookFindings } from './hooks.js';

// Feature: doctor-command, Property 15: Broken hook sets are always reported
// **Validates: Requirements 9.3, 9.4, 9.5, 9.6, 9.7, 9.9, 9.18**

const CHECKOUT = '/work/repo';
const INPUT = { checkout: CHECKOUT, platform: 'linux' as NodeJS.Platform };

type Hook = Record<string, unknown>;

function guardCommand(root: string, matcher: string): string {
  const flag = PROTECTED_TOOLS.includes(matcher) ? `--check-paths=${matcher}` : '--assume-sensitive';
  return `node "${root}/packages/guard/dist/bin/guard.js" ${flag}`;
}

function goodHook(matcher: string): Hook {
  return {
    id: `ttt-${matcher.replace(/\W/g, '')}`,
    name: `Guard ${matcher}`,
    event: 'PreToolUse',
    matcher,
    command: guardCommand(CHECKOUT, matcher),
    timeout: 300,
    enabled: true,
  };
}

const goodSet = (): Hook[] => CREW_MATCHERS.map(goodHook);
const run = (hooks: Hook[]): HookFindings => validateGuardHooks({ hooks }, INPUT);

type Category = 'missing' | 'duplicated' | 'extra' | 'disabled' | 'badFlags' | 'foreignPaths';

interface Mutation {
  readonly category: Category;
  readonly hooks: Hook[];
}

const matcherArb = fc.constantFrom(...CREW_MATCHERS);
const extraMatcherArb = fc
  .stringMatching(/^[a-z_]{1,12}$/)
  .filter((m) => !CREW_MATCHERS.includes(m))
  .map((m) => `x_${m}`);
const foreignRootArb = fc
  .stringMatching(/^[a-z]{1,10}$/)
  .map((s) => `/other/${s}`);
const badEnabledArb = fc.constantFrom<unknown>(false, 'true', 1, 0, null, 'yes', undefined);

const mutationArb: fc.Arbitrary<Mutation> = fc.oneof(
  matcherArb.map((m): Mutation => ({
    category: 'missing',
    hooks: goodSet().filter((h) => h['matcher'] !== m),
  })),
  matcherArb.map((m): Mutation => ({
    category: 'duplicated',
    hooks: [...goodSet(), goodHook(m)],
  })),
  fc.tuple(extraMatcherArb, fc.boolean()).map(([m, shell]): Mutation => ({
    category: 'extra',
    hooks: [
      ...goodSet(),
      { ...goodHook(m), command: shell ? guardCommand(CHECKOUT, m) : 'ttt-guard --assume-sensitive' },
    ],
  })),
  fc.tuple(matcherArb, badEnabledArb).map(([m, value]): Mutation => ({
    category: 'disabled',
    hooks: goodSet().map((h) => {
      if (h['matcher'] !== m) return h;
      const copy = { ...h };
      if (value === undefined) delete copy['enabled'];
      else copy['enabled'] = value;
      return copy;
    }),
  })),
  matcherArb.map((m): Mutation => ({
    category: 'badFlags',
    hooks: goodSet().map((h) =>
      h['matcher'] === m
        ? {
            ...h,
            command: `node "${CHECKOUT}/packages/guard/dist/bin/guard.js" ${
              PROTECTED_TOOLS.includes(m) ? '--assume-sensitive' : '--check-paths=grep'
            }`,
          }
        : h,
    ),
  })),
  fc.tuple(matcherArb, foreignRootArb).map(([m, root]): Mutation => ({
    category: 'foreignPaths',
    hooks: goodSet().map((h) =>
      h['matcher'] === m ? { ...h, command: guardCommand(root, m) } : h,
    ),
  })),
);

describe('validateGuardHooks mutations (Property 15)', () => {
  it('reports no findings for the correct hook set', () => {
    const f = run(goodSet());
    expect(f.fileValid).toBe(true);
    for (const c of ['missing', 'duplicated', 'extra', 'disabled', 'badFlags', 'foreignPaths'] as const) {
      expect(f[c]).toEqual([]);
    }
  });

  it('Broken hook sets are always reported', () => {
    fc.assert(
      fc.property(mutationArb, ({ category, hooks }) => {
        const f = run(hooks);
        expect(f.fileValid).toBe(true);
        expect(f[category].length).toBeGreaterThan(0);
      }),
      { numRuns: 100 },
    );
  });
});
