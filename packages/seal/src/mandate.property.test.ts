import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { jwkToDid } from './did.js';
import { issueMandate, verifyMandate } from './mandate.js';
import { emptyRevocationList } from './revocation.js';
import { RUNS } from './testing/config.js';
import { arbKeyPair, arbMalformedDid, initKeyPool } from './testing/arbitraries.js';
import type { MandateLimits } from './types.js';

const MINUTE_MS = 60_000;

/** Valid scenario: Clock (whole seconds) < expiry <= notAfter, valid limits. */
const arbValidScenario = fc
  .record({
    nowSeconds: fc.integer({ min: 1_700_000_000, max: 2_000_000_000 }),
    action: fc.string({ minLength: 1, maxLength: 256 }),
    counterparty: fc.string({ minLength: 1, maxLength: 256 }),
    maxDurationMinutes: fc.integer({ min: 1, max: 1440 }),
    expirySeconds: fc.integer({ min: 1, max: 30 * 86_400 }),
    extraAfterMs: fc.integer({ min: 0, max: 86_400_000 }),
    windowMs: fc.integer({ min: 1, max: 30 * 86_400_000 }),
  })
  .map((s) => {
    const now = s.nowSeconds * 1000;
    const expiresAt = now + s.expirySeconds * 1000;
    const notAfter = expiresAt + s.extraAfterMs;
    const limits: MandateLimits = {
      action: s.action,
      counterparty: s.counterparty,
      maxDurationMinutes: s.maxDurationMinutes,
      notBefore: Math.max(0, notAfter - s.windowMs),
      notAfter,
    };
    return { now, expiresAt, limits };
  });

type Violation =
  | 'emptyAction'
  | 'longAction'
  | 'emptyCounterparty'
  | 'longCounterparty'
  | 'durationZero'
  | 'durationTooBig'
  | 'durationFraction'
  | 'windowEmpty'
  | 'windowInverted'
  | 'expiryNotAfterClock'
  | 'expiryBeforeClock'
  | 'expiryBeyondNotAfter';

const arbViolation = fc.constantFrom<Violation>(
  'emptyAction', 'longAction', 'emptyCounterparty', 'longCounterparty',
  'durationZero', 'durationTooBig', 'durationFraction',
  'windowEmpty', 'windowInverted',
  'expiryNotAfterClock', 'expiryBeforeClock', 'expiryBeyondNotAfter',
);

describe('mandate credential properties', () => {
  beforeAll(async () => {
    await initKeyPool();
  });

  // Feature: seal, Property 7: Mandate issuance validates limits and records them
  // **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7**
  it('Property 7: valid limits and expiry record everything with unique id and cnf', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbKeyPair, arbValidScenario, async (owner, agent, sc) => {
        const agentDid = jwkToDid(agent.publicJwk);
        if (!agentDid.ok) throw new Error('did');
        const ctx = { clock: () => sc.now };
        const args = { ownerKey: owner.privateJwk, agentDid: agentDid.value, limits: sc.limits, expiresAt: sc.expiresAt };

        const first = await issueMandate(args, ctx);
        const second = await issueMandate(args, ctx);
        expect(first.ok).toBe(true);
        expect(second.ok).toBe(true);
        if (!first.ok || !second.ok) return;
        expect(first.value.id).not.toBe(second.value.id);

        const verified = await verifyMandate(
          { credential: first.value.credential, revocations: emptyRevocationList() },
          ctx,
        );
        expect(verified.ok).toBe(true);
        if (!verified.ok) return;
        expect(verified.value.limits).toEqual(sc.limits);
        expect(verified.value.sub).toBe(agentDid.value);
        expect(verified.value.cnf.jwk).toEqual(agent.publicJwk);
        expect(verified.value.id).toBe(first.value.id);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 7: Mandate issuance validates limits and records them (violations)
  // **Validates: Requirements 5.3, 5.4, 5.5, 5.6, 5.7**
  it('Property 7: any limits or expiry violation yields invalid_limits and no credential', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbKeyPair,
        arbKeyPair,
        arbValidScenario,
        arbViolation,
        fc.integer({ min: 1, max: 10 * MINUTE_MS }),
        fc.integer({ min: 1, max: 1_000_000 }),
        async (owner, agent, sc, violation, delta, big) => {
          const agentDid = jwkToDid(agent.publicJwk);
          if (!agentDid.ok) throw new Error('did');
          let limits: MandateLimits = { ...sc.limits };
          let expiresAt = sc.expiresAt;
          switch (violation) {
            case 'emptyAction': limits = { ...limits, action: '' }; break;
            case 'longAction': limits = { ...limits, action: 'a'.repeat(256 + big % 100 + 1) }; break;
            case 'emptyCounterparty': limits = { ...limits, counterparty: '' }; break;
            case 'longCounterparty': limits = { ...limits, counterparty: 'c'.repeat(256 + big % 100 + 1) }; break;
            case 'durationZero': limits = { ...limits, maxDurationMinutes: -(big % 5) }; break;
            case 'durationTooBig': limits = { ...limits, maxDurationMinutes: 1440 + big }; break;
            case 'durationFraction': limits = { ...limits, maxDurationMinutes: sc.limits.maxDurationMinutes + 0.5 }; break;
            case 'windowEmpty': limits = { ...limits, notBefore: limits.notAfter }; break;
            case 'windowInverted': limits = { ...limits, notBefore: limits.notAfter + delta }; break;
            case 'expiryNotAfterClock': expiresAt = sc.now; break;
            case 'expiryBeforeClock': expiresAt = sc.now - delta; break;
            case 'expiryBeyondNotAfter': expiresAt = limits.notAfter + delta; break;
          }
          const result = await issueMandate(
            { ownerKey: owner.privateJwk, agentDid: agentDid.value, limits, expiresAt },
            { clock: () => sc.now },
          );
          expect(result).toEqual({ ok: false, reason: 'invalid_limits' });
        },
      ),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 2: Malformed keys and identifiers are rejected with the specific reason (mandate issuer)
  // **Validates: Requirements 5.1**
  it('Property 2: a malformed agent Did_Jwk yields invalid_did and no credential', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbValidScenario, arbMalformedDid, async (owner, sc, badDid) => {
        const result = await issueMandate(
          { ownerKey: owner.privateJwk, agentDid: badDid, limits: sc.limits, expiresAt: sc.expiresAt },
          { clock: () => sc.now },
        );
        expect(result).toEqual({ ok: false, reason: 'invalid_did' });
      }),
      { numRuns: RUNS },
    );
  });
});
