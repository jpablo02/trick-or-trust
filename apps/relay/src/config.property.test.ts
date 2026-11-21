import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import {
  MAX_MAX_CHALLENGES,
  MAX_MAX_POLLS,
  MAX_RATE_LIMIT_PER_MINUTE,
} from './constants.js';

// Feature: guard, Property 10: Relay configuration validation
// **Validates: Requirements 5.10, 5.11**

const NUMERIC = [
  { name: 'PORT', max: 65_535 },
  { name: 'RELAY_RATE_LIMIT_PER_MINUTE', max: MAX_RATE_LIMIT_PER_MINUTE },
  { name: 'RELAY_MAX_CHALLENGES', max: MAX_MAX_CHALLENGES },
  { name: 'RELAY_MAX_POLLS', max: MAX_MAX_POLLS },
] as const;
const ORIGINS = 'RELAY_ALLOWED_ORIGINS';
const KNOWN = new Set<string>([...NUMERIC.map((n) => n.name), ORIGINS]);

/** A slot is either unset, valid, or invalid. Invalid values carry a marker so leaks are detectable. */
interface Slot {
  readonly value: string | undefined;
  readonly valid: boolean;
}

const hex = fc.stringMatching(/^[a-f]{8,12}$/);

const numericSlot = (max: number): fc.Arbitrary<Slot> =>
  fc.oneof(
    fc.constant<Slot>({ value: undefined, valid: true }),
    fc.integer({ min: 1, max }).map<Slot>((n) => ({ value: String(n), valid: true })),
    fc.integer({ min: max + 1, max: 999_999_999 }).map<Slot>((n) => ({ value: String(n), valid: false })),
    fc.constant<Slot>({ value: '0', valid: false }),
    hex.map<Slot>((s) => ({ value: `bad${s}`, valid: false })),
    hex.map<Slot>((s) => ({ value: `-${s.length}.5`, valid: false })),
  );

const originSlot: fc.Arbitrary<Slot> = fc.oneof(
  fc.constant<Slot>({ value: undefined, valid: true }),
  fc.constant<Slot>({ value: '   ', valid: true }),
  fc
    .array(fc.tuple(fc.constantFrom('http', 'https'), hex, fc.option(fc.integer({ min: 1, max: 65_534 }), { nil: undefined })), {
      minLength: 1,
      maxLength: 4,
    })
    .map<Slot>((parts) => ({
      value: parts.map(([scheme, host, port]) => `${scheme}://${host}.example${port === undefined ? '' : `:${port}`}`).join(','),
      valid: true,
    })),
  hex.map<Slot>((s) => ({ value: `leak${s}`, valid: false })),
  hex.map<Slot>((s) => ({ value: `ftp://${s}.example`, valid: false })),
  hex.map<Slot>((s) => ({ value: `https://${s}.example/path`, valid: false })),
  hex.map<Slot>((s) => ({ value: `https://user:pw@${s}.example`, valid: false })),
  hex.map<Slot>((s) => ({ value: `https://ok${s}.example,leak${s}`, valid: false })),
);

const scenario = fc.record({
  numeric: fc.tuple(...NUMERIC.map((n) => numericSlot(n.max))),
  origins: originSlot,
  extra: fc.dictionary(fc.stringMatching(/^[a-z]{3,8}$/), fc.string({ maxLength: 12 }), { maxKeys: 3 }),
});

describe('Property 10: Relay configuration validation', () => {
  it('returns an in-range config or names exactly one offending variable without its value', () => {
    fc.assert(
      fc.property(scenario, ({ numeric, origins, extra }) => {
        const env: Record<string, string | undefined> = { ...extra };
        const slots: Array<[string, Slot]> = [
          ...NUMERIC.map((n, i): [string, Slot] => [n.name, numeric[i] as Slot]),
          [ORIGINS, origins],
        ];
        for (const [name, slot] of slots) env[name] = slot.value;

        const invalid = slots.filter(([, s]) => !s.valid);
        const result = loadConfig(env);

        if (invalid.length === 0) {
          expect(result.ok).toBe(true);
          if (!result.ok) return;
          const c = result.value;
          expect(Number.isInteger(c.port) && c.port >= 1 && c.port <= 65_535).toBe(true);
          expect(c.rateLimitPerMinute).toBeGreaterThanOrEqual(1);
          expect(c.rateLimitPerMinute).toBeLessThanOrEqual(MAX_RATE_LIMIT_PER_MINUTE);
          expect(c.maxChallenges).toBeGreaterThanOrEqual(1);
          expect(c.maxChallenges).toBeLessThanOrEqual(MAX_MAX_CHALLENGES);
          expect(c.maxPolls).toBeGreaterThanOrEqual(1);
          expect(c.maxPolls).toBeLessThanOrEqual(MAX_MAX_POLLS);
          for (const o of c.allowedOrigins) expect(new URL(o).origin).toBe(o);
        } else {
          expect(result.ok).toBe(false);
          if (result.ok) return;
          // Exactly one variable is named, and it is one that really is invalid.
          expect(Object.keys(result.error)).toEqual(['variable']);
          expect(invalid.map(([n]) => n)).toContain(result.error.variable);
          expect(KNOWN.has(result.error.variable)).toBe(true);
          // No offending value appears anywhere in the error.
          const text = JSON.stringify(result.error);
          for (const [, s] of invalid) {
            if (s.value !== undefined && s.value.trim().length >= 3) expect(text).not.toContain(s.value.trim());
          }
        }
      }),
      { numRuns: 200 },
    );
  });
});
