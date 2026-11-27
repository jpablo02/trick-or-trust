import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRevocationVerifier } from '@trick-or-trust/revocation';
import {
  buildGatekeeperPurpose,
  createPersonPresentation,
  createPresentation,
  issueBinding,
  issueMandate,
  issuePersonCredential,
  jwkToDid,
  PAYMENT_ASSET,
  PAYMENT_NETWORK,
  signChallenge,
} from '@trick-or-trust/seal';
import type { Did, PaymentMandateLimits, PrivateJwk, PublicJwk } from '@trick-or-trust/seal';
import { ExpiringNonceStore, NonceBook } from '../challenge.js';
import { AcceptedPayloads } from './accepted.js';
import { DailyLedger, LEDGER_FILE_NAME } from './ledger.js';
import { encodeApprovalChallenge } from './message.js';
import { createVerifier } from './verify.js';
import type { VerifyDeps, VerifyOutcome, VerifyRequest } from './verify.js';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const ORIGIN = 'https://library.example';
const PAY_TO = '0x1111111111111111111111111111111111111111';
const PAYER = '0x2222222222222222222222222222222222222222';
const PATH = '/library/lab-notes/page';
const RUNS = { numRuns: 100 };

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

function must<T>(r: { ok: true; value: T } | { ok: false; reason: string }): T {
  if (!r.ok) throw new Error(r.reason);
  return r.value;
}

const registry = party();
const owner = party();
const agent = party();
const stranger = party();

const LIMITS: PaymentMandateLimits = {
  action: 'x402.pay',
  counterparty: ORIGIN,
  maxAmountPerPayment: 20_000,
  maxAmountPerDay: 100_000,
  payerAddress: PAYER,
  notBefore: NOW,
  notAfter: NOW + 24 * HOUR,
};

interface World {
  person: string;
  binding: string;
  bindingId: string;
  mandate: string;
  mandateId: string;
}

let world: World;

beforeAll(async () => {
  const ic = { clock: () => NOW };
  const person = must(
    await issuePersonCredential(
      { registryKey: registry.priv, ownerDid: owner.did, claims: { name: 'Ada' }, expiresAt: NOW + 48 * HOUR },
      ic,
    ),
  );
  const binding = must(await issueBinding({ ownerKey: owner.priv, agentDid: agent.did, expiresAt: NOW + 48 * HOUR }, ic));
  const mandate = must(
    await issueMandate({ ownerKey: owner.priv, agentDid: agent.did, limits: LIMITS, expiresAt: NOW + 12 * HOUR }, ic),
  );
  world = {
    person: must(await createPersonPresentation({ credential: person.credential })).presentation,
    binding: binding.credential,
    bindingId: binding.id,
    mandate: mandate.credential,
    mandateId: mandate.id,
  };
});

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

type Listing = { ok: true; ids: string[] } | { ok: false } | { throws: true };

class Rig {
  now = NOW;
  listing: Listing = { ok: true, ids: [] };
  readonly nonces = new NonceBook({ clock: () => this.now });
  readonly approvalNonces = new ExpiringNonceStore({ clock: () => this.now, ttlSeconds: 600 });
  readonly accepted = new AcceptedPayloads({ clock: () => this.now });
  readonly ledger: DailyLedger;
  readonly ledgerCalls: unknown[] = [];

  constructor(readonly dir: string) {
    this.ledger = new DailyLedger({ dir, clock: () => this.now });
  }

  deps(over: Partial<VerifyDeps> = {}): VerifyDeps {
    return {
      clock: () => this.now,
      config: {
        origin: ORIGIN,
        payTo: PAY_TO,
        network: PAYMENT_NETWORK,
        asset: PAYMENT_ASSET,
        scheme: 'exact',
        registryDid: registry.did,
      },
      nonces: this.nonces,
      revocations: {
        get: (did) => {
          const l = this.listing;
          if ('throws' in l) return Promise.reject(new Error('down'));
          if (!l.ok) return Promise.resolve({ ok: false, code: 'revocation_unavailable' });
          return Promise.resolve({ ok: true, value: { list: { ids: [...l.ids].sort() }, version: 1, iat: 0, owner: did as Did } });
        },
      },
      ledger: this.ledger,
      approvalNonces: this.approvalNonces,
      accepted: this.accepted,
      priceOf: (path) => (path === PATH ? this.price : undefined),
      ...over,
    };
  }

  price = 10_000;
  verify(request: VerifyRequest, over: Partial<VerifyDeps> = {}): Promise<VerifyOutcome> {
    return createVerifier(this.deps(over)).verify(request);
  }
}

async function newRig(): Promise<Rig> {
  const dir = await mkdtemp(join(tmpdir(), 'ttt-verify-'));
  dirs.push(dir);
  return new Rig(dir);
}

interface Attempt {
  amount?: number;
  payer?: string;
  kbSigner?: PrivateJwk;
  network?: string;
  asset?: string;
  at?: number;
  approval?: ((nonce: string) => Promise<string>) | undefined;
  chain?: boolean;
}

const hex = (n: number) => randomBytes(n).toString('hex');

/** Builds what an agent would send for a fresh challenge. */
async function present(rig: Rig, a: Attempt = {}): Promise<{ request: VerifyRequest; nonce: string }> {
  if (a.at !== undefined) rig.now = a.at;
  const amount = a.amount ?? 10_000;
  rig.price = amount;
  const { nonce } = rig.nonces.issue();
  const kb = must(
    await createPresentation(
      { holderKey: a.kbSigner ?? agent.priv, credential: world.mandate, claims: [], nonce, audience: ORIGIN },
      { clock: () => rig.now },
    ),
  ).presentation;
  const requirements = {
    scheme: 'exact',
    network: a.network ?? PAYMENT_NETWORK,
    asset: a.asset ?? PAYMENT_ASSET,
    payTo: PAY_TO,
    amount: String(amount),
  };
  const request: VerifyRequest = {
    path: PATH,
    chainHeader:
      a.chain === false
        ? undefined
        : `v=1; nonce=${nonce}; person=${world.person}; binding=${world.binding}; agent=${kb}`,
    approvalHeader: a.approval === undefined ? undefined : await a.approval(nonce),
    requirements,
    paymentPayload: {
      accepted: requirements,
      payload: {
        signature: `0x${hex(65)}`,
        authorization: {
          from: a.payer ?? PAYER,
          to: PAY_TO,
          value: String(amount),
          validAfter: '0',
          validBefore: '9999999999',
          nonce: `0x${hex(32)}`,
        },
      },
    },
  };
  return { request, nonce };
}

/** A TTT-Approval header value for this purchase, signed by the Owner. */
function approvalFor(reason: 'over_payment_limit' | 'over_daily_limit', amount: number, signer = owner.priv) {
  return async (libraryNonce: string): Promise<string> => {
    const purpose = must(
      ((): { ok: true; value: string } | { ok: false; reason: string } => {
        const built = buildGatekeeperPurpose({
          origin: ORIGIN,
          payTo: PAY_TO,
          amount,
          asset: PAYMENT_ASSET,
          network: PAYMENT_NETWORK,
          reason,
          nonce: libraryNonce,
        });
        return built.ok ? built : { ok: false, reason: built.error };
      })(),
    );
    const challenge = { nonce: `appr-${hex(8)}`, audience: agent.did, purpose, expiresAt: NOW + 60_000 };
    const signed = must(await signChallenge({ ownerKey: signer, challenge }));
    return `v=1; challenge=${encodeApprovalChallenge(challenge)}; answer=${signed.jws}`;
  };
}

const ledgerExists = (rig: Rig) =>
  readFile(join(rig.dir, LEDGER_FILE_NAME), 'utf8').then(
    () => true,
    () => false,
  );

const ADDRESS = fc
  .array(fc.constantFrom(...'0123456789abcdef'.split('')), { minLength: 40, maxLength: 40 })
  .map((a) => `0x${a.join('')}`);

/** After a rejection: nothing was recorded and the nonce can be tried again. */
async function expectClean(rig: Rig, nonce: string): Promise<void> {
  expect(await ledgerExists(rig)).toBe(false);
  expect(rig.accepted.size).toBe(0);
  expect(rig.nonces.reserve(nonce)).toBe('reserved');
}

describe('verification pipeline, examples', () => {
  it('accepts a valid purchase, marks the payload, records the spend and burns the nonce', async () => {
    const rig = await newRig();
    const { request, nonce } = await present(rig);
    const out = await rig.verify(request);
    expect(out).toEqual({ ok: true, approved: false, amount: 10_000, mandateId: world.mandateId });
    expect(rig.accepted.size).toBe(1);
    const replay = await rig.verify(request);
    expect(replay.ok).toBe(false);
    expect(!replay.ok && replay.rejection.code).toBe('challenge_used');
    expect(rig.nonces.reserve(nonce)).toBe('used');
  });

  it('answers no_letter without TTT-Chain', async () => {
    const rig = await newRig();
    const { request } = await present(rig, { chain: false });
    const out = await rig.verify(request);
    expect(!out.ok && out.rejection.code).toBe('no_letter');
  });

  it('accepts an amount over the per-payment limit with the Owner approval, once', async () => {
    const rig = await newRig();
    const { request } = await present(rig, { amount: 30_000, approval: approvalFor('over_payment_limit', 30_000) });
    expect(await rig.verify(request)).toEqual({ ok: true, approved: true, amount: 30_000, mandateId: world.mandateId });
    const without = await present(rig, { amount: 30_000 });
    const out = await rig.verify(without.request);
    expect(!out.ok && out.rejection.code).toBe('amount_exceeded');
  });

  it('accepts a daily overage with the Owner approval and rejects it without', async () => {
    const rig = await newRig();
    for (let i = 0; i < 5; i++) expect((await rig.verify((await present(rig, { amount: 20_000 })).request)).ok).toBe(true);
    const plain = await present(rig, { amount: 10_000 });
    const denied = await rig.verify(plain.request);
    expect(!denied.ok && denied.rejection.code).toBe('daily_limit_exceeded');
    const wrong = await present(rig, { amount: 10_000, approval: approvalFor('over_daily_limit', 10_000, stranger.priv) });
    const bad = await rig.verify(wrong.request);
    expect(!bad.ok && bad.rejection.code).toBe('approval_invalid');
    const good = await present(rig, { amount: 10_000, approval: approvalFor('over_daily_limit', 10_000) });
    expect(await rig.verify(good.request)).toEqual({ ok: true, approved: true, amount: 10_000, mandateId: world.mandateId });
  });

  it('rejects when the real revocation verifier has only an unreadable cache', async () => {
    const rig = await newRig();
    const verifier = createRevocationVerifier(
      { baseUrl: 'https://registry.example', cachePath: '/cache/revocation-cache.json' },
      {
        fetchList: () => Promise.resolve(undefined),
        fs: { read: () => Promise.resolve('not json'), writeAtomic: () => Promise.resolve() },
        clock: () => rig.now,
      },
    );
    const { request, nonce } = await present(rig);
    const out = await rig.verify(request, { revocations: verifier });
    expect(!out.ok && out.rejection.code).toBe('revocation_unavailable');
    await expectClean(rig, nonce);
  });
});

describe('Feature: gatekeeper, Property 1: Wrong key never passes', () => {
  // **Validates: Requirements 6.3, 6.5, 6.14**
  it('a presentation signed by a key other than the mandate key is always rejected and nothing is recorded', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 20_000 }), fc.boolean(), async (amount, withApproval) => {
        const rig = await newRig();
        const { request, nonce } = await present(rig, {
          amount,
          kbSigner: stranger.priv,
          approval: withApproval ? approvalFor('over_payment_limit', amount) : undefined,
        });
        const out = await rig.verify(request);
        expect(out.ok).toBe(false);
        expect(!out.ok && out.rejection.code).toBe('wrong_key');
        await expectClean(rig, nonce);
      }),
      RUNS,
    );
  });
});

describe('Feature: gatekeeper, Property 2: Expired or revoked never passes', () => {
  // **Validates: Requirements 6.6, 6.7, 8.1, 8.2**
  it('an expired mandate is always rejected', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1_000, max: 20 * HOUR }), async (late) => {
        const rig = await newRig();
        const { request, nonce } = await present(rig, { at: NOW + 12 * HOUR + late });
        const out = await rig.verify(request);
        expect(out.ok).toBe(false);
        expect(!out.ok && out.rejection.code).toBe('expired');
        await expectClean(rig, nonce);
      }),
      RUNS,
    );
  });

  it('a revoked binding or mandate is always rejected, whatever else is on the list', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('binding', 'mandate'),
        fc.array(fc.string({ minLength: 1, maxLength: 20 }), { maxLength: 5 }),
        async (which, noise) => {
          const rig = await newRig();
          rig.listing = { ok: true, ids: [...noise, which === 'binding' ? world.bindingId : world.mandateId] };
          const { request, nonce } = await present(rig);
          const out = await rig.verify(request);
          expect(out.ok).toBe(false);
          expect(!out.ok && out.rejection.code).toBe('revoked');
          await expectClean(rig, nonce);
        },
      ),
      RUNS,
    );
  });
});

describe('Feature: gatekeeper, Property 4: Payer binding', () => {
  // **Validates: Requirements 6.9, 6.10**
  it('a payer other than the mandate payer is always rejected, even with an Owner approval', async () => {
    await fc.assert(
      fc.asyncProperty(ADDRESS, fc.boolean(), async (payer, withApproval) => {
        fc.pre(payer !== PAYER);
        const rig = await newRig();
        const amount = withApproval ? 30_000 : 10_000;
        const { request, nonce } = await present(rig, {
          payer,
          amount,
          approval: withApproval ? approvalFor('over_payment_limit', amount) : undefined,
        });
        const out = await rig.verify(request);
        expect(out.ok).toBe(false);
        expect(!out.ok && out.rejection.code).toBe('wrong_payer');
        await expectClean(rig, nonce);
      }),
      RUNS,
    );
  });
});

describe('Feature: gatekeeper, Property 5: Money limits', () => {
  // **Validates: Requirements 6.11, 6.12, 8.5, 19.1**
  it('an amount over the per-payment limit without an approval is always rejected', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 20_001, max: 1_000_000 }), async (amount) => {
        const rig = await newRig();
        const { request, nonce } = await present(rig, { amount });
        const out = await rig.verify(request);
        expect(out.ok).toBe(false);
        expect(!out.ok && out.rejection.code).toBe('amount_exceeded');
        await expectClean(rig, nonce);
      }),
      RUNS,
    );
  });

  it('another network or asset is always rejected', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.integer({ min: 1, max: 99_999 }).map((n): Attempt => ({ network: `eip155:${n}` })),
          ADDRESS.map((asset): Attempt => ({ asset })),
        ),
        async (change) => {
          fc.pre(change.network !== PAYMENT_NETWORK && change.asset !== PAYMENT_ASSET.toLowerCase());
          const rig = await newRig();
          const { request, nonce } = await present(rig, change);
          const out = await rig.verify(request);
          expect(out.ok).toBe(false);
          expect(['wrong_network', 'wrong_asset']).toContain(out.ok ? '' : out.rejection.code);
          await expectClean(rig, nonce);
        },
      ),
      RUNS,
    );
  });

  it('the daily total of accepted payments never passes the daily limit', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 1, max: 20_000 }), { minLength: 1, maxLength: 12 }), async (amounts) => {
        const rig = await newRig();
        let total = 0;
        for (const amount of amounts) {
          const out = await rig.verify((await present(rig, { amount })).request);
          const fits = total + amount <= LIMITS.maxAmountPerDay;
          expect(out.ok).toBe(fits);
          if (!out.ok) expect(out.rejection.code).toBe('daily_limit_exceeded');
          if (out.ok) total += amount;
        }
        expect(total).toBeLessThanOrEqual(LIMITS.maxAmountPerDay);
      }),
      RUNS,
    );
  });
});

describe('Feature: gatekeeper, Property 7: Fail closed', () => {
  // **Validates: Requirements 8.4, 8.6, 6.14, 7.7**
  it('no verified revocation list always rejects', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom<Listing>({ ok: false }, { throws: true }), async (listing) => {
        const rig = await newRig();
        rig.listing = listing;
        const { request, nonce } = await present(rig);
        const out = await rig.verify(request);
        expect(out.ok).toBe(false);
        expect(!out.ok && out.rejection.code).toBe('revocation_unavailable');
        await expectClean(rig, nonce);
      }),
      RUNS,
    );
  });

  it('an unreadable ledger always rejects and is never replaced', async () => {
    const bad = fc.oneof(
      fc.constantFrom('', '{', 'null', '[]', '{"v":2,"entries":[]}', '{"v":1,"entries":[{"m":"x"}]}'),
      fc.string({ minLength: 1, maxLength: 40 }).map((s) => `x${s}`),
    );
    await fc.assert(
      fc.asyncProperty(bad, async (text) => {
        const rig = await newRig();
        await writeFile(join(rig.dir, LEDGER_FILE_NAME), text, 'utf8');
        const { request, nonce } = await present(rig);
        const out = await rig.verify(request);
        expect(out.ok).toBe(false);
        expect(!out.ok && out.rejection.code).toBe('store_unavailable');
        expect(await readFile(join(rig.dir, LEDGER_FILE_NAME), 'utf8')).toBe(text);
        expect(rig.accepted.size).toBe(0);
        expect(rig.nonces.reserve(nonce)).toBe('reserved');
      }),
      RUNS,
    );
  });

  it('a throwing dependency never lets a payment through and never throws out of verify', async () => {
    const boom = () => {
      throw new Error('boom');
    };
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('ledger', 'reserve', 'commit', 'priceOf', 'accepted', 'clock', 'approvalNonces'),
        async (which) => {
          const rig = await newRig();
          const { request } = await present(rig);
          const over: Partial<VerifyDeps> = {
            ledger: which === 'ledger' ? { record: boom } : rig.ledger,
            nonces: {
              reserve: which === 'reserve' ? boom : (n, t) => rig.nonces.reserve(n, t),
              commit: which === 'commit' ? boom : (n) => rig.nonces.commit(n),
              release: (n) => rig.nonces.release(n),
              expiresAt: (n, t) => rig.nonces.expiresAt(n, t),
              reservedStore: (n) => rig.nonces.reservedStore(n),
            },
            priceOf: which === 'priceOf' ? boom : (p) => (p === PATH ? rig.price : undefined),
            accepted: which === 'accepted' ? { mark: boom } : rig.accepted,
            clock: which === 'clock' ? boom : () => rig.now,
            approvalNonces: which === 'approvalNonces' ? { consume: boom } : rig.approvalNonces,
          };
          const out = await rig.verify(request, over);
          // A throwing approval store is never reached for a purchase inside the mandate.
          if (which === 'approvalNonces') return;
          expect(out.ok).toBe(false);
          expect(!out.ok && out.rejection.code).toMatch(/^(internal|store_unavailable)$/);
        },
      ),
      RUNS,
    );
  });

  it('every rejected request leaves no accepted mark and no committed nonce', async () => {
    const rig = await newRig();
    rig.listing = { ok: false };
    const { request, nonce } = await present(rig);
    expect((await rig.verify(request)).ok).toBe(false);
    rig.listing = { ok: true, ids: [] };
    expect(rig.nonces.reserve(nonce)).toBe('reserved');
    rig.nonces.release(nonce);
    expect((await rig.verify(request)).ok).toBe(true);
  });
});
