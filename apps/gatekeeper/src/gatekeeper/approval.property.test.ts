import { generateKeyPairSync } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  buildGatekeeperPurpose,
  checkDailyLimit,
  jwkToDid,
  PAYMENT_ASSET,
  PAYMENT_NETWORK,
  signChallenge,
  spentInWindow,
} from '@trick-or-trust/seal';
import type { ChainParts, Did, PaymentMandateLimits, PrivateJwk, PublicJwk } from '@trick-or-trust/seal';
import { ExpiringNonceStore } from '../challenge.js';
import { checkApproval } from './approval.js';
import type { ApprovalRequest } from './approval.js';
import { encodeApprovalChallenge, parseApprovalHeader } from './message.js';

const T0 = 1_800_000_000_000;
const NONCE_TTL_MS = 180_000;
const ORIGIN = 'https://library.example';
const PAY_TO = '0x1111111111111111111111111111111111111111';
const PAYER = '0x2222222222222222222222222222222222222222';
const LIB_NONCE = 'AAAAAAAAAAAAAAAAAAAAAA';

interface Party {
  readonly priv: PrivateJwk;
  readonly pub: PublicJwk;
  readonly did: Did;
}

function party(): Party {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const j = privateKey.export({ format: 'jwk' });
  const pub = { kty: 'EC', crv: 'P-256', x: j.x as string, y: j.y as string } as PublicJwk;
  const priv = { ...pub, d: j.d as string } as PrivateJwk;
  const did = jwkToDid(pub);
  if (!did.ok) throw new Error('did');
  return { priv, pub, did: did.value };
}

const owner = party();
const otherOwner = party();
const agent = party();
const otherAgent = party();

const LIMITS: PaymentMandateLimits = {
  action: 'x402.pay',
  counterparty: ORIGIN,
  maxAmountPerPayment: 20_000,
  maxAmountPerDay: 100_000,
  payerAddress: PAYER,
  notBefore: T0 - 1_000_000,
  notAfter: T0 + 10_000_000,
};

const REQUEST: ApprovalRequest = {
  origin: ORIGIN,
  payTo: PAY_TO,
  amount: 30_000,
  asset: PAYMENT_ASSET,
  network: PAYMENT_NETWORK,
  payer: PAYER,
};

const partsWith = (limits: PaymentMandateLimits = LIMITS, agentDid: Did = agent.did, ownerKey = owner.pub): ChainParts => ({
  ownerClaims: {},
  limits,
  mandateId: 'mandate-1',
  ownerDid: owner.did,
  agentDid,
  ownerKey,
});

const newStore = () => new ExpiringNonceStore({ clock: () => T0, ttlSeconds: 600 });

let counter = 0;
const freshNonce = () => `approval-nonce-${(counter += 1)}`;

/** The header value the agent would send, signed by `signer` for `audience`. */
async function approvalHeader(args: {
  signer?: PrivateJwk;
  audience?: string;
  facts?: Partial<ApprovalRequest>;
  libNonce?: string;
  nonce?: string;
  agentClaimedExpiry?: number;
}) {
  const f = { ...REQUEST, ...args.facts };
  const built = buildGatekeeperPurpose({
    origin: f.origin,
    payTo: f.payTo,
    amount: f.amount,
    asset: f.asset,
    network: f.network,
    reason: 'over_payment_limit',
    nonce: args.libNonce ?? LIB_NONCE,
  });
  if (!built.ok) throw new Error(`purpose ${built.error}`);
  const challenge = {
    nonce: args.nonce ?? freshNonce(),
    audience: args.audience ?? agent.did,
    purpose: built.value,
    expiresAt: args.agentClaimedExpiry ?? T0 + 60_000,
  };
  const signed = await signChallenge({ ownerKey: args.signer ?? owner.priv, challenge });
  if (!signed.ok) throw new Error('sign');
  const header = `v=1; challenge=${encodeApprovalChallenge(challenge)}; answer=${signed.value.jws}`;
  const parsed = parseApprovalHeader(header);
  if (!parsed.ok) throw new Error('header');
  return parsed.value;
}

const run = (
  approval: Awaited<ReturnType<typeof approvalHeader>>,
  over: {
    request?: Partial<ApprovalRequest>;
    parts?: ChainParts;
    libraryNonce?: string;
    now?: number;
    store?: ExpiringNonceStore;
  } = {},
) =>
  checkApproval(
    {
      approval,
      request: { ...REQUEST, ...over.request },
      libraryNonce: over.libraryNonce ?? LIB_NONCE,
      libraryNonceExpiresAt: T0 + NONCE_TTL_MS,
      parts: over.parts ?? partsWith(),
    },
    { clock: () => over.now ?? T0, approvalNonces: over.store ?? newStore() },
  );

const NUM_RUNS = 100;
const ADDRESS = fc.array(fc.constantFrom(...'0123456789abcdef'.split('')), { minLength: 40, maxLength: 40 }).map((a) => `0x${a.join('')}`);

describe('approval check, examples', () => {
  it('accepts the exact approved purchase and returns the signed limits and the full amount', async () => {
    const r = await run(await approvalHeader({}));
    expect(r).toEqual({ ok: true, value: { mandateId: 'mandate-1', amount: 30_000, limits: LIMITS } });
  });

  it('rejects a purpose that is not ttt-pay/2 with approval_purpose_invalid', async () => {
    const a = await approvalHeader({});
    const r = await run({ ...a, challenge: { ...a.challenge, purpose: 'ttt-pay/1 whatever' } });
    expect(r).toEqual({ ok: false, cause: 'approval_purpose_invalid' });
  });
});

describe('Feature: gatekeeper, Property 18: Approval binding', () => {
  // **Validates: Requirements 22.8, 22.10, 22.11, 22.12, 22.14**
  it('another amount, shop, Pay_To, asset or network is always rejected', async () => {
    const other = fc.oneof(
      fc.integer({ min: 20_001, max: 1_000_000 }).filter((n) => n !== REQUEST.amount).map((amount) => ({ amount })),
      fc.constantFrom('https://other.example', 'http://library.example').map((origin) => ({ origin })),
      ADDRESS.filter((a) => a !== PAY_TO).map((payTo) => ({ payTo })),
      ADDRESS.filter((a) => a !== PAYMENT_ASSET.toLowerCase()).map((asset) => ({ asset })),
      fc.integer({ min: 1, max: 99_999 }).map((n) => ({ network: `eip155:${n}` })),
    );
    await fc.assert(
      fc.asyncProperty(other, async (change) => {
        // The Owner signed the original purchase; the request now differs in one fact.
        const store = newStore();
        const r = await run(await approvalHeader({}), { request: change, store });
        expect(r.ok).toBe(false);
        expect(await store.consume('probe')).toBe('consumed');
        expect(store.size).toBe(1);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('a purpose signed for another amount, Pay_To, asset or network does not approve this request', async () => {
    const signedFor = fc.oneof(
      fc.integer({ min: 20_001, max: 1_000_000 }).filter((n) => n !== REQUEST.amount).map((amount) => ({ amount })),
      ADDRESS.filter((a) => a !== PAY_TO).map((payTo) => ({ payTo })),
      ADDRESS.filter((a) => a !== PAYMENT_ASSET).map((asset) => ({ asset })),
      fc.integer({ min: 1, max: 99_999 }).map((n) => ({ network: `eip155:${n}` })),
    );
    await fc.assert(
      fc.asyncProperty(signedFor, async (facts) => {
        const r = await run(await approvalHeader({ facts }));
        expect(r).toEqual({ ok: false, cause: 'approval_facts_mismatch' });
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('another agent, owner key or Library_Nonce is always rejected', async () => {
    const nonce = fc.array(fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'.split('')), { minLength: 22, maxLength: 22 })
      .map((a) => a.join(''))
      .filter((n) => n !== LIB_NONCE);
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('agent', 'owner', 'nonce'), nonce, async (what, n) => {
        const store = newStore();
        const header = await approvalHeader({});
        const r =
          what === 'agent'
            ? await run(header, { parts: partsWith(LIMITS, otherAgent.did), store })
            : what === 'owner'
              ? await run(header, { parts: partsWith(LIMITS, agent.did, otherOwner.pub), store })
              : await run(header, { libraryNonce: n, store });
        expect(r.ok).toBe(false);
        expect(store.size).toBe(0);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('an audience that is not the agent DID of the verified binding is always rejected', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 60 }), async (aud) => {
        fc.pre(aud !== agent.did);
        const r = await run(await approvalHeader({ audience: aud }));
        expect(r).toEqual({ ok: false, cause: 'approval_audience_mismatch' });
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('is never accepted twice', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 20_001, max: 90_000 }), fc.integer({ min: 2, max: 4 }), async (amount, times) => {
        const store = newStore();
        const header = await approvalHeader({ facts: { amount } });
        const results = [];
        for (let i = 0; i < times; i += 1) results.push(await run(header, { request: { amount }, store }));
        expect(results.filter((r) => r.ok)).toHaveLength(1);
        expect(results[0]?.ok).toBe(true);
        for (const r of results.slice(1)) expect(r).toEqual({ ok: false, cause: 'approval_replayed' });
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('without a valid approval a payment outside the mandate is always rejected', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[A-Za-z0-9_-]{1,40}$/), fc.stringMatching(/^[A-Za-z0-9_-]{1,40}$/), async (p2, p3) => {
        const good = await approvalHeader({});
        const r = await run({ ...good, answer: `${good.answer.split('.')[0] as string}.${p2}.${p3}` });
        expect(r.ok).toBe(false);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('freshness comes only from the Library_Nonce, whatever expiry the agent claims', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: -2 * NONCE_TTL_MS, max: 2 * NONCE_TTL_MS }),
        fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
        async (offset, claimed) => {
          const header = await approvalHeader({ agentClaimedExpiry: claimed });
          // The agent's claimed expiry also travels as an extra member of the parsed challenge.
          const withClaim = { ...header, challenge: { ...header.challenge, expiresAt: claimed } };
          const r = await run(withClaim, { now: T0 + offset });
          if (offset < NONCE_TTL_MS) expect(r.ok).toBe(true);
          else expect(r).toEqual({ ok: false, cause: 'approval_expired' });
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});

describe('Feature: gatekeeper, Property 19: Approval limits', () => {
  // **Validates: Requirements 22.9, 22.12, 22.13**
  it('never overrides a payer, network, asset, counterparty or date fault, and consumes nothing', async () => {
    const fault = fc.constantFrom('payer', 'network', 'asset', 'counterparty', 'before', 'after');
    await fc.assert(
      fc.asyncProperty(fault, fc.integer({ min: 20_001, max: 90_000 }), ADDRESS, async (kind, amount, addr) => {
        const store = newStore();
        const facts = { amount };
        let limits = LIMITS;
        let request: Partial<ApprovalRequest> = { amount };
        let signedFacts: Partial<ApprovalRequest> = facts;
        if (kind === 'payer') {
          fc.pre(addr.toLowerCase() !== PAYER);
          request = { amount, payer: addr };
        } else if (kind === 'network') {
          request = { amount, network: 'eip155:1' };
          signedFacts = { amount, network: 'eip155:1' };
        } else if (kind === 'asset') {
          fc.pre(addr.toLowerCase() !== PAYMENT_ASSET.toLowerCase());
          request = { amount, asset: addr };
          signedFacts = { amount, asset: addr };
        } else if (kind === 'counterparty') {
          request = { amount, origin: 'https://other.example' };
          signedFacts = { amount, origin: 'https://other.example' };
        } else if (kind === 'before') limits = { ...LIMITS, notBefore: T0 + 1 };
        else limits = { ...LIMITS, notAfter: T0 };
        // The Owner signed exactly what the request asks, so only the fault can reject it.
        const header = await approvalHeader({ facts: signedFacts });
        const r = await run(header, { request, parts: partsWith(limits), store });
        expect(r.ok).toBe(false);
        expect(store.size).toBe(0);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('never overrides a signature or expiry fault', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('signature', 'expiry'), async (kind) => {
        const header = await approvalHeader(kind === 'signature' ? { signer: otherOwner.priv } : {});
        const r = await run(header, { now: kind === 'expiry' ? T0 + NONCE_TTL_MS : T0 });
        expect(r).toEqual({
          ok: false,
          cause: kind === 'signature' ? 'approval_signature_invalid' : 'approval_expired',
        });
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('never changes a mandate limit and always counts toward the daily total', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 20_001, max: 90_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        async (amount, spentBefore) => {
          const before = structuredClone(LIMITS);
          const r = await run(await approvalHeader({ facts: { amount } }), { request: { amount } });
          expect(r.ok).toBe(true);
          if (!r.ok) return;
          expect(r.value.limits).toEqual(before);
          expect(LIMITS).toEqual(before);
          expect(r.value.amount).toBe(amount);
          // Recorded as the ledger does, the amount raises what later payments see.
          const entries = [
            { at: T0 - 5, amount: spentBefore, mandateId: r.value.mandateId },
            { at: T0, amount: r.value.amount, mandateId: r.value.mandateId },
          ];
          const spent = spentInWindow(entries, T0, r.value.mandateId);
          expect(spent).toEqual({ ok: true, value: spentBefore + amount });
          const later = checkDailyLimit({ spent: spentBefore + amount, amount: 1, maxAmountPerDay: LIMITS.maxAmountPerDay });
          expect(later.ok).toBe(spentBefore + amount + 1 <= LIMITS.maxAmountPerDay);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
