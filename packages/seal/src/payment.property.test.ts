import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  canonicalOrigin,
  checkDailyLimit,
  formatUsdc,
  isPaymentLimits,
  parseUsdc,
  spentInWindow,
  validateMandateLimits,
} from './payment.js';
import type { SpendEntry } from './payment.js';
import { RUNS } from './testing/config.js';
import { MAX_PAYMENT_UNITS, SPEND_WINDOW_MS } from './types.js';

const safeNat = fc.oneof(
  fc.integer({ min: 0, max: 1000 }),
  fc.constantFrom(0, 1, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - 1),
  fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
);

describe('Feature: agent-payments, Property 2: daily limit exactness', () => {
  it('succeeds iff spent + amount <= maxAmountPerDay in exact arithmetic', () => {
    fc.assert(
      fc.property(safeNat, safeNat, safeNat, (spent, amount, maxAmountPerDay) => {
        const exact = BigInt(spent) + BigInt(amount) <= BigInt(maxAmountPerDay);
        const out = checkDailyLimit({ spent, amount, maxAmountPerDay });
        expect(out.ok).toBe(exact);
        if (out.ok) expect(BigInt(out.value.remaining)).toBe(BigInt(maxAmountPerDay) - BigInt(spent) - BigInt(amount));
        else expect(out.reason).toBe('daily_limit_exceeded');
      }),
      { numRuns: RUNS },
    );
  });

  it('is exact on the boundary (spent + amount = max and max + 1)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000_000 }), fc.integer({ min: 0, max: 1_000_000_000 }), (spent, amount) => {
        expect(checkDailyLimit({ spent, amount, maxAmountPerDay: spent + amount }).ok).toBe(true);
        expect(checkDailyLimit({ spent, amount, maxAmountPerDay: spent + amount - 1 }).ok).toBe(false);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: agent-payments, Property 7 (helpers): total and fail closed', () => {
  const anything = fc.oneof(fc.anything(), fc.double(), fc.string(), fc.constant(undefined), fc.constant(null));

  it('no helper throws on any value', () => {
    fc.assert(
      fc.property(anything, anything, anything, (a, b, c) => {
        expect(() => canonicalOrigin(a as string)).not.toThrow();
        expect(() => parseUsdc(a as string)).not.toThrow();
        expect(() => formatUsdc(a as number)).not.toThrow();
        expect(() => validateMandateLimits(a)).not.toThrow();
        expect(() => isPaymentLimits(a)).not.toThrow();
        expect(() => spentInWindow(a as SpendEntry[], b as number, c as string)).not.toThrow();
        expect(() => checkDailyLimit(a as never)).not.toThrow();
        expect(() => checkDailyLimit({ spent: a, amount: b, maxAmountPerDay: c } as never)).not.toThrow();
      }),
      { numRuns: RUNS },
    );
  });

  it('results are closed: a Result or the documented plain value', () => {
    fc.assert(
      fc.property(anything, anything, (a, b) => {
        for (const r of [canonicalOrigin(a as string), validateMandateLimits(a), spentInWindow(a as never, b as number, 'm'), checkDailyLimit(a as never)]) {
          expect(typeof r.ok).toBe('boolean');
          if (!r.ok) expect(Object.keys(r).sort()).toEqual(['ok', 'reason']);
        }
        const parsed = parseUsdc(a as string);
        expect(parsed === undefined || (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_PAYMENT_UNITS)).toBe(true);
        expect(typeof formatUsdc(a as number)).toBe('string');
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: agent-payments, Property 8 (amounts): round trip', () => {
  it('parseUsdc(formatUsdc(n)) === n for every valid amount', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.integer({ min: 1, max: MAX_PAYMENT_UNITS }), fc.constantFrom(1, 999_999, 1_000_000, MAX_PAYMENT_UNITS)),
        (n) => {
          expect(parseUsdc(formatUsdc(n))).toBe(n);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('formatUsdc(parseUsdc(text)) is the text without trailing zeros', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1000 }), fc.integer({ min: 0, max: 999_999 }), (whole, frac) => {
        fc.pre(whole * 1_000_000 + frac >= 1 && whole * 1_000_000 + frac <= MAX_PAYMENT_UNITS);
        const text = `${whole}.${String(frac).padStart(6, '0')}`;
        const canonical = `${whole}${frac === 0 ? '' : `.${String(frac).padStart(6, '0').replace(/0+$/, '')}`}`;
        expect(formatUsdc(parseUsdc(text) as number)).toBe(canonical);
      }),
      { numRuns: RUNS },
    );
  });
});

const arbLabel = fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/);
const arbHost = fc.array(arbLabel, { minLength: 1, maxLength: 3 }).map((l) => l.join('.'));
const arbPath = fc.oneof(
  fc.constant(''),
  fc.stringMatching(/^\/[a-zA-Z0-9/_-]{0,20}$/),
  fc.stringMatching(/^\/[a-z]{0,5}\?[a-z]{1,5}=[a-z0-9]{0,5}$/),
  fc.stringMatching(/^\/[a-z]{0,5}#[a-z]{0,5}$/),
);
const mixCase = (s: string, bits: boolean[]): string =>
  [...s].map((ch, i) => (bits[i % Math.max(bits.length, 1)] ? ch.toUpperCase() : ch)).join('');

describe('Feature: agent-payments, Property 11: canonical origin', () => {
  it('is idempotent and ignores path, default port and letter case of scheme and host', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('http', 'https'),
        arbHost,
        arbPath,
        fc.boolean(),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
        (scheme, host, path, withDefaultPort, bits) => {
          const port = withDefaultPort ? (scheme === 'https' ? ':443' : ':80') : '';
          const plain = canonicalOrigin(`${scheme}://${host}`);
          expect(plain).toEqual({ ok: true, value: `${scheme}://${host}` });
          const messy = canonicalOrigin(`${mixCase(scheme, bits)}://${mixCase(host, bits)}${port}${path}`);
          expect(messy).toEqual(plain);
          if (plain.ok) expect(canonicalOrigin(plain.value)).toEqual(plain);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('keeps a non-default port', () => {
    fc.assert(
      fc.property(fc.constantFrom('http', 'https'), arbHost, fc.integer({ min: 1, max: 65535 }), (scheme, host, port) => {
        fc.pre(!(scheme === 'http' && port === 80) && !(scheme === 'https' && port === 443));
        expect(canonicalOrigin(`${scheme}://${host}:${port}/x`)).toEqual({ ok: true, value: `${scheme}://${host}:${port}` });
      }),
      { numRuns: RUNS },
    );
  });

  it('rejects user information and non-http schemes', () => {
    fc.assert(
      fc.property(
        arbHost,
        fc.stringMatching(/^[a-z0-9]{0,8}$/),
        fc.option(fc.stringMatching(/^[a-z0-9]{0,8}$/), { nil: undefined }),
        arbPath,
        fc.constantFrom('ftp', 'file', 'ws', 'wss', 'data', 'javascript', 'mailto', 'ssh'),
        (host, user, password, path, scheme) => {
          const info = password === undefined ? user : `${user}:${password}`;
          expect(canonicalOrigin(`https://${info}@${host}${path}`).ok).toBe(false);
          expect(canonicalOrigin(`http://${info}@${host}${path}`).ok).toBe(false);
          expect(canonicalOrigin(`${scheme}://${host}${path}`).ok).toBe(false);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('a payment mandate counterparty is accepted iff it equals its own canonical origin', () => {
    const base = {
      action: 'x402.pay',
      maxAmountPerPayment: 50_000,
      maxAmountPerDay: 200_000,
      payerAddress: '0x1111111111111111111111111111111111111111',
      notBefore: 1_800_000_000_000,
      notAfter: 1_800_000_086_400,
    };
    const arbCounterparty = fc.oneof(
      fc.tuple(fc.constantFrom('http', 'https'), arbHost, arbPath, fc.array(fc.boolean(), { minLength: 1, maxLength: 4 })).map(
        ([s, h, p, bits]) => `${mixCase(s, bits)}://${h}${p}`,
      ),
      fc.tuple(fc.constantFrom('http', 'https'), arbHost).map(([s, h]) => `${s}://${h}`),
      fc.string({ maxLength: 40 }),
    );
    fc.assert(
      fc.property(arbCounterparty, (counterparty) => {
        const origin = canonicalOrigin(counterparty);
        const expected = origin.ok && origin.value === counterparty && counterparty.length <= 256;
        expect(validateMandateLimits({ ...base, counterparty }).ok).toBe(expected);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: agent-payments, Property 12: rolling window', () => {
  const NOW = 50 * SPEND_WINDOW_MS;
  const arbEntry: fc.Arbitrary<SpendEntry> = fc.record({
    at: fc.oneof(
      fc.constantFrom(NOW - SPEND_WINDOW_MS - 1, NOW - SPEND_WINDOW_MS, NOW - SPEND_WINDOW_MS + 1, NOW, NOW + 1, NOW + SPEND_WINDOW_MS),
      fc.integer({ min: NOW - 2 * SPEND_WINDOW_MS, max: NOW + 2 * SPEND_WINDOW_MS }),
    ),
    amount: fc.integer({ min: 0, max: 1_000_000_000 }),
    mandateId: fc.constantFrom('a', 'b', null),
  });

  const reference = (entries: readonly SpendEntry[], id: string): number =>
    entries.filter((e) => e.mandateId === id && e.at > NOW - SPEND_WINDOW_MS).reduce((s, e) => s + e.amount, 0);

  it('equals a reference sum, counts future entries and ignores other ids', () => {
    fc.assert(
      fc.property(fc.array(arbEntry, { maxLength: 30 }), fc.constantFrom('a', 'b', 'c'), (entries, id) => {
        expect(spentInWindow(entries, NOW, id)).toEqual({ ok: true, value: reference(entries, id) });
      }),
      { numRuns: RUNS },
    );
  });

  it('counts a future entry', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: SPEND_WINDOW_MS * 5 }), fc.integer({ min: 1, max: 1000 }), (ahead, amount) => {
        expect(spentInWindow([{ at: NOW + ahead, amount, mandateId: 'a' }], NOW, 'a')).toEqual({ ok: true, value: amount });
      }),
      { numRuns: RUNS },
    );
  });

  it('is invariant under entry order', () => {
    fc.assert(
      fc.property(
        fc.array(arbEntry, { maxLength: 30 }).chain((entries) => fc.tuple(fc.constant(entries), fc.shuffledSubarray(entries, { minLength: entries.length, maxLength: entries.length }))),
        fc.constantFrom('a', 'b'),
        ([entries, shuffled], id) => {
          expect(spentInWindow(shuffled, NOW, id)).toEqual(spentInWindow(entries, NOW, id));
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('a malformed entry anywhere gives invalid_input', () => {
    fc.assert(
      fc.property(
        fc.array(arbEntry, { maxLength: 10 }),
        fc.nat(10),
        fc.constantFrom<unknown>(null, 1, 'x', { at: 'x', amount: 1, mandateId: 'a' }, { at: NOW, amount: -1, mandateId: 'a' }, { at: NOW, amount: 0.5, mandateId: 'a' }, { at: NOW, amount: 1, mandateId: 3 }, { at: NOW, amount: 1 }),
        (entries, index, bad) => {
          const withBad = [...entries];
          withBad.splice(index % (withBad.length + 1), 0, bad as SpendEntry);
          expect(spentInWindow(withBad, NOW, 'a')).toEqual({ ok: false, reason: 'invalid_input' });
        },
      ),
      { numRuns: RUNS },
    );
  });
});
