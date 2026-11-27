import fc from 'fast-check';
import { MAX_PAYMENT_UNITS, PAYMENT_ASSET, PAYMENT_NETWORK, type SpendEntry } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { decidePayment, type Decision } from './decide.js';
import { selectMandate, type VerifiedMandate } from './select.js';
import {
  addressArb,
  DAY_MS,
  goodRequirement,
  mandateArb,
  NOW,
  ORIGIN,
  OTHER_ORIGIN,
  PAY_TO,
  PAYER,
} from './testing/arbitraries.js';

const RUNS = { numRuns: 400 };

const origins = fc.constantFrom(ORIGIN, OTHER_ORIGIN);
const payers = fc.oneof({ weight: 4, arbitrary: fc.constant(PAYER) }, addressArb);

const entryArb = (ids: string[]): fc.Arbitrary<SpendEntry> =>
  fc.record({
    at: fc.integer({ min: NOW - 3 * DAY_MS, max: NOW + DAY_MS }),
    amount: fc.integer({ min: 1, max: 400_000 }),
    mandateId: ids.length === 0 ? fc.constant(null) : fc.oneof(fc.constantFrom(...ids), fc.constant(null)),
  });

const amountArb = fc.oneof(fc.integer({ min: 1, max: 60_000 }), fc.integer({ min: 1, max: MAX_PAYMENT_UNITS }));

const scenario = fc
  .array(mandateArb(origins, payers), { maxLength: 4 })
  .chain((mandates) =>
    fc.record({
      mandates: fc.constant(mandates),
      entries: fc.array(entryArb(mandates.map((m) => m.id)), { maxLength: 6 }),
      amount: amountArb,
      origin: origins,
    }),
  );

/** Independent reference of the decision algorithm, with BigInt arithmetic. */
function oracle(
  mandates: readonly VerifiedMandate[],
  entries: readonly SpendEntry[],
  amount: number,
  origin: string,
): { kind: 'allow' | 'ask' | 'deny'; reason?: string } {
  const matching = mandates
    .filter((m) => m.limits.counterparty === origin)
    .sort((a, b) => b.iat - a.iat || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const mandate = matching[0];
  if (mandate === undefined) return { kind: 'ask', reason: 'no_mandate' };
  if (mandate.limits.payerAddress.toLowerCase() !== PAYER.toLowerCase()) return { kind: 'deny' };
  if (amount > mandate.limits.maxAmountPerPayment) return { kind: 'ask', reason: 'over_payment_limit' };
  if (NOW < mandate.limits.notBefore || NOW >= mandate.limits.notAfter) return { kind: 'ask', reason: 'no_mandate' };
  const spent = entries
    .filter((e) => e.mandateId === mandate.id && e.at > NOW - DAY_MS)
    .reduce((sum, e) => sum + BigInt(e.amount), 0n);
  if (spent + BigInt(amount) > BigInt(mandate.limits.maxAmountPerDay)) return { kind: 'ask', reason: 'over_daily_limit' };
  return { kind: 'allow' };
}

function run(mandates: readonly VerifiedMandate[], entries: readonly SpendEntry[], requirement: unknown, origin: string): Decision {
  return decidePayment({ requirement, origin, now: NOW, payerAddress: PAYER, candidates: mandates, ledgerEntries: entries });
}

describe('Feature: agent-payments, Property 13: decision', () => {
  it('allows iff a verified matching mandate exists and every check passes (matches the reference)', () => {
    fc.assert(
      fc.property(scenario, ({ mandates, entries, amount, origin }) => {
        const decision = run(mandates, entries, goodRequirement(amount), origin);
        const expected = oracle(mandates, entries, amount, origin);
        expect(decision.kind).toBe(expected.kind);
        if (decision.kind === 'ask') expect(decision.reason).toBe(expected.reason);
      }),
      RUNS,
    );
  });

  it('never allows above any limit', () => {
    fc.assert(
      fc.property(scenario, ({ mandates, entries, amount, origin }) => {
        const decision = run(mandates, entries, goodRequirement(amount), origin);
        if (decision.kind !== 'allow') return;
        const { limits, id } = decision.mandate;
        expect(decision.mandate).toBe(selectMandate(mandates, origin));
        expect(limits.counterparty).toBe(origin);
        expect(amount).toBeLessThanOrEqual(limits.maxAmountPerPayment);
        expect(NOW >= limits.notBefore && NOW < limits.notAfter).toBe(true);
        expect(limits.payerAddress.toLowerCase()).toBe(PAYER.toLowerCase());
        const spent = entries
          .filter((e) => e.mandateId === id && e.at > NOW - DAY_MS)
          .reduce((sum, e) => sum + e.amount, 0);
        expect(spent + amount).toBeLessThanOrEqual(limits.maxAmountPerDay);
        expect(decision.spentAfter).toBe(spent + amount);
      }),
      RUNS,
    );
  });

  it('denies, never asks, for any scheme, network, asset, amount or payTo outside the rules', () => {
    const bad = fc.oneof(
      fc.string().map((scheme) => ({ ...goodRequirement(), scheme })),
      fc.string().map((network) => ({ ...goodRequirement(), network })),
      fc.string().map((asset) => ({ ...goodRequirement(), asset })),
      fc.string().map((amount) => ({ ...goodRequirement(), amount })),
      fc.string().map((payTo) => ({ ...goodRequirement(), payTo })),
      fc.integer({ min: 0, max: 99_999 }).map((n) => ({ ...goodRequirement(), network: `eip155:${n}` })),
      fc.constantFrom('0', '1000000001', '-5', '1.0', '1e6', '0x10', ' 5').map((amount) => ({ ...goodRequirement(), amount })),
      fc.anything(),
    );
    fc.assert(
      fc.property(scenario, bad, ({ mandates, entries, origin }, requirement) => {
        const good =
          typeof requirement === 'object' && requirement !== null && !Array.isArray(requirement)
            ? (() => {
                const r = requirement as Record<string, unknown>;
                return (
                  r['scheme'] === 'exact' &&
                  r['network'] === PAYMENT_NETWORK &&
                  typeof r['asset'] === 'string' &&
                  r['asset'].toLowerCase() === PAYMENT_ASSET.toLowerCase() &&
                  typeof r['amount'] === 'string' &&
                  /^[1-9][0-9]{0,9}$/.test(r['amount']) &&
                  Number(r['amount']) <= MAX_PAYMENT_UNITS &&
                  typeof r['payTo'] === 'string' &&
                  /^0x[0-9a-fA-F]{40}$/.test(r['payTo'])
                );
              })()
            : false;
        fc.pre(!good);
        expect(run(mandates, entries, requirement, origin).kind).toBe('deny');
      }),
      RUNS,
    );
  });

  it('the decision depends on nothing but its inputs (same input, same decision)', () => {
    fc.assert(
      fc.property(scenario, ({ mandates, entries, amount, origin }) => {
        const first = run(mandates, entries, goodRequirement(amount), origin);
        expect(run(mandates, entries, goodRequirement(amount), origin)).toEqual(first);
        expect(run([...mandates].reverse(), [...entries].reverse(), goodRequirement(amount), origin)).toEqual(first);
      }),
      RUNS,
    );
  });

  it('never throws on malformed inputs and then denies or asks, never allows', () => {
    fc.assert(
      fc.property(fc.anything(), fc.anything(), fc.anything(), fc.anything(), fc.anything(), fc.anything(), (requirement, origin, now, payer, candidates, entries) => {
        const decision = decidePayment({
          requirement,
          origin: origin as string,
          now: now as number,
          payerAddress: payer as string,
          candidates: candidates as VerifiedMandate[],
          ledgerEntries: entries as SpendEntry[],
        });
        expect(decision.kind).not.toBe('allow');
      }),
      RUNS,
    );
  });
});

describe('decidePayment: fixed cases', () => {
  const mandate = (over: Parameters<typeof mandateFixed>[0] = {}) => mandateFixed(over);
  function mandateFixed(over: { perPayment?: number; perDay?: number; payer?: string; notBefore?: number; notAfter?: number }): VerifiedMandate {
    return {
      id: 'm1',
      iat: 1_799_000_000,
      exp: 1_800_600_000,
      limits: {
        action: 'x402.pay',
        counterparty: ORIGIN,
        maxAmountPerPayment: over.perPayment ?? 50_000,
        maxAmountPerDay: over.perDay ?? 200_000,
        payerAddress: over.payer ?? PAYER,
        notBefore: over.notBefore ?? NOW - DAY_MS,
        notAfter: over.notAfter ?? NOW + DAY_MS,
      },
    };
  }

  it('allows a payment inside the mandate and reports the window total', () => {
    const entries: SpendEntry[] = [{ at: NOW - 1000, amount: 30_000, mandateId: 'm1' }];
    const d = run([mandate()], entries, goodRequirement(10_000), ORIGIN);
    expect(d.kind).toBe('allow');
    if (d.kind === 'allow') expect(d.spentAfter).toBe(40_000);
  });

  it('asks no_mandate without a mandate, with another origin and with a not yet valid mandate', () => {
    expect(run([], [], goodRequirement(), ORIGIN)).toMatchObject({ kind: 'ask', reason: 'no_mandate', mandate: undefined });
    expect(run([mandate()], [], goodRequirement(), OTHER_ORIGIN)).toMatchObject({ kind: 'ask', reason: 'no_mandate' });
    expect(run([mandate({ notBefore: NOW + 1 })], [], goodRequirement(), ORIGIN)).toMatchObject({ kind: 'ask', reason: 'no_mandate', mandate: undefined });
  });

  it('asks over_payment_limit above the per-payment limit and allows exactly at it', () => {
    expect(run([mandate()], [], goodRequirement(50_001), ORIGIN)).toMatchObject({ kind: 'ask', reason: 'over_payment_limit' });
    expect(run([mandate()], [], goodRequirement(50_000), ORIGIN).kind).toBe('allow');
  });

  it('asks over_daily_limit when the window total would pass the daily limit, and allows exactly at it', () => {
    const entries: SpendEntry[] = [{ at: NOW - 1000, amount: 160_000, mandateId: 'm1' }];
    expect(run([mandate()], entries, goodRequirement(40_001), ORIGIN)).toMatchObject({ kind: 'ask', reason: 'over_daily_limit' });
    expect(run([mandate()], entries, goodRequirement(40_000), ORIGIN).kind).toBe('allow');
  });

  it('ignores entries older than 24 hours and entries of another mandate, and counts future entries', () => {
    const old: SpendEntry[] = [{ at: NOW - DAY_MS, amount: 200_000, mandateId: 'm1' }];
    expect(run([mandate()], old, goodRequirement(40_000), ORIGIN).kind).toBe('allow');
    const other: SpendEntry[] = [{ at: NOW - 10, amount: 200_000, mandateId: 'm2' }];
    expect(run([mandate()], other, goodRequirement(40_000), ORIGIN).kind).toBe('allow');
    const future: SpendEntry[] = [{ at: NOW + 60_000, amount: 200_000, mandateId: 'm1' }];
    expect(run([mandate()], future, goodRequirement(40_000), ORIGIN).kind).toBe('ask');
  });

  it('denies a payer other than the mandate payer, ignoring letter case only', () => {
    expect(run([mandate({ payer: PAYER.toUpperCase().replace('0X', '0x') })], [], goodRequirement(), ORIGIN).kind).toBe('allow');
    expect(run([mandate({ payer: PAY_TO })], [], goodRequirement(), ORIGIN)).toEqual({ kind: 'deny', code: 'payer_mismatch' });
  });

  it('denies with a code for a bad requirement and a malformed ledger, never asks', () => {
    expect(run([mandate()], [], { ...goodRequirement(), network: 'eip155:8453' }, ORIGIN)).toEqual({ kind: 'deny', code: 'requirements_unsupported' });
    expect(run([mandate()], [], goodRequirement('0'), ORIGIN)).toEqual({ kind: 'deny', code: 'amount_invalid' });
    const broken = [{ at: 'now', amount: 1, mandateId: 'm1' }] as unknown as SpendEntry[];
    expect(run([mandate()], broken, goodRequirement(), ORIGIN)).toEqual({ kind: 'deny', code: 'ledger_unreadable' });
  });

  it('denies an origin that is not canonical', () => {
    expect(run([mandate()], [], goodRequirement(), 'https://shop.example/path')).toEqual({ kind: 'deny', code: 'url_invalid' });
    expect(run([mandate()], [], goodRequirement(), 'https://SHOP.example')).toEqual({ kind: 'deny', code: 'url_invalid' });
  });
});
