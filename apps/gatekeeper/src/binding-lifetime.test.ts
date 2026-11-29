// Feature: one-qr-connect, Property 20 (integration half), Gatekeeper case (Requirements 10.6, 10.8).
// One 90-day Binding_Credential passes the Gatekeeper's real verification entry point (`createVerifier`, which runs the
// Seal `verifyChain`) at issue time and one minute before it expires. The Pay and Guard cases live in
// `packages/pay/src/binding-lifetime.integration.test.ts`; a package must not import an app, so this case sits here.
// Only `issueBinding` caps the lifetime; the Gatekeeper reads `exp` and nothing more.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  createPersonPresentation,
  createPresentation,
  issueBinding,
  issueMandate,
  issuePersonCredential,
  jwkToDid,
  MAX_BINDING_MS,
  PAYMENT_ASSET,
  PAYMENT_NETWORK,
} from '@trick-or-trust/seal';
import type { Did, PaymentMandateLimits, PrivateJwk, PublicJwk } from '@trick-or-trust/seal';
import { ExpiringNonceStore, NonceBook } from './challenge.js';
import { AcceptedPayloads } from './gatekeeper/accepted.js';
import { DailyLedger } from './gatekeeper/ledger.js';
import { createVerifier } from './gatekeeper/verify.js';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const EXPIRES_AT = NOW + MAX_BINDING_MS;
const ORIGIN = 'https://library.example';
const PAY_TO = '0x1111111111111111111111111111111111111111';
const PAYER = '0x2222222222222222222222222222222222222222';
const PATH = '/library/lab-notes/page';
const PRICE = 10_000;

interface Party {
  readonly priv: PrivateJwk;
  readonly did: Did;
}

function party(): Party {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const j = privateKey.export({ format: 'jwk' });
  const pub = { kty: 'EC', crv: 'P-256', x: j.x as string, y: j.y as string } as PublicJwk;
  const did = jwkToDid(pub);
  if (!did.ok) throw new Error('did');
  return { priv: { ...pub, d: j.d as string } as PrivateJwk, did: did.value };
}

function must<T>(r: { ok: true; value: T } | { ok: false; reason: string }): T {
  if (!r.ok) throw new Error(r.reason);
  return r.value;
}

const registry = party();
const owner = party();
const agent = party();
const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

/** One paid retry at instant `at`, carrying the same 90-day binding issued at NOW. */
async function verifyAt(at: number) {
  const binding = must(await issueBinding({ ownerKey: owner.priv, agentDid: agent.did, expiresAt: EXPIRES_AT }, { clock: () => NOW }));
  expect(binding.id.length).toBeGreaterThan(0);
  // Person and mandate are issued at `at`: only the binding is old.
  const ic = { clock: () => at };
  const person = must(await issuePersonCredential({ registryKey: registry.priv, ownerDid: owner.did, claims: { name: 'Ada' }, expiresAt: at + 24 * HOUR }, ic));
  const limits: PaymentMandateLimits = {
    action: 'x402.pay',
    counterparty: ORIGIN,
    maxAmountPerPayment: 20_000,
    maxAmountPerDay: 100_000,
    payerAddress: PAYER,
    notBefore: at,
    notAfter: at + 12 * HOUR,
  };
  const mandate = must(await issueMandate({ ownerKey: owner.priv, agentDid: agent.did, limits, expiresAt: at + 12 * HOUR }, ic));
  const personPresentation = must(await createPersonPresentation({ credential: person.credential })).presentation;

  const clock = () => at;
  const nonces = new NonceBook({ clock });
  const { nonce } = nonces.issue();
  const kb = must(
    await createPresentation({ holderKey: agent.priv, credential: mandate.credential, claims: [], nonce, audience: ORIGIN }, { clock }),
  ).presentation;
  const dir = await mkdtemp(join(tmpdir(), 'ttt-binding-lifetime-'));
  dirs.push(dir);
  const verifier = createVerifier({
    clock,
    config: { origin: ORIGIN, payTo: PAY_TO, network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, scheme: 'exact', registryDid: registry.did },
    nonces,
    revocations: { get: (did) => Promise.resolve({ ok: true, value: { list: { ids: [] }, version: 1, iat: 0, owner: did as Did } }) },
    ledger: new DailyLedger({ dir, clock }),
    approvalNonces: new ExpiringNonceStore({ clock, ttlSeconds: 600 }),
    accepted: new AcceptedPayloads({ clock }),
    priceOf: (path) => (path === PATH ? PRICE : undefined),
  });
  const requirements = { scheme: 'exact', network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, payTo: PAY_TO, amount: String(PRICE) };
  return verifier.verify({
    path: PATH,
    chainHeader: `v=1; nonce=${nonce}; person=${personPresentation}; binding=${binding.credential}; agent=${kb}`,
    approvalHeader: undefined,
    requirements,
    paymentPayload: {
      accepted: requirements,
      payload: {
        signature: `0x${randomBytes(65).toString('hex')}`,
        authorization: { from: PAYER, to: PAY_TO, value: String(PRICE), validAfter: '0', validBefore: '9999999999', nonce: `0x${randomBytes(32).toString('hex')}` },
      },
    },
  });
}

describe('Feature: one-qr-connect, Property 20 (integration): the Gatekeeper accepts a 90-day binding', () => {
  it('accepts it at issue time', async () => {
    expect(await verifyAt(NOW)).toMatchObject({ ok: true, amount: PRICE });
  });

  it('accepts it one minute before it expires', async () => {
    expect(await verifyAt(EXPIRES_AT - 60_000)).toMatchObject({ ok: true, amount: PRICE });
  });
});
