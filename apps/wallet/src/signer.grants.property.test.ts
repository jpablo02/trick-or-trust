import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createOwnerSigner, SignerError, type SignerErrorCode } from './signer';
import { GRANT_TTL_MS, GrantLedger, type Grant, type GrantPurpose, type GrantSteps } from './unlock/grant-ledger';
import { generateTestKey, type TestKey } from './testing/keys';
import { RUNS } from './testing/constants';

// Feature: wallet, Property 4: Signing needs exactly one fresh grant
// **Validates: Requirements 2.7, 4.5, 4.6, 4.9, 16.6**

const PURPOSES: GrantPurpose[] = ['proof', 'binding', 'challenge', 'mandate', 'revoke'];
const purpose = fc.constantFrom(...PURPOSES);
const stepsArb: fc.Arbitrary<GrantSteps> = fc.oneof(
  purpose.map((p) => [p] as const),
  fc.constant(['challenge', 'mandate'] as const),
);
const age = fc.oneof(fc.integer({ min: 0, max: GRANT_TTL_MS - 1 }), fc.integer({ min: GRANT_TTL_MS, max: 500_000 }));
const attempt = fc.record({
  forged: fc.boolean(),
  // Bias towards the right steps so two-step grants are exercised.
  step: fc.oneof(purpose, fc.constantFrom<GrantPurpose>('challenge', 'mandate')),
  age,
});
const op = fc.oneof(
  fc.constantFrom({ kind: 'none' as const }, { kind: 'denied' as const }),
  fc.record({
    kind: fc.constant('granted' as const),
    steps: stepsArb,
    issuedAt: fc.integer({ min: 0, max: 1_000_000 }),
    attempts: fc.array(attempt, { maxLength: 4 }),
  }),
);

function owner(k: TestKey) {
  return {
    getOwner: async () => ({
      mode: 'policy' as const,
      privateKey: k.privateKey,
      publicJwk: k.publicJwk,
      did: k.did as never,
      createdAt: 0,
    }),
  };
}

const heldIds = (ledger: GrantLedger): Set<string> =>
  new Set((ledger as unknown as { entries: Map<string, unknown> }).entries.keys());

describe('Feature: wallet, Property 4: Signing needs exactly one fresh grant', () => {
  it('signs only after a fresh granted result, once per named step, in order, and holds no key afterwards', async () => {
    const k = await generateTestKey();
    const store = owner(k);
    await fc.assert(
      fc.asyncProperty(fc.array(op, { maxLength: 50 }), async (ops) => {
        const ledger = new GrantLedger();
        let subtleCalls = 0;
        const subtle = {
          sign: (...a: Parameters<SubtleCrypto['sign']>) => {
            subtleCalls += 1;
            return crypto.subtle.sign(...a);
          },
        };
        let expectedSigs = 0;
        const alive = new Set<string>();

        for (const o of ops) {
          if (o.kind !== 'granted') {
            // Nothing or a denied gate result: there is no grant to sign with.
            const before = subtleCalls;
            const signer = await createOwnerSigner({ grant: undefined, step: 'proof', ledger, store, clock: () => 0, subtle });
            await expect(signer.sign('a.b')).rejects.toMatchObject({ code: 'no_grant' });
            expect(subtleCalls).toBe(before);
            continue;
          }
          const key = k.privateKey;
          const grant: Grant = ledger.mint(o.steps, o.issuedAt, key);
          alive.add(grant.id);
          let cursor = 0;
          let dead: 'expired' | 'consumed' | null = null;
          for (const a of o.attempts) {
            const clock = () => o.issuedAt + a.age;
            const used: Grant = a.forged ? ({ ...grant } as Grant) : grant;
            const signer = await createOwnerSigner({ grant: used, step: a.step, ledger, store, clock, subtle });
            const before = subtleCalls;
            let expected: SignerErrorCode | 'ok' | 'any';
            if (a.forged) expected = dead === null ? 'no_grant' : 'any';
            else if (dead === 'expired') expected = 'grant_expired';
            else if (dead === 'consumed') expected = 'grant_consumed';
            else if (a.age >= GRANT_TTL_MS) expected = 'grant_expired';
            else if (o.steps[cursor] !== a.step) expected = 'wrong_step';
            else expected = 'ok';

            if (expected === 'ok') {
              const sig = await signer.sign('a.b');
              expect(sig).toMatch(/^[A-Za-z0-9_-]{86}$/);
              expect(subtleCalls).toBe(before + 1);
              expectedSigs += 1;
              cursor += 1;
              if (cursor >= o.steps.length) dead = 'consumed';
            } else {
              const err = await signer.sign('a.b').then(
                () => undefined,
                (e: unknown) => e,
              );
              expect(err).toBeInstanceOf(SignerError);
              if (expected !== 'any') expect((err as SignerError).code).toBe(expected);
              expect(subtleCalls).toBe(before);
              if (!a.forged && dead === null) dead = expected === 'grant_expired' ? 'expired' : 'consumed';
            }
            // A forged copy never touches the real grant's state.
            if (dead !== null) alive.delete(grant.id);
            expect(heldIds(ledger).has(grant.id)).toBe(dead === null);
          }
        }
        expect(subtleCalls).toBe(expectedSigs);
        expect(heldIds(ledger)).toEqual(alive);
      }),
      { numRuns: RUNS },
    );
  });

  it('rejects a grant fabricated outside the ledger and a missing grant without signing', async () => {
    const k = await generateTestKey();
    await fc.assert(
      fc.asyncProperty(stepsArb, purpose, fc.uuid(), async (steps, step, id) => {
        const ledger = new GrantLedger();
        let calls = 0;
        const subtle = {
          sign: (...a: Parameters<SubtleCrypto['sign']>) => {
            calls += 1;
            return crypto.subtle.sign(...a);
          },
        };
        const forged: Grant = Object.freeze({ id, steps, issuedAt: 0 });
        const signer = await createOwnerSigner({ grant: forged, step, ledger, store: owner(k), clock: () => 0, subtle });
        await expect(signer.sign('a.b')).rejects.toMatchObject({ code: 'no_grant' });
        expect(calls).toBe(0);
      }),
      { numRuns: RUNS },
    );
  });
});
