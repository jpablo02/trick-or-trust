import { revoke, emptyRevocationList, serializeRevocationList, type Did, type MandateLimits } from '@trick-or-trust/seal';
import { beforeAll, describe, expect, it } from 'vitest';
import { decidePayment } from './decide.js';
import { checkMandate, loadRevocationList, loadVerifiedMandates, verifyStoredMandates, type MandateBinding } from './mandates.js';
import { MANDATES_FILE, serializeMandateStore } from './mandate-store.js';
import { DAY_MS, goodRequirement, NOW, ORIGIN, paymentLimits, PAYER } from './testing/arbitraries.js';
import { bindingFor, makeKey, mandateFor, type TestKey } from './testing/credentials.js';
import { createMemoryPayFs } from './testing/memory-fs.js';

let owner: TestKey;
let stranger: TestKey;
let agent: TestKey;
let otherAgent: TestKey;
let binding: MandateBinding;

beforeAll(async () => {
  [owner, stranger, agent, otherAgent] = await Promise.all([makeKey(), makeKey(), makeKey(), makeKey()]);
  binding = { agentDid: agent.did, ownerKey: owner.publicJwk };
});

const none = emptyRevocationList();
const check = (credential: string, over: { now?: number; revocations?: typeof none; payer?: string; bound?: MandateBinding } = {}) =>
  checkMandate({
    credential,
    revocations: over.revocations ?? none,
    now: over.now ?? NOW,
    binding: over.bound ?? binding,
    payerAddress: over.payer ?? PAYER,
  });

async function issue(over: Partial<MandateLimits> = {}, by: TestKey = owner, to: Did = agent.did) {
  return mandateFor(by, to, paymentLimits(over as never), NOW);
}

describe('checkMandate', () => {
  it('verifies a payment mandate and returns the id, the dates and the limits', async () => {
    const { credential, id } = await issue();
    const result = await check(credential);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.mandate.id).toBe(id);
      expect(result.mandate.limits).toEqual(paymentLimits());
      expect(result.mandate.iat).toBe(Math.floor(NOW / 1000));
      expect(result.mandate.exp).toBe(Math.floor((NOW + DAY_MS) / 1000));
    }
  });

  it('accepts the payer address in another letter case', async () => {
    const { credential } = await issue();
    expect((await check(credential, { payer: PAYER.toUpperCase().replace('0X', '0x') })).ok).toBe(true);
  });

  it('fails with the name of the check: revoked', async () => {
    const { credential, id } = await issue();
    const revoked = revoke(none, id);
    expect(revoked.ok).toBe(true);
    if (revoked.ok) expect(await check(credential, { revocations: revoked.value })).toEqual({ ok: false, check: 'revoked' });
  });

  it('fails with the name of the check: expiry (credential expiry and notAfter)', async () => {
    const { credential } = await issue();
    expect(await check(credential, { now: NOW + DAY_MS })).toEqual({ ok: false, check: 'expiry' });
    expect((await check(credential, { now: NOW + DAY_MS - 1 })).ok).toBe(true);
    const short = await mandateFor(owner, agent.did, paymentLimits({ notAfter: NOW + 1000 }), NOW, NOW + 1000);
    expect(await check(short.credential, { now: NOW + 1000 })).toEqual({ ok: false, check: 'expiry' });
  });

  it('fails with the name of the check: signature and format', async () => {
    const { credential } = await issue();
    const parts = credential.split('.');
    const flipped = `${parts[0]}.${parts[1]}.${(parts[2] ?? '').replace(/^./, (c) => (c === 'A' ? 'B' : 'A'))}`;
    expect(await check(flipped)).toEqual({ ok: false, check: 'signature' });
    expect(await check('garbage')).toEqual({ ok: false, check: 'format' });
    expect(await check('')).toEqual({ ok: false, check: 'format' });
  });

  it('fails with the name of the check: action (a mandate that is not a payment mandate)', async () => {
    const issued = await mandateFor(
      owner,
      agent.did,
      { action: 'book.meeting', counterparty: 'clinic', maxDurationMinutes: 30, notBefore: NOW - DAY_MS, notAfter: NOW + DAY_MS },
      NOW,
    );
    expect(await check(issued.credential)).toEqual({ ok: false, check: 'action' });
  });

  it('fails with the name of the check: issuer (a mandate from someone who is not the binding owner)', async () => {
    const { credential } = await issue({}, stranger);
    expect(await check(credential)).toEqual({ ok: false, check: 'issuer' });
  });

  it('fails with the name of the check: subject (a mandate for another agent)', async () => {
    const { credential } = await issue({}, owner, otherAgent.did);
    expect(await check(credential)).toEqual({ ok: false, check: 'subject' });
  });

  it('fails with the name of the check: payer (the mandate is for another address)', async () => {
    const { credential } = await issue({ payerAddress: '0x3333333333333333333333333333333333333333' });
    expect(await check(credential)).toEqual({ ok: false, check: 'payer' });
  });

  it('a failure names a check and never holds credential text', async () => {
    const { credential } = await issue();
    const result = await check(credential, { now: NOW + 10 * DAY_MS });
    expect(JSON.stringify(result)).not.toContain(credential.slice(0, 20));
  });
});

describe('verifyStoredMandates', () => {
  it('keeps a valid mandate for another payer address, and the decision denies it with payer_mismatch', async () => {
    const other = '0x4444444444444444444444444444444444444444';
    const { credential, id } = await issue({ payerAddress: other });
    const result = await verifyStoredMandates({ credentials: [credential], revocations: none, now: NOW, binding, payerAddress: PAYER });
    expect(result.dropped).toEqual([]);
    expect(result.verified.map((m) => m.id)).toEqual([id]);
    const decision = decidePayment({
      requirement: goodRequirement(),
      origin: ORIGIN,
      now: NOW,
      payerAddress: PAYER,
      candidates: result.verified,
      ledgerEntries: [],
    });
    expect(decision).toEqual({ kind: 'deny', code: 'payer_mismatch' });
  });
  it('still drops a mandate for another payer address when it is also revoked, expired or foreign', async () => {
    const other = '0x4444444444444444444444444444444444444444';
    const revokedOne = await issue({ payerAddress: other });
    const foreign = await issue({ payerAddress: other }, stranger);
    const list = revoke(none, revokedOne.id);
    if (!list.ok) throw new Error('revoke failed');
    const result = await verifyStoredMandates({ credentials: [revokedOne.credential, foreign.credential], revocations: list.value, now: NOW, binding, payerAddress: PAYER });
    expect(result.verified).toEqual([]);
    expect(result.dropped).toEqual(['revoked', 'issuer']);
    const expired = await verifyStoredMandates({ credentials: [foreign.credential], revocations: none, now: NOW + 2 * DAY_MS, binding, payerAddress: PAYER });
    expect(expired.verified).toEqual([]);
  });
  it('keeps the good ones and drops each failing one with its check, in store order', async () => {
    const good = await issue();
    const revokedOne = await issue({ counterparty: 'https://revoked.example' });
    const foreign = await issue({ counterparty: 'https://foreign.example' }, stranger);
    const wrongPayer = await issue({ counterparty: 'https://payer.example', payerAddress: '0x4444444444444444444444444444444444444444' });
    const list = revoke(none, revokedOne.id);
    if (!list.ok) throw new Error('revoke failed');
    const result = await verifyStoredMandates({
      credentials: [revokedOne.credential, good.credential, 'garbage', foreign.credential, wrongPayer.credential],
      revocations: list.value,
      now: NOW,
      binding,
      payerAddress: PAYER,
    });
    // The mandate for another payer address is kept: the decision denies it (Requirement 9.6).
    expect(result.verified.map((m) => m.id)).toEqual([good.id, wrongPayer.id]);
    expect(result.dropped).toEqual(['revoked', 'format', 'issuer']);
  });

  it('verifies again at every call against the clock it is given (no cache)', async () => {
    const { credential } = await issue();
    const input = { credentials: [credential], revocations: none, binding, payerAddress: PAYER };
    expect((await verifyStoredMandates({ ...input, now: NOW })).verified).toHaveLength(1);
    expect((await verifyStoredMandates({ ...input, now: NOW + 2 * DAY_MS })).verified).toHaveLength(0);
    expect((await verifyStoredMandates({ ...input, now: NOW })).verified).toHaveLength(1);
  });
});

describe('loadRevocationList', () => {
  it('has no revocations without a path, reads a valid list, and fails closed on anything else', async () => {
    const fs = createMemoryPayFs();
    expect(await loadRevocationList(fs, undefined)).toEqual({ ok: true, value: none });
    expect(await loadRevocationList(fs, '')).toEqual({ ok: true, value: none });
    const list = revoke(none, 'abc');
    if (!list.ok) throw new Error('revoke failed');
    fs.seed('/rev.json', serializeRevocationList(list.value));
    expect(await loadRevocationList(fs, '/rev.json')).toEqual({ ok: true, value: list.value });
    fs.seed('/bad.json', 'not a list');
    expect(await loadRevocationList(fs, '/bad.json')).toEqual({ ok: false, code: 'revocation_unreadable' });
    expect(await loadRevocationList(fs, '/missing.json')).toEqual({ ok: false, code: 'revocation_unreadable' });
  });
});

describe('loadVerifiedMandates', () => {
  const STORE = '/store';

  it('reads the store and the revocation list and verifies at the given time', async () => {
    const { credential, id } = await issue();
    const fs = createMemoryPayFs();
    fs.seed(`${STORE}/${MANDATES_FILE}`, serializeMandateStore([credential]));
    const result = await loadVerifiedMandates({ fs, agentStore: STORE, revocationsPath: undefined, now: NOW, binding, payerAddress: PAYER });
    expect(result.ok && result.verified.map((m) => m.id)).toEqual([id]);
    expect(ORIGIN).toBe(result.ok ? result.verified[0]?.limits.counterparty : '');
  });

  it('a revoked mandate is dropped, so the decision sees no mandate (not an error)', async () => {
    const { credential, id } = await issue();
    const fs = createMemoryPayFs();
    fs.seed(`${STORE}/${MANDATES_FILE}`, serializeMandateStore([credential]));
    const list = revoke(none, id);
    if (!list.ok) throw new Error('revoke failed');
    fs.seed('/rev.json', serializeRevocationList(list.value));
    const result = await loadVerifiedMandates({ fs, agentStore: STORE, revocationsPath: '/rev.json', now: NOW, binding, payerAddress: PAYER });
    expect(result).toEqual({ ok: true, verified: [], dropped: ['revoked'] });
  });

  it('an absent store is an empty set; an unreadable store or list is a failure', async () => {
    const fs = createMemoryPayFs();
    const base = { fs, agentStore: STORE, revocationsPath: undefined, now: NOW, binding, payerAddress: PAYER };
    expect(await loadVerifiedMandates(base)).toEqual({ ok: true, verified: [], dropped: [] });
    fs.seed(`${STORE}/${MANDATES_FILE}`, '{"v":9}');
    expect(await loadVerifiedMandates(base)).toEqual({ ok: false, code: 'mandate_store_unreadable' });
    expect(await loadVerifiedMandates({ ...base, revocationsPath: '/nope.json' })).toEqual({ ok: false, code: 'revocation_unreadable' });
  });
});
