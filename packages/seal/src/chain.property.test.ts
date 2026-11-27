import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { verifyBinding } from './binding.js';
import { verifyChain } from './chain.js';
import { verifyMandate } from './mandate.js';
import { emptyRevocationList, revoke } from './revocation.js';
import {
  arbActionRequest,
  arbChain,
  initKeyPool,
  realChainIssuers,
  type ChainBundle,
} from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { SpyNonceStore } from './testing/doubles.js';
import type { ActionRequest, FailureReason, ActionMandateLimits, RevocationList, Instant } from './types.js';

const MIN = 60_000;
const DAY = 86_400_000;
const arbCase = arbChain(realChainIssuers);

beforeAll(async () => {
  await initKeyPool();
}, 60_000);

function runChain(
  b: ChainBundle,
  over: { at?: Instant; revocations?: RevocationList; action?: ActionRequest; store?: SpyNonceStore } = {},
) {
  const store = over.store ?? new SpyNonceStore();
  const result = verifyChain(
    { ...b.args, revocations: over.revocations ?? emptyRevocationList(), action: over.action ?? b.args.action },
    { clock: () => over.at ?? b.now, nonceStore: store },
  );
  return { result, store };
}

/** The mandate credential is the agent presentation without its key-binding JWT. */
const mandateOf = (b: ChainBundle): string => {
  const p = b.args.agentPresentation;
  return p.slice(0, p.lastIndexOf('~') + 1);
};

function revokeIds(...ids: string[]): RevocationList {
  let list = emptyRevocationList();
  for (const id of ids) {
    const r = revoke(list, id);
    if (!r.ok) throw new Error('revoke failed');
    list = r.value;
  }
  return list;
}

/** Independent reference for Property 17's out-of-limits requests. */
function inLimits(r: ActionRequest, l: ActionMandateLimits): boolean {
  return (
    r.action === l.action &&
    r.counterparty === l.counterparty &&
    Number.isInteger(r.durationMinutes) &&
    r.durationMinutes >= 1 &&
    r.durationMinutes <= l.maxDurationMinutes &&
    r.start >= l.notBefore &&
    r.start + r.durationMinutes * MIN <= l.notAfter
  );
}

const LIMIT_REASONS: readonly FailureReason[] = [
  'invalid_input',
  'action_not_allowed',
  'counterparty_not_allowed',
  'duration_exceeded',
  'outside_date_range',
];

describe('chain verification properties', () => {
  // Feature: seal, Property 17: Valid chains succeed and expose only disclosed owner claims
  // **Validates: Requirements 9.1, 9.2, 9.9, 9.10, 9.11, 12.2, 12.3**
  it('Property 17: a valid chain succeeds, exposes only the disclosed name and consumes the nonce once', async () => {
    await fc.assert(
      fc.asyncProperty(arbCase, async (c) => {
        const b = await c.build();
        const { result, store } = runChain(b);
        const r = await result;
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.ownerClaims).toEqual({ name: b.claims.name });
        expect(r.value.limits).toEqual(b.limits);
        expect(store.consumed).toEqual([b.args.expectedNonce]);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 17: Valid chains succeed and expose only disclosed owner claims
  // **Validates: Requirements 9.10, 9.11**
  it('Property 17: a mandate never authorizes an action outside its limits, and failures carry no claims', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbCase.chain((c) => fc.tuple(fc.constant(c), arbActionRequest(c.spec.limits))),
        async ([c, action]) => {
          const b = await c.build();
          const { result, store } = runChain(b, { action });
          const r = await result;
          expect(r.ok).toBe(inLimits(action, b.limits));
          if (r.ok) {
            expect(store.consumed).toHaveLength(1);
          } else {
            expect(LIMIT_REASONS).toContain(r.reason);
            expect(Object.keys(r)).toEqual(['ok', 'reason']);
            expect(store.untouched).toBe(true);
          }
        },
      ),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 16: Broken links yield chain_broken
  // **Validates: Requirements 4.11, 5.12, 9.3, 9.4, 9.5, 9.6, 9.7, 12.8**
  it.each([1, 2, 3, 4] as const)('Property 16: breaking link %i yields chain_broken and leaves the nonce alone', async (link) => {
    await fc.assert(
      fc.asyncProperty(arbCase, async (c) => {
        const valid = await c.build();
        const broken = await valid.breakLink(link);
        const { result, store } = runChain(broken);
        expect(await result).toEqual({ ok: false, reason: 'chain_broken' });
        expect(store.untouched).toBe(true);
      }),
      { numRuns: RUNS },
    );
  }, 60_000);

  // Feature: seal, Property 13: Key binding rejects any other signer
  // **Validates: Requirements 8.5, 9.8, 12.1**
  it('Property 13: an agent presentation signed by a key other than the mandate cnf key is rejected', async () => {
    await fc.assert(
      fc.asyncProperty(arbCase, async (c) => {
        const b = await c.build();
        const impostor = await realChainIssuers.createPresentation(
          {
            holderKey: b.keys.owner.privateJwk, // the owner's key is not the agent's key
            credential: mandateOf(b),
            claims: [],
            nonce: b.args.expectedNonce,
            audience: b.args.expectedAudience,
          },
          { clock: () => b.now },
        );
        if (!impostor.ok) throw new Error('fixture');
        const { result, store } = runChain({
          ...b,
          args: { ...b.args, agentPresentation: impostor.value.presentation },
        });
        expect(await result).toEqual({ ok: false, reason: 'key_binding_mismatch' });
        expect(store.untouched).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 14: Expired credentials are always rejected
  // **Validates: Requirements 3.12, 4.7, 5.8, 12.2**
  it('Property 14: binding and mandate are expired from the exact expiry instant up to 365 days later', async () => {
    await fc.assert(
      fc.asyncProperty(arbCase, fc.integer({ min: 0, max: 365 * DAY }), async (c, offset) => {
        const b = await c.build();
        const bindingExp = b.now + c.spec.bindingTtlSeconds * 1000;
        const mandateExp = b.limits.notAfter - (b.limits.notAfter % 1000);
        const revocations = emptyRevocationList();
        expect(await verifyBinding({ credential: b.args.binding, revocations }, { clock: () => bindingExp + offset })).toEqual({
          ok: false,
          reason: 'expired',
        });
        expect(await verifyMandate({ credential: mandateOf(b), revocations }, { clock: () => mandateExp + offset })).toEqual({
          ok: false,
          reason: 'expired',
        });
        // The chain as a whole fails with `expired` once the earliest credential has expired.
        const earliest = Math.min(bindingExp, mandateExp, b.now + c.spec.personTtlSeconds * 1000);
        const { result, store } = runChain(b, { at: earliest + offset });
        expect(await result).toEqual({ ok: false, reason: 'expired' });
        expect(store.untouched).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 15: Revoked credentials are always rejected
  // **Validates: Requirements 3.13, 4.8, 5.9, 10.3, 10.8, 12.3**
  it('Property 15: a revoked person, binding or mandate id is rejected, and a revoked binding fails the chain', async () => {
    await fc.assert(
      fc.asyncProperty(arbCase, fc.constantFrom('person', 'binding', 'mandate'), async (c, which) => {
        const b = await c.build();
        const revocations = revokeIds(b.ids[which]);
        if (which === 'binding') {
          expect(await verifyBinding({ credential: b.args.binding, revocations }, { clock: () => b.now })).toEqual({
            ok: false,
            reason: 'revoked',
          });
        }
        if (which === 'mandate') {
          expect(await verifyMandate({ credential: mandateOf(b), revocations }, { clock: () => b.now })).toEqual({
            ok: false,
            reason: 'revoked',
          });
        }
        const { result, store } = runChain(b, { revocations });
        expect(await result).toEqual({ ok: false, reason: 'revoked' });
        expect(store.untouched).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 11: A nonce is single-use (chain part)
  // **Validates: Requirements 9.13, 12.4**
  it('Property 11: a reused nonce is rejected on the second verification', async () => {
    await fc.assert(
      fc.asyncProperty(arbCase, async (c) => {
        const b = await c.build();
        const store = new SpyNonceStore();
        expect((await runChain(b, { store }).result).ok).toBe(true);
        expect(await runChain(b, { store }).result).toEqual({ ok: false, reason: 'nonce_reused' });
        expect(store.consumed).toHaveLength(1);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 17: A mandate never authorizes an action outside its limits (audience part)
  // **Validates: Requirements 9.10, 9.11**
  it('Property 17: a mandate for counterparty A presented with expectedAudience B is always rejected', async () => {
    await fc.assert(
      fc.asyncProperty(arbCase, fc.string({ minLength: 1, maxLength: 40 }), async (c, other) => {
        const b = await c.build();
        const audience = other === b.limits.counterparty ? `${other}x` : other;
        const { result, store } = runChain({ ...b, args: { ...b.args, expectedAudience: audience } });
        const r = await result;
        expect(r.ok).toBe(false);
        expect(store.untouched).toBe(true);
        // With the audience matching the action counterparty the presentation itself is checked first.
        const direct = runChain(
          { ...b, args: { ...b.args, expectedAudience: audience } },
          { action: { ...b.args.action, counterparty: audience } },
        );
        expect(await direct.result).toEqual({ ok: false, reason: 'audience_mismatch' });
        expect(direct.store.untouched).toBe(true);
        // A presentation made for the right audience but an action aimed at B is rejected by the counterparty check.
        const aimed = runChain(b, { action: { ...b.args.action, counterparty: audience } });
        expect(await aimed.result).toEqual({ ok: false, reason: 'counterparty_not_allowed' });
        expect(aimed.store.untouched).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 18: A failing credential stops dependent checks
  // **Validates: Requirements 9.1, 9.2, 9.12, 10.3**
  it('Property 18: the first failing stage decides the reason and later stages do not run', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbCase.chain((c) => fc.tuple(fc.constant(c), arbActionRequest(c.spec.limits))),
        async ([c, action]) => {
          const b = await c.build();
          // A revoked person wins over a revoked binding, a broken link and any limit violation.
          const bad = { ...action, action: `${action.action}!` };
          const broken = await b.breakLink(2);
          const first = runChain(broken, { revocations: revokeIds(broken.ids.person, broken.ids.binding), action: bad });
          expect(await first.result).toEqual({ ok: false, reason: 'revoked' });
          expect(first.store.untouched).toBe(true);
          // A revoked binding wins over a broken link.
          const second = runChain(broken, { revocations: revokeIds(broken.ids.binding), action: bad });
          expect(await second.result).toEqual({ ok: false, reason: 'revoked' });
          expect(second.store.untouched).toBe(true);
          // A broken link wins over a limit violation.
          const third = runChain(broken, { action: bad });
          expect(await third.result).toEqual({ ok: false, reason: 'chain_broken' });
          expect(third.store.untouched).toBe(true);
          // A limit violation is reported without consuming the nonce.
          // The counterparty is pinned to the audience: a counterparty mismatch is checked before the limits.
          const fourth = runChain(b, { action: { ...bad, counterparty: b.args.expectedAudience } });
          expect(await fourth.result).toEqual({ ok: false, reason: 'action_not_allowed' });
          expect(fourth.store.untouched).toBe(true);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
