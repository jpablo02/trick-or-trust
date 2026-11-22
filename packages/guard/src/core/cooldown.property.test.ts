// **Validates: Requirements 2.1, 2.5, 2.10, 2.12, 3.1** (Properties 5, 7, 8, 9 at the pure level)
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  activeDenials,
  addDenial,
  canonicalJson,
  isCoolingDown,
  isPaused,
  MAX_DENIAL_RECORDS,
  parseDenials,
  serializeDenials,
  type DenialRecord,
} from './cooldown.js';

const NOW = 1_700_000_000_000;
const arbHash = fc.stringMatching(/^[0-9a-f]{64}$/);
const arbCooldown = fc.integer({ min: 1000, max: 86_400_000 });
const arbRecord = fc.record({ h: arbHash, at: fc.integer({ min: NOW - 200_000_000, max: NOW + 1_000_000 }) });
const arbRecords = fc.array(arbRecord, { maxLength: 40 });

/** Same value with every object's keys in the reverse order. */
function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).reverse();
    return Object.fromEntries(entries.map(([k, v]) => [k, reverseKeys(v)]));
  }
  return value;
}

describe('canonicalJson (Property 5)', () => {
  it('is stable under key reordering', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        expect(canonicalJson(reverseKeys(value))).toBe(canonicalJson(value));
      }),
    );
  });

  it('differs when a leaf value changes', () => {
    fc.assert(
      fc.property(fc.dictionary(fc.stringMatching(/^[a-z]{1,5}$/), fc.string(), { minKeys: 1 }), fc.string(), (obj, extra) => {
        const key = Object.keys(obj)[0] as string;
        const changed = { ...obj, [key]: `${obj[key]}${extra}x` };
        expect(canonicalJson(changed)).not.toBe(canonicalJson(obj));
      }),
    );
  });
});

describe('parseDenials', () => {
  it('never throws on any text', () => {
    fc.assert(fc.property(fc.oneof(fc.string(), fc.json(), fc.string({ unit: 'binary' })), (text) => {
      expect(Array.isArray(parseDenials(text))).toBe(true);
    }));
  });

  it('round-trips serialized records', () => {
    fc.assert(
      fc.property(arbRecords, (records) => {
        expect(parseDenials(serializeDenials(records))).toEqual(records);
      }),
    );
  });
});

describe('activeDenials, isCoolingDown and isPaused', () => {
  it('active records are exactly those not in the future and younger than the cooldown', () => {
    fc.assert(
      fc.property(arbRecords, arbCooldown, (records, cooldown) => {
        for (const r of activeDenials(records, NOW, cooldown)) {
          expect(r.at).toBeLessThanOrEqual(NOW);
          expect(NOW - r.at).toBeLessThan(cooldown);
        }
        const expected = records.filter((r) => r.at <= NOW && NOW - r.at < cooldown).length;
        expect(activeDenials(records, NOW, cooldown)).toHaveLength(expected);
      }),
    );
  });

  it('isPaused is true exactly when at least B records are active, for B from 1 to 20', () => {
    fc.assert(
      fc.property(arbRecords, arbCooldown, fc.integer({ min: 1, max: 20 }), (records, cooldown, burst) => {
        const count = activeDenials(records, NOW, cooldown).length;
        expect(isPaused(records, NOW, cooldown, burst)).toBe(count >= burst);
      }),
    );
  });

  it('the pause ends exactly when the oldest of B active records leaves the window', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20 }), arbCooldown, (burst, cooldown) => {
        // B records, the oldest one at NOW; the others are newer by 1 ms each.
        const records: DenialRecord[] = Array.from({ length: burst }, (_, i) => ({
          h: i.toString(16).padStart(64, '0'),
          at: NOW + i,
        }));
        expect(isPaused(records, NOW + cooldown - 1, cooldown, burst)).toBe(true);
        // When the oldest leaves the window (at NOW + cooldown) fewer than B remain active.
        expect(isPaused(records, NOW + cooldown, cooldown, burst)).toBe(false);
      }),
    );
  });

  it('isCoolingDown is true only for a hash with an active record', () => {
    fc.assert(
      fc.property(arbRecords, arbHash, arbCooldown, (records, hash, cooldown) => {
        const expected = records.some((r) => r.h === hash && r.at <= NOW && NOW - r.at < cooldown);
        expect(isCoolingDown(records, hash, NOW, cooldown)).toBe(expected);
      }),
    );
  });
});

describe('addDenial', () => {
  it('keeps one entry per hash, includes the new one and never exceeds the cap', () => {
    fc.assert(
      fc.property(arbRecords, arbHash, (records, hash) => {
        const next = addDenial(records, hash, NOW);
        expect(next.filter((r) => r.h === hash)).toEqual([{ h: hash, at: NOW }]);
        expect(next.length).toBeLessThanOrEqual(MAX_DENIAL_RECORDS);
      }),
    );
  });
});
