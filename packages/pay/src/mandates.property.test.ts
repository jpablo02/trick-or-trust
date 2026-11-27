import fc from 'fast-check';
import { emptyRevocationList, parseRevocationList, revoke } from '@trick-or-trust/seal';
import { beforeAll, describe, expect, it } from 'vitest';
import { decidePayment } from './decide.js';
import { loadVerifiedMandates, verifyStoredMandates, type MandateBinding } from './mandates.js';
import { addMandate, MANDATES_FILE, MAX_MANDATES, parseMandateStore, readMandateStore, serializeMandateStore } from './mandate-store.js';
import { addressArb, DAY_MS, goodRequirement, NOW, ORIGIN, paymentLimits, PAYER } from './testing/arbitraries.js';
import { makeKey, mandateFor, type TestKey } from './testing/credentials.js';
import { createMemoryPayFs } from './testing/memory-fs.js';

const STORE = '/store';
const FILE = `${STORE}/${MANDATES_FILE}`;
const REVOCATIONS = '/rev.json';
const RUNS = { numRuns: 200 };

let owner: TestKey;
let agent: TestKey;
let binding: MandateBinding;
let good: { credential: string; id: string };

beforeAll(async () => {
  [owner, agent] = await Promise.all([makeKey(), makeKey()]);
  binding = { agentDid: agent.did, ownerKey: owner.publicJwk };
  good = await mandateFor(owner, agent.did, paymentLimits(), NOW);
});

const credentialText = fc.stringMatching(/^[A-Za-z0-9._~-]{1,60}$/);

const damagedStore = fc.oneof(
  fc.string(),
  fc.string({ unit: 'binary' }),
  fc.anything().map((v) => JSON.stringify(v) ?? 'undefined'),
  fc.constantFrom('', 'null', '[]', '{}', '{"v":1}', '{"v":2,"mandates":[]}', '{"v":1,"mandates":{}}', '{"v":1,"mandates":[],"x":1}', '{"v":1,"mandates":[{"credential":5}]}'),
  fc.array(credentialText, { minLength: MAX_MANDATES + 1, maxLength: MAX_MANDATES + 4 }).map((list) => JSON.stringify({ v: 1, mandates: list.map((credential) => ({ credential })) })),
  fc.array(credentialText, { minLength: 1, maxLength: 3 }).map((list) => JSON.stringify({ v: 1, mandates: list })),
  fc.constant(`{"v":1,"mandates":[],"pad":"${'x'.repeat(70_000)}"}`),
  fc.constant(serializeMandateStore(['abc.def']).slice(0, 12)),
);

describe('Feature: agent-payments, Property 16 (stores): damaged state never resets', () => {
  it('a damaged Mandate_Store denies (never an empty set that would ask) and the file stays as it was', async () => {
    await fc.assert(
      fc.asyncProperty(damagedStore, async (text) => {
        fc.pre(!parseMandateStore(text).ok);
        const fs = createMemoryPayFs();
        fs.seed(FILE, text);
        const result = await loadVerifiedMandates({ fs, agentStore: STORE, revocationsPath: undefined, now: NOW, binding, payerAddress: PAYER });
        expect(result).toEqual({ ok: false, code: 'mandate_store_unreadable' });
        expect(await readMandateStore(fs, STORE)).toEqual({ ok: false, code: 'mandate_store_unreadable' });
        const added = await addMandate(fs, STORE, good.credential);
        expect(added.ok).toBe(false);
        expect(fs.text(FILE)).toBe(text);
        expect(fs.log.some((entry) => entry.startsWith('write '))).toBe(false);
      }),
      { numRuns: 300 },
    );
  });

  it('a Mandate_Store that cannot be read denies, whatever the file holds', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(credentialText, { maxLength: 4 }), async (list) => {
        const fs = createMemoryPayFs();
        const text = serializeMandateStore(list);
        fs.seed(FILE, text);
        fs.failWhen((op, path) => (op === 'read' || op === 'exists') && path === FILE);
        const result = await loadVerifiedMandates({ fs, agentStore: STORE, revocationsPath: undefined, now: NOW, binding, payerAddress: PAYER });
        expect(result).toEqual({ ok: false, code: 'mandate_store_unreadable' });
        expect(fs.text(FILE)).toBe(text);
      }),
      { numRuns: 40 },
    );
  });

  it('a damaged or missing revocation list denies and leaves the store alone', async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.string(), fc.anything().map((v) => JSON.stringify(v) ?? 'x'), fc.constant('')), fc.boolean(), async (text, present) => {
        fc.pre(!parseRevocationList(text).ok);
        const fs = createMemoryPayFs();
        const store = serializeMandateStore([good.credential]);
        fs.seed(FILE, store);
        if (present) fs.seed(REVOCATIONS, text);
        const result = await loadVerifiedMandates({ fs, agentStore: STORE, revocationsPath: REVOCATIONS, now: NOW, binding, payerAddress: PAYER });
        expect(result).toEqual({ ok: false, code: 'revocation_unreadable' });
        expect(fs.text(FILE)).toBe(store);
        if (present) expect(fs.text(REVOCATIONS)).toBe(text);
      }),
      RUNS,
    );
  });

  it('round trips any valid list of credentials, in order', () => {
    fc.assert(
      fc.property(fc.array(credentialText, { maxLength: MAX_MANDATES }), (list) => {
        expect(parseMandateStore(serializeMandateStore(list))).toEqual({ ok: true, credentials: list });
      }),
      RUNS,
    );
  });
});

describe('Feature: agent-payments, Property 6 (stored mandates): expired, revoked or foreign mandates are dropped', () => {
  it('a stored mandate is verified iff it is not expired and not revoked; another payer is kept and decided as payer_mismatch', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 3 * DAY_MS }),
        fc.boolean(),
        fc.oneof(fc.constant(PAYER), addressArb),
        async (offset, revokedFlag, payer) => {
          const now = NOW + offset;
          let revocations = emptyRevocationList();
          if (revokedFlag) {
            const list = revoke(revocations, good.id);
            if (!list.ok) throw new Error('revoke failed');
            revocations = list.value;
          }
          const result = await verifyStoredMandates({ credentials: [good.credential], revocations, now, binding, payerAddress: payer });
          // Valid from its issue instant until now >= exp (NOW + 1 day).
          const expired = now >= NOW + DAY_MS;
          const samePayer = payer.toLowerCase() === PAYER.toLowerCase();
          const expected = !expired && !revokedFlag;
          expect(result.verified.length === 1).toBe(expected);
          if (expected) {
            expect(result.verified[0]?.id).toBe(good.id);
            const decision = decidePayment({
              requirement: goodRequirement(),
              origin: ORIGIN,
              now,
              payerAddress: payer,
              candidates: result.verified,
              ledgerEntries: [],
            });
            // Requirement 9.6: a kept mandate for another payer never allows and never asks.
            if (!samePayer) expect(decision).toEqual({ kind: 'deny', code: 'payer_mismatch' });
            else expect(decision.kind).toBe('allow');
          } else expect(result.dropped).toHaveLength(1);
        },
      ),
      { numRuns: 120 },
    );
  });

  it('a time before the credential was issued does not verify either (the Seal rejects a future iat)', async () => {
    const result = await verifyStoredMandates({ credentials: [good.credential], revocations: emptyRevocationList(), now: NOW - 1000, binding, payerAddress: PAYER });
    expect(result.verified).toEqual([]);
    expect(result.dropped).toHaveLength(1);
  });

  it('garbage credentials are dropped, never verified, and never throw', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.oneof(credentialText, fc.string()), { maxLength: 5 }), async (credentials) => {
        const result = await verifyStoredMandates({
          credentials,
          revocations: emptyRevocationList(),
          now: NOW,
          binding,
          payerAddress: PAYER,
        });
        expect(result.verified).toEqual([]);
        expect(result.dropped).toHaveLength(credentials.length);
      }),
      RUNS,
    );
  });
});
