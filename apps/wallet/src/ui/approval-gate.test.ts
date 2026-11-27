import { describe, expect, it } from 'vitest';
import { canApprove, canDeny, deliveryView, needsAcknowledgement } from './approval-gate.js';
import type { GateInput } from './approval-gate.js';

const clean = { shortened: false, hiddenFound: false, redactedFound: false };
const base: GateInput = {
  inspection: clean,
  acknowledged: false,
  audienceKnown: true,
  expired: false,
  decided: false,
  busy: false,
};

describe('approval gate', () => {
  it('needs acknowledgement for shortened or hidden purposes only', () => {
    expect(needsAcknowledgement(clean)).toBe(false);
    expect(needsAcknowledgement({ ...clean, shortened: true })).toBe(true);
    expect(needsAcknowledgement({ ...clean, hiddenFound: true })).toBe(true);
    expect(needsAcknowledgement({ ...clean, redactedFound: true })).toBe(true);
  });

  it('approves a clean purpose without acknowledgement', () => {
    expect(canApprove(base)).toBe(true);
  });

  it('blocks a flagged purpose until acknowledged', () => {
    const flagged = { ...base, inspection: { ...clean, shortened: true } };
    expect(canApprove(flagged)).toBe(false);
    expect(canApprove({ ...flagged, acknowledged: true })).toBe(true);
  });

  it('blocks approve for unknown audience, expiry, decision or running flow', () => {
    expect(canApprove({ ...base, audienceKnown: false })).toBe(false);
    expect(canApprove({ ...base, expired: true })).toBe(false);
    expect(canApprove({ ...base, decided: true })).toBe(false);
    expect(canApprove({ ...base, busy: true })).toBe(false);
  });

  it('allows deny regardless of acknowledgement, blocks it when expired, decided or busy', () => {
    expect(canDeny(base)).toBe(true);
    expect(canDeny({ ...base, expired: true })).toBe(false);
    expect(canDeny({ ...base, decided: true })).toBe(false);
    expect(canDeny({ ...base, busy: true })).toBe(false);
  });

  it('maps delivery failures to views', () => {
    expect(deliveryView('not_found', 5, 1)).toEqual({ kind: 'not_found' });
    expect(deliveryView('unreachable', 1, 5)).toEqual({ kind: 'retryable' });
    expect(deliveryView('server_error', 1, 5)).toEqual({ kind: 'retryable' });
    expect(deliveryView('server_error', 5, 5)).toEqual({ kind: 'expired' });
    expect(deliveryView('rejected', 1, 5)).toEqual({ kind: 'not_delivered' });
    expect(deliveryView('malformed', 1, 5)).toEqual({ kind: 'not_delivered' });
    expect(deliveryView('host_not_allowed', 9, 5)).toEqual({ kind: 'not_delivered' });
  });
});
