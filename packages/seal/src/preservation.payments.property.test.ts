import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { authorize } from './limits.js';
import { legacyAuthorize, legacyLimitsAreValid, legacyRecorded } from './legacy-limits.oracle.js';
import { issueMandate, verifyMandate } from './mandate.js';
import { jwkToDid } from './did.js';
import { emptyRevocationList, revoke } from './revocation.js';
import { arbGarbage, arbKeyPair, initKeyPool, keyPool } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import type { PublicJwk, RevocationList } from './types.js';

// Feature: agent-payments, Property 10: Preservation (non-payment inputs).
// The pre-change behavior is kept in legacy-limits.oracle.ts. These tests were written and run green
// on the unchanged code before any source change.

const MINUTE = 60_000;
const BAD_ACTIONS = ['x402.pay'];

const arbText = fc.oneof(
  fc.constantFrom('book', 'buy', 'clinic', 'shop', 'a', 'x'.repeat(256), 'x'.repeat(257), ''),
  fc.string({ maxLength: 40 }),
);
const arbNumber = fc.oneof(
  fc.constantFrom(0, 1, 2, -1, 59, 60, 61, 1440, 1441, 1.5, Number.NaN, Infinity, -Infinity),
  fc.integer({ min: -10, max: 2_000_000_000_000 }),
  fc.double(),
);
const arbField = fc.oneof(arbText, arbNumber, arbGarbage);

/** Limits-like objects: sometimes valid, sometimes with one field replaced, never a payment limits object. */
const arbLimitsLike: fc.Arbitrary<unknown> = fc.oneof(
  arbGarbage,
  fc
    .record({
      action: fc.oneof(arbText, arbField),
      counterparty: fc.oneof(arbText, arbField),
      maxDurationMinutes: fc.oneof(arbNumber, arbField),
      notBefore: fc.oneof(arbNumber, arbField),
      notAfter: fc.oneof(arbNumber, arbField),
    }, { requiredKeys: [] }),
  fc
    .record({
      action: fc.constantFrom('book', 'buy'),
      counterparty: fc.constantFrom('clinic', 'shop'),
      maxDurationMinutes: fc.integer({ min: 1, max: 1440 }),
      notBefore: fc.integer({ min: 1_600_000_000_000, max: 2_000_000_000_000 }),
      windowMs: fc.integer({ min: 0, max: 100 * 60 * MINUTE }),
    })
    .map(({ windowMs, notBefore, ...rest }) => ({ ...rest, notBefore, notAfter: notBefore + windowMs })),
).filter((l) => !(typeof l === 'object' && l !== null && BAD_ACTIONS.includes((l as { action?: string }).action ?? '')));

const arbRequestLike = (limits: unknown): fc.Arbitrary<unknown> => {
  const l = (typeof limits === 'object' && limits !== null ? limits : {}) as Record<string, unknown>;
  const start = typeof l['notBefore'] === 'number' && Number.isSafeInteger(l['notBefore']) ? l['notBefore'] : 1_700_000_000_000;
  return fc.oneof(
    arbGarbage,
    fc.record({
      action: fc.oneof(fc.constant(l['action']), arbField),
      counterparty: fc.oneof(fc.constant(l['counterparty']), arbField),
      start: fc.oneof(
        fc.constantFrom(start, start - 1, start + 1, start + MINUTE),
        fc.integer({ min: start - 10 * MINUTE, max: start + 200 * MINUTE }),
        arbField,
      ),
      durationMinutes: fc.oneof(fc.constantFrom(1, 0, 60, 61, 1440), arbNumber, arbField),
    }, { requiredKeys: [] }),
  );
};

describe('Feature: agent-payments, Property 10: authorize preservation', () => {
  it('equals the oracle for arbitrary non-payment limits and requests', () => {
    fc.assert(
      fc.property(
        arbLimitsLike.chain((limits) => arbRequestLike(limits).map((request) => ({ limits, request }))),
        ({ limits, request }) => {
          expect(authorize(request, limits)).toEqual(legacyAuthorize(request, limits));
        },
      ),
      { numRuns: RUNS * 5 },
    );
  });

  it('equals the oracle on exact boundaries', () => {
    const limits = { action: 'book', counterparty: 'clinic', maxDurationMinutes: 60, notBefore: 1000 * MINUTE, notAfter: 1100 * MINUTE };
    const cases = [
      { start: limits.notBefore, durationMinutes: 60 },
      { start: limits.notBefore - 1, durationMinutes: 60 },
      { start: limits.notAfter - 60 * MINUTE, durationMinutes: 60 },
      { start: limits.notAfter - 60 * MINUTE + 1, durationMinutes: 60 },
      { start: limits.notBefore, durationMinutes: 61 },
      { start: limits.notBefore, durationMinutes: 0 },
      { start: limits.notBefore, durationMinutes: 1.5 },
    ];
    for (const c of cases) {
      const request = { action: 'book', counterparty: 'clinic', ...c };
      expect(authorize(request, limits)).toEqual(legacyAuthorize(request, limits));
    }
  });
});

describe('Feature: agent-payments, Property 10: issueMandate and verifyMandate preservation', () => {
  beforeAll(async () => {
    await initKeyPool();
  }, 60_000);

  const arbValidLimits = fc
    .record({
      action: fc.string({ minLength: 1, maxLength: 60 }).filter((a) => a !== 'x402.pay'),
      counterparty: fc.string({ minLength: 1, maxLength: 60 }),
      maxDurationMinutes: fc.integer({ min: 1, max: 1440 }),
      notBefore: fc.integer({ min: 1_600_000_000_000, max: 2_000_000_000_000 }),
      windowMs: fc.integer({ min: 10_000, max: 30 * 86_400_000 }),
    })
    .map(({ windowMs, notBefore, ...rest }) => ({ ...rest, notBefore, notAfter: notBefore + windowMs }));

  const arbBadValue = fc.constantFrom<unknown>(
    0, -1, 1441, 1.5, Number.NaN, Infinity, '', 'x'.repeat(257), null, undefined, '5', {}, [],
  );
  const arbLimitsForIssue = fc.oneof(
    arbValidLimits,
    fc
      .tuple(arbValidLimits, fc.constantFrom('action', 'counterparty', 'maxDurationMinutes', 'notBefore', 'notAfter'), arbBadValue)
      .map(([l, key, bad]) => ({ ...l, [key]: bad })),
    arbValidLimits.map((l) => ({ ...l, notAfter: l.notBefore })),
    arbValidLimits.map((l) => ({ ...l, notAfter: l.notBefore - 1 })),
    arbValidLimits.map((l) => ({ ...l, extra: 'ignored', maxAmountPerPaymentX: 1 })),
  );

  const arbKeys = fc.tuple(arbKeyPair, arbKeyPair);
  const did = (jwk: PublicJwk): string => {
    const d = jwkToDid(jwk);
    if (!d.ok) throw new Error('did');
    return d.value;
  };

  it('issue returns invalid_limits exactly when the oracle says so, and verify returns the recorded limits', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeys, arbLimitsForIssue, fc.double({ min: 0, max: 1, noNaN: true }), async ([owner, agent], limits, frac) => {
        const l = limits as Record<string, unknown>;
        const now = typeof l['notBefore'] === 'number' && l['notBefore'] >= 0 && Number.isSafeInteger(l['notBefore']) ? l['notBefore'] : 1_700_000_000_000;
        const valid = legacyLimitsAreValid(limits);
        const expiresAt = valid ? now + 5000 + Math.floor(frac * (limits.notAfter - now - 5000 > 0 ? limits.notAfter - now - 5000 : 0)) : now + 5000;
        const issued = await issueMandate(
          { ownerKey: owner.privateJwk, agentDid: did(agent.publicJwk), limits: limits as never, expiresAt },
          { clock: () => now },
        );
        if (!valid || expiresAt > (l['notAfter'] as number)) {
          expect(issued).toEqual({ ok: false, reason: 'invalid_limits' });
          return;
        }
        expect(issued.ok).toBe(true);
        if (!issued.ok) return;
        const verified = await verifyMandate(
          { credential: issued.value.credential, revocations: emptyRevocationList() },
          { clock: () => now },
        );
        expect(verified.ok).toBe(true);
        if (!verified.ok) return;
        expect(verified.value.limits).toEqual(legacyRecorded(limits as never));
        expect(Object.keys(verified.value.limits).sort()).toEqual(
          ['action', 'counterparty', 'maxDurationMinutes', 'notAfter', 'notBefore'],
        );
        expect(verified.value.id).toBe(issued.value.id);
        expect(verified.value.sub).toBe(did(agent.publicJwk));
        expect(verified.value.iss).toBe(did(owner.publicJwk));
      }),
      { numRuns: RUNS },
    );
  }, 60_000);

  it('keeps the verifyMandate failure order: invalid_input, invalid_signature, expired, revocation_unavailable, revoked', async () => {
    const keys = keyPool();
    const owner = keys[0]!;
    const agent = keys[1]!;
    const other = keys[2]!;
    const now = 1_800_000_000_000;
    const limits = { action: 'book', counterparty: 'clinic', maxDurationMinutes: 60, notBefore: now, notAfter: now + 7_200_000 };
    const issue = async (signer = owner) => {
      const r = await issueMandate(
        { ownerKey: signer.privateJwk, agentDid: did(agent.publicJwk), limits, expiresAt: now + 3_600_000 },
        { clock: () => now },
      );
      if (!r.ok) throw new Error('issue');
      return r.value;
    };
    const good = await issue();
    const lists: Array<RevocationList | undefined> = [undefined, emptyRevocationList()];
    const revokedList = revoke(emptyRevocationList(), good.id);
    if (!revokedList.ok) throw new Error('revoke');
    lists.push(revokedList.value);

    // A credential whose signature is broken: swap in the signature of another credential.
    const otherCred = await issue(other);
    const [h, p] = good.credential.split('.');
    const forged = `${h}.${p}.${(otherCred.credential.split('.')[2] ?? '').split('~')[0]}~`;

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('good', 'forged', 'garbage'),
        fc.constantFrom(now, now + 3_600_000, now + 7_200_000, now + 9_000_000),
        fc.constantFrom(0, 1, 2),
        async (kind, at, listIndex) => {
          const credential = kind === 'good' ? good.credential : kind === 'forged' ? forged : 'not-a-credential';
          const list = lists[listIndex];
          const out = await verifyMandate({ credential, revocations: list }, { clock: () => at });
          let expected: string | undefined;
          if (kind === 'garbage') expected = 'invalid_input';
          else if (kind === 'forged') expected = 'invalid_signature';
          else if (at >= now + 3_600_000) expected = 'expired';
          else if (list === undefined) expected = 'revocation_unavailable';
          else if (listIndex === 2) expected = 'revoked';
          if (expected === undefined) expect(out.ok).toBe(true);
          else expect(out).toEqual({ ok: false, reason: expected });
        },
      ),
      { numRuns: RUNS },
    );
  }, 60_000);
});

