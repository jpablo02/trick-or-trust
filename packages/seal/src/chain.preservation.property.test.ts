import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { issueBinding } from './binding.js';
import { verifyChain, verifyChainParts, type VerifyChainArgs } from './chain.js';
import { didToJwk, jwkToDid } from './did.js';
import { legacyVerifyChain } from './legacy-chain.oracle.js';
import { issueMandate } from './mandate.js';
import { createPersonPresentation, issuePersonCredential } from './person.js';
import { createPresentation } from './presentation.js';
import { emptyRevocationList, revoke } from './revocation.js';
import {
  arbActionRequest,
  arbChain,
  initKeyPool,
  keyPool,
  realChainIssuers,
  type ChainBundle,
} from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { SpyNonceStore } from './testing/doubles.js';
import { PAYMENT_ASSET, PAYMENT_NETWORK } from './types.js';
import type { AnyActionRequest, PaymentMandateLimits, PaymentRequest, RevocationList } from './types.js';

const HOUR = 3_600_000;
const DAY = 86_400_000;

beforeAll(async () => {
  await initKeyPool();
}, 60_000);

function revokeIds(...ids: string[]): RevocationList {
  let list = emptyRevocationList();
  for (const id of ids) {
    const r = revoke(list, id);
    if (!r.ok) throw new Error('revoke failed');
    list = r.value;
  }
  return list;
}

function must<T>(r: { ok: true; value: T } | { ok: false; reason: string }): T {
  if (!r.ok) throw new Error(r.reason);
  return r.value;
}

/** Runs the current and the legacy implementation on fresh, equal stores and compares everything observable. */
async function expectSame(
  args: VerifyChainArgs,
  at: number,
  prime = false,
  expected?: { mandateId: string; ownerDid: string; agentDid: string },
): Promise<void> {
  const a = new SpyNonceStore();
  const b = new SpyNonceStore();
  if (prime) {
    await a.consume(args.expectedNonce);
    await b.consume(args.expectedNonce);
  }
  const current = await verifyChain(args, { clock: () => at, nonceStore: a });
  const legacy = await legacyVerifyChain(args, { clock: () => at, nonceStore: b });
  // The three additive fields (mandateId, ownerDid, agentDid) are the only difference from the oracle.
  if (current.ok) {
    const { mandateId, ownerDid, agentDid, ...rest } = current.value;
    if (expected) expect({ mandateId, ownerDid, agentDid }).toEqual(expected);
    else {
      expect(typeof mandateId).toBe('string');
      expect(ownerDid.startsWith('did:jwk:')).toBe(true);
      expect(agentDid.startsWith('did:jwk:')).toBe(true);
    }
    expect({ ok: true, value: rest }).toEqual(legacy);
  } else {
    expect(current).toEqual(legacy);
  }
  expect(a.calls).toEqual(b.calls);
  expect(a.consumed).toEqual(b.consumed);
}

function asArgs(b: ChainBundle, over: Partial<VerifyChainArgs> = {}): VerifyChainArgs {
  return { ...b.args, revocations: emptyRevocationList(), ...over };
}

type Scenario =
  | 'valid'
  | 'expired'
  | 'revoked_person'
  | 'revoked_binding'
  | 'revoked_mandate'
  | 'wrong_key'
  | 'wrong_audience'
  | 'wrong_nonce'
  | 'broken_link'
  | 'replayed_nonce'
  | 'other_action'
  | 'wrong_registry';

const SCENARIOS: readonly Scenario[] = [
  'valid',
  'expired',
  'revoked_person',
  'revoked_binding',
  'revoked_mandate',
  'wrong_key',
  'wrong_audience',
  'wrong_nonce',
  'broken_link',
  'replayed_nonce',
  'other_action',
  'wrong_registry',
];

describe('verifyChain preservation (differential against the legacy oracle)', () => {
  // Feature: gatekeeper, Property 21: Preservation
  // **Validates: Requirements 18.1, 22.16**
  it('Feature: gatekeeper, Property 21: verifyChain equals the oracle on generated non-payment chains', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbChain(realChainIssuers).chain((c) =>
          fc.tuple(
            fc.constant(c),
            fc.constantFrom(...SCENARIOS),
            arbActionRequest(c.spec.limits),
            fc.integer({ min: 0, max: 365 * DAY }),
            fc.integer({ min: 1, max: 4 }),
          ),
        ),
        async ([c, scenario, action, offset, link]) => {
          const b = await c.build();
          switch (scenario) {
            case 'valid':
              return expectSame(asArgs(b), b.now, false, {
                mandateId: b.ids.mandate,
                ownerDid: must(jwkToDid(b.keys.owner.publicJwk)),
                agentDid: must(jwkToDid(b.keys.agent.publicJwk)),
              });
            case 'expired': {
              const earliest = Math.min(
                b.now + c.spec.bindingTtlSeconds * 1000,
                b.limits.notAfter - (b.limits.notAfter % 1000),
                b.now + c.spec.personTtlSeconds * 1000,
              );
              return expectSame(asArgs(b), earliest + offset);
            }
            case 'revoked_person':
              return expectSame(asArgs(b, { revocations: revokeIds(b.ids.person) }), b.now);
            case 'revoked_binding':
              return expectSame(asArgs(b, { revocations: revokeIds(b.ids.binding) }), b.now);
            case 'revoked_mandate':
              return expectSame(asArgs(b, { revocations: revokeIds(b.ids.mandate) }), b.now);
            case 'wrong_key': {
              const mandate = b.args.agentPresentation.slice(0, b.args.agentPresentation.lastIndexOf('~') + 1);
              const impostor = must(
                await realChainIssuers.createPresentation(
                  {
                    holderKey: b.keys.owner.privateJwk,
                    credential: mandate,
                    claims: [],
                    nonce: b.args.expectedNonce,
                    audience: b.args.expectedAudience,
                  },
                  { clock: () => b.now },
                ),
              );
              return expectSame(asArgs(b, { agentPresentation: impostor.presentation }), b.now);
            }
            case 'wrong_audience':
              return expectSame(asArgs(b, { expectedAudience: `${b.args.expectedAudience}-other` }), b.now);
            case 'wrong_nonce':
              return expectSame(asArgs(b, { expectedNonce: `${b.args.expectedNonce}x` }), b.now);
            case 'broken_link':
              return expectSame(asArgs(await b.breakLink(link as 1 | 2 | 4)), b.now);
            case 'replayed_nonce':
              return expectSame(asArgs(b), b.now, true);
            case 'other_action':
              return expectSame(asArgs(b, { action }), b.now);
            case 'wrong_registry': {
              const other = keyPool().find((k) => k.publicJwk.x !== b.args.registryKey.x);
              return expectSame(asArgs(b, { registryKey: (other ?? keyPool()[0]!).publicJwk }), b.now);
            }
          }
        },
      ),
      { numRuns: RUNS },
    );
  }, 120_000);

  // Feature: gatekeeper, Property 21: Preservation
  // **Validates: Requirements 18.1, 22.16**
  it('Feature: gatekeeper, Property 21: verifyChain equals the oracle on generated payment chains', async () => {
    const arbPayment = fc.record({
      perPayment: fc.integer({ min: 1, max: 1_000_000 }),
      perDayExtra: fc.integer({ min: 0, max: 4_000_000 }),
      amountDelta: fc.integer({ min: -50, max: 50 }),
      network: fc.constantFrom(PAYMENT_NETWORK, 'eip155:8453', 'eip155:1'),
      asset: fc.constantFrom(PAYMENT_ASSET, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'),
      otherPayer: fc.boolean(),
      startOffsetHours: fc.integer({ min: -2, max: 30 }),
      revokeMandate: fc.boolean(),
      wrongNonce: fc.boolean(),
      wrongAudience: fc.boolean(),
      later: fc.integer({ min: 0, max: 40 }),
    });
    await fc.assert(
      fc.asyncProperty(arbPayment, async (p) => {
        const keys = keyPool();
        const [registry, owner, agent] = [keys[0]!, keys[1]!, keys[2]!];
        const NOW = 1_800_000_000_000;
        const SHOP = 'https://shop.example';
        const NONCE = 'preservation-nonce';
        const PAYER = '0x2222222222222222222222222222222222222222';
        const ownerDid = must(jwkToDid(owner.publicJwk));
        const agentDid = must(jwkToDid(agent.publicJwk));
        const registryDid = must(jwkToDid(registry.publicJwk));
        const ic = { clock: () => NOW };
        const limits: PaymentMandateLimits = {
          action: 'x402.pay',
          counterparty: SHOP,
          maxAmountPerPayment: p.perPayment,
          maxAmountPerDay: p.perPayment + p.perDayExtra,
          payerAddress: PAYER,
          notBefore: NOW,
          notAfter: NOW + 24 * HOUR,
        };
        const person = must(
          await issuePersonCredential(
            { registryKey: registry.privateJwk, ownerDid, claims: { name: 'Ada' }, expiresAt: NOW + 48 * HOUR },
            ic,
          ),
        );
        const personPresentation = must(await createPersonPresentation({ credential: person.credential })).presentation;
        const binding = must(await issueBinding({ ownerKey: owner.privateJwk, agentDid, expiresAt: NOW + 48 * HOUR }, ic));
        const mandate = must(
          await issueMandate({ ownerKey: owner.privateJwk, agentDid, limits, expiresAt: NOW + 12 * HOUR }, ic),
        );
        const agentPresentation = must(
          await createPresentation(
            { holderKey: agent.privateJwk, credential: mandate.credential, claims: [], nonce: NONCE, audience: SHOP },
            ic,
          ),
        ).presentation;
        const payment: PaymentRequest = {
          action: 'x402.pay',
          counterparty: SHOP,
          start: NOW + p.startOffsetHours * HOUR,
          payment: {
            network: p.network,
            asset: p.asset,
            amount: Math.max(1, p.perPayment + p.amountDelta),
            payer: p.otherPayer ? '0x3333333333333333333333333333333333333333' : PAYER,
          },
        };
        const args: VerifyChainArgs = {
          personPresentation,
          binding: binding.credential,
          agentPresentation,
          registryKey: registry.publicJwk,
          registryIssuer: registryDid,
          action: payment as AnyActionRequest,
          revocations: p.revokeMandate ? revokeIds(mandate.id) : emptyRevocationList(),
          expectedAudience: p.wrongAudience ? `${SHOP}/x` : SHOP,
          expectedNonce: p.wrongNonce ? 'other-nonce' : NONCE,
        };
        await expectSame(args, NOW + p.later * HOUR, false, { mandateId: mandate.id, ownerDid, agentDid });

        // verifyChainParts: same steps 1 to 6, never authorizes and never touches the nonce store.
        const store = new SpyNonceStore();
        const parts = await verifyChainParts(args, { clock: () => NOW + p.later * HOUR, nonceStore: store });
        expect(store.calls).toEqual([]);
        const full = await verifyChain(args, { clock: () => NOW + p.later * HOUR, nonceStore: new SpyNonceStore() });
        if (full.ok) {
          expect(parts.ok).toBe(true);
          if (parts.ok) {
            expect(parts.value).toMatchObject({ mandateId: mandate.id, ownerDid, agentDid, limits });
            expect(didToJwk(ownerDid)).toEqual({ ok: true, value: parts.value.ownerKey });
          }
        }
      }),
      { numRuns: RUNS },
    );
  }, 120_000);

  it('rejects garbage input exactly like the oracle', async () => {
    const store = new SpyNonceStore();
    const bad = { personPresentation: '' } as unknown as VerifyChainArgs;
    const a = await verifyChain(bad, { clock: () => 0, nonceStore: store });
    const b = await legacyVerifyChain(bad, { clock: () => 0, nonceStore: new SpyNonceStore() });
    expect(a).toEqual(b);
    expect(a).toEqual({ ok: false, reason: 'invalid_input' });
  });
});
