import { describe, expect, it } from 'vitest';
import { authorize } from './limits.js';

const MIN = 60_000;
const limits = {
  action: 'book',
  counterparty: 'clinic',
  maxDurationMinutes: 60,
  notBefore: 1_000_000,
  notAfter: 1_000_000 + 600 * MIN,
};
const req = { action: 'book', counterparty: 'clinic', start: 1_000_000, durationMinutes: 60 };

const reason = (r: unknown, ...rest: [] | [unknown]) => {
  const res = authorize(r, rest.length ? rest[0] : limits);
  return res.ok ? 'ok' : res.reason;
};

describe('authorize', () => {
  it('authorizes a request exactly on every boundary', () => {
    const res = authorize(req, limits);
    expect(res).toEqual({ ok: true, value: limits });
    expect(reason({ ...req, start: limits.notAfter - 60 * MIN })).toBe('ok');
  });

  it('is case-sensitive for action and counterparty', () => {
    expect(reason({ ...req, action: 'Book' })).toBe('action_not_allowed');
    expect(reason({ ...req, counterparty: 'Clinic' })).toBe('counterparty_not_allowed');
  });

  it('rejects non-positive, fractional and too long durations', () => {
    expect(reason({ ...req, durationMinutes: 61 })).toBe('duration_exceeded');
    expect(reason({ ...req, durationMinutes: 0 })).toBe('duration_exceeded');
    expect(reason({ ...req, durationMinutes: -5 })).toBe('duration_exceeded');
    expect(reason({ ...req, durationMinutes: 1.5 })).toBe('duration_exceeded');
  });

  it('enforces inclusive date boundaries', () => {
    expect(reason({ ...req, start: limits.notBefore - 1 })).toBe('outside_date_range');
    const last = limits.notAfter - 60 * MIN;
    expect(reason({ ...req, start: last })).toBe('ok');
    expect(reason({ ...req, start: last + 1 })).toBe('outside_date_range');
  });

  it('returns invalid_input for bad shapes', () => {
    expect(reason(null)).toBe('invalid_input');
    expect(reason(req, undefined)).toBe('invalid_input');
    expect(reason({ ...req, start: '2026' })).toBe('invalid_input');
    expect(reason({ ...req, start: Number.NaN })).toBe('invalid_input');
    expect(reason({ ...req, durationMinutes: undefined })).toBe('invalid_input');
    expect(reason(req, { ...limits, action: 5 })).toBe('invalid_input');
    expect(reason(req, { ...limits, notBefore: limits.notAfter + 1 })).toBe('invalid_input');
  });

  it('follows the fixed precedence', () => {
    const bad = { action: 'x', counterparty: 'y', start: 0, durationMinutes: 999 };
    expect(reason(bad)).toBe('action_not_allowed');
    expect(reason({ ...bad, action: 'book' })).toBe('counterparty_not_allowed');
    expect(reason({ ...bad, action: 'book', counterparty: 'clinic' })).toBe('duration_exceeded');
    expect(reason({ ...bad, action: 'book', counterparty: 'clinic', durationMinutes: 10 })).toBe(
      'outside_date_range',
    );
    expect(reason({ ...bad, action: 'x' }, { ...limits, notBefore: 5, notAfter: 1 })).toBe('invalid_input');
  });
});
