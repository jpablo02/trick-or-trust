import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY, parsePolicy, serializePolicy, type Policy } from './index.js';

const name = fc
  .string({ minLength: 1, maxLength: 12 })
  .map((s) => s.trim())
  .filter((s) => s.length > 0);

const names = fc.array(name, { maxLength: 6 });

/**
 * Valid Policy: canonical lists (sorted, unique) and no tool name in two
 * different class lists. Each class list draws from its own name prefix.
 */
const classNames = (prefix: string) =>
  fc.array(name.map((n) => `${prefix}${n}`), { maxLength: 6 }).map((l) => [...new Set(l)].sort());
const canonical = (l: string[]) => [...new Set(l)].sort();

const validPolicy: fc.Arbitrary<Policy> = fc.record({
  version: fc.constant(1 as const),
  readOnlyTools: classNames('r:'),
  sensitiveTools: classNames('s:'),
  fileWriteTools: classNames('f:'),
  pathFields: names.map(canonical),
  shellTools: classNames('h:'),
  commandFields: names.map(canonical),
  safeShellCommands: names.map(canonical),
});

describe('Policy round trip', () => {
  // Feature: guard, Property 23
  // **Validates: Requirements 9.12**
  it('parsePolicy(serializePolicy(p)) equals p for any valid Policy', () => {
    fc.assert(
      fc.property(validPolicy, (p) => {
        const r = parsePolicy(serializePolicy(p));
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.value).toEqual(p);
      }),
      { numRuns: 200 },
    );
  });

  it('round trips the default policy', () => {
    const r = parsePolicy(serializePolicy(DEFAULT_POLICY));
    expect(r.ok).toBe(true);
    if (r.ok) expect(serializePolicy(r.value)).toBe(serializePolicy(DEFAULT_POLICY));
  });
});
