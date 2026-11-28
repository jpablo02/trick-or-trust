import {
  COOLDOWN_CODES,
  denyReason,
  isCoolingDown,
  isPaused,
  loadDenials,
  recordDenial,
  type DenyCode,
} from '@trick-or-trust/guard';
import { PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PAY_GUARD_CODES, payErrorMessage } from './errors.js';
import { paymentHash } from './purpose.js';
import { NOW, PAY_TO } from './testing/arbitraries.js';
import { createWorld, STORE } from './testing/world.js';

// Observed on the unfixed code: these hold before and after the Finding 6 wording change.
const COOLDOWN_MS = 600_000;
const OTHER_PAY_GUARD_CODES = PAY_GUARD_CODES.filter((code) => code !== 'retry_cooldown');

const requirementArb = fc.record({
  scheme: fc.constant('exact'),
  network: fc.constant(PAYMENT_NETWORK),
  asset: fc.constant(PAYMENT_ASSET),
  amount: fc.integer({ min: 1, max: 1_000_000 }),
  payTo: fc.constant(PAY_TO),
});
const originArb = fc.constantFrom('https://shop.example', 'https://other.example', 'https://lab.example');

describe('Finding 6 preservation (property)', () => {
  /**
   * Feature: live-run-findings, Property 9: Preservation - Shell-command cooldown wording and cooldown rules
   * **Validates: Requirements 3.6**
   */
  it('the shell-command message keeps "this exact action" and the retry hint', () => {
    const text = denyReason('retry_cooldown');
    expect(text).toBe(
      'Denied again: your owner did not approve this exact action a few minutes ago. Do not retry on your own; ask your owner first.',
    );
  });

  it('COOLDOWN_CODES is exactly the same list', () => {
    expect([...COOLDOWN_CODES]).toEqual([
      'owner_no_answer',
      'owner_declined',
      'signature_mismatch',
      'response_expired',
      'response_mismatch',
      'response_rejected',
    ]);
    expect(COOLDOWN_CODES).not.toContain('retry_cooldown');
  });

  it('every other pay guard code keeps its denyReason text', () => {
    fc.assert(
      fc.property(fc.constantFrom(...OTHER_PAY_GUARD_CODES), (code) => {
        expect(payErrorMessage(code)).toBe(denyReason(code as DenyCode));
      }),
    );
  });

  it('the cooldown key is the payment hash: same shop and price match, other origin or amount does not', () => {
    fc.assert(
      fc.property(originArb, requirementArb, (origin, requirement) => {
        const hash = paymentHash(origin, requirement);
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        expect(paymentHash(origin, { ...requirement })).toBe(hash);
        expect(paymentHash(origin, { ...requirement, amount: requirement.amount + 1 })).not.toBe(hash);
        expect(paymentHash(`${origin}.x`, requirement)).not.toBe(hash);
      }),
    );
  });

  it('a recorded denial cools down for exactly the cooldown, and three denials pause everything', async () => {
    await fc.assert(
      fc.asyncProperty(originArb, requirementArb, fc.integer({ min: 0, max: COOLDOWN_MS * 2 }), async (origin, requirement, elapsed) => {
        const world = await createWorld({});
        const hash = paymentHash(origin, requirement);
        await recordDenial(world.fs, STORE, hash, NOW, COOLDOWN_MS);
        const records = await loadDenials(world.fs, STORE);
        expect(isCoolingDown(records, hash, NOW + elapsed, COOLDOWN_MS)).toBe(elapsed < COOLDOWN_MS);
        const other = paymentHash(origin, { ...requirement, amount: requirement.amount + 1 });
        expect(isCoolingDown(records, other, NOW + elapsed, COOLDOWN_MS)).toBe(false);
        expect(isPaused(records, NOW, COOLDOWN_MS, 1)).toBe(true);
        expect(isPaused(records, NOW, COOLDOWN_MS, 3)).toBe(false);
      }),
      { numRuns: 25 },
    );
  });
});
