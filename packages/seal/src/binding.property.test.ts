import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { issueBinding, MAX_BINDING_MS, verifyBinding } from './binding.js';
import { jwkToDid } from './did.js';
import { emptyRevocationList, revoke } from './revocation.js';
import { RUNS } from './testing/config.js';
import { arbKeyPair, arbMalformedDid, initKeyPool } from './testing/arbitraries.js';
import type { FailureReason, PublicJwk } from './types.js';

function didOf(jwk: PublicJwk): string {
  const did = jwkToDid(jwk);
  if (!did.ok) throw new Error('did');
  return did.value;
}

const arbNowSeconds = fc.integer({ min: 1_700_000_000, max: 2_000_000_000 });

describe('binding credential properties', () => {
  beforeAll(async () => {
    await initKeyPool();
  });

  // Feature: seal, Property 6: Binding issuance records the right fields and enforces the 30-day cap
  // **Validates: Requirements 4.1, 4.2, 4.3**
  it('Property 6: valid expiry records iss, sub, exp and cnf', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbKeyPair,
        arbKeyPair,
        arbNowSeconds,
        fc.integer({ min: 1, max: MAX_BINDING_MS / 1000 }),
        async (owner, agent, nowSeconds, ttlSeconds) => {
          const now = nowSeconds * 1000;
          const expiresAt = now + ttlSeconds * 1000;
          const ctx = { clock: () => now };
          const issued = await issueBinding(
            { ownerKey: owner.privateJwk, agentDid: didOf(agent.publicJwk), expiresAt },
            ctx,
          );
          expect(issued.ok).toBe(true);
          if (!issued.ok) return;
          const verified = await verifyBinding(
            { credential: issued.value.credential, revocations: emptyRevocationList() },
            ctx,
          );
          expect(verified.ok).toBe(true);
          if (!verified.ok) return;
          expect(verified.value.iss).toBe(didOf(owner.publicJwk));
          expect(verified.value.sub).toBe(didOf(agent.publicJwk));
          expect(verified.value.exp).toBe(expiresAt / 1000);
          expect(verified.value.cnf.jwk).toEqual(agent.publicJwk);
          expect(verified.value.id).toBe(issued.value.id);
        },
      ),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 6: Binding issuance records the right fields and enforces the 30-day cap
  // **Validates: Requirements 4.2, 4.3**
  it('Property 6: expiry at or before now, or beyond 90 days, is invalid_expiry', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbKeyPair,
        arbKeyPair,
        arbNowSeconds,
        fc.oneof(
          fc.integer({ min: -400 * 86_400_000, max: 0 }),
          fc.integer({ min: MAX_BINDING_MS + 1, max: MAX_BINDING_MS + 400 * 86_400_000 }),
        ),
        async (owner, agent, nowSeconds, offset) => {
          const now = nowSeconds * 1000;
          const issued = await issueBinding(
            { ownerKey: owner.privateJwk, agentDid: didOf(agent.publicJwk), expiresAt: now + offset },
            { clock: () => now },
          );
          expect(issued).toEqual({ ok: false, reason: 'invalid_expiry' });
        },
      ),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 2: Malformed keys and identifiers are rejected with the specific reason (binding issuer part)
  // **Validates: Requirements 4.4**
  it('Property 2: a malformed agent Did_Jwk yields invalid_did and no credential', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbMalformedDid, arbNowSeconds, async (owner, badDid, nowSeconds) => {
        const now = nowSeconds * 1000;
        const issued = await issueBinding(
          { ownerKey: owner.privateJwk, agentDid: badDid, expiresAt: now + 3_600_000 },
          { clock: () => now },
        );
        expect(issued).toEqual({ ok: false, reason: 'invalid_did' });
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 5: Failure reason follows the fixed precedence (binding verification part)
  // **Validates: Requirements 4.12**
  it('Property 5: the reported reason is the earliest applicable fault', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbKeyPair,
        arbKeyPair,
        arbNowSeconds,
        fc.record({
          invalidInput: fc.boolean(),
          badSignature: fc.boolean(),
          expired: fc.boolean(),
          unavailable: fc.boolean(),
          revoked: fc.boolean(),
        }),
        async (owner, agent, nowSeconds, faults) => {
          const now = nowSeconds * 1000;
          const expiresAt = now + 3_600_000;
          const issued = await issueBinding(
            { ownerKey: owner.privateJwk, agentDid: didOf(agent.publicJwk), expiresAt },
            { clock: () => now },
          );
          expect(issued.ok).toBe(true);
          if (!issued.ok) return;

          let credential = issued.value.credential;
          if (faults.badSignature) credential = credential.replace(/\.[^.~]+~/, '.AAAA~');
          if (faults.invalidInput) credential = 'garbage';

          let revocations = emptyRevocationList() as ReturnType<typeof emptyRevocationList> | undefined;
          if (faults.revoked) {
            const list = revoke(emptyRevocationList(), issued.value.id);
            if (!list.ok) throw new Error('revoke');
            revocations = list.value;
          }
          if (faults.unavailable) revocations = undefined;

          const at = faults.expired ? expiresAt : now;
          const out = await verifyBinding({ credential, revocations }, { clock: () => at });

          const expected: FailureReason | undefined = faults.invalidInput
            ? 'invalid_input'
            : faults.badSignature
              ? 'invalid_signature'
              : faults.expired
                ? 'expired'
                : faults.unavailable
                  ? 'revocation_unavailable'
                  : faults.revoked
                    ? 'revoked'
                    : undefined;
          if (expected === undefined) expect(out.ok).toBe(true);
          else expect(out).toEqual({ ok: false, reason: expected });
        },
      ),
      { numRuns: RUNS },
    );
  });

  // Feature: one-qr-connect, Property 20: Binding lifetime is accepted up to and rejected beyond 90 days
  // **Validates: Requirements 10.2, 10.8**
  it('Property 20: lifetime from 1 second to 90 days is issued and verified; beyond 90 days is invalid_expiry', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbKeyPair,
        arbKeyPair,
        arbNowSeconds,
        fc.oneof(
          fc.constantFrom(1000, 1001, MAX_BINDING_MS - 1, MAX_BINDING_MS),
          fc.integer({ min: 1000, max: MAX_BINDING_MS }),
        ),
        fc.oneof(
          fc.constantFrom(1, 1000, 86_400_000),
          fc.integer({ min: 1, max: 400 * 86_400_000 }),
        ),
        async (owner, agent, nowSeconds, lifetimeMs, extraMs) => {
          const now = nowSeconds * 1000;
          const ctx = { clock: () => now };
          const agentDid = didOf(agent.publicJwk);

          const within = await issueBinding(
            { ownerKey: owner.privateJwk, agentDid, expiresAt: now + lifetimeMs },
            ctx,
          );
          expect(within.ok).toBe(true);
          if (!within.ok) return;
          const verified = await verifyBinding(
            { credential: within.value.credential, revocations: emptyRevocationList() },
            ctx,
          );
          expect(verified.ok).toBe(true);

          const beyond = await issueBinding(
            { ownerKey: owner.privateJwk, agentDid, expiresAt: now + MAX_BINDING_MS + extraMs },
            ctx,
          );
          expect(beyond).toEqual({ ok: false, reason: 'invalid_expiry' });
        },
      ),
      { numRuns: RUNS },
    );
  });
});
