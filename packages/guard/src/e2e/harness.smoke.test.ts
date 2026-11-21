import { describe, expect, it } from 'vitest';
import { denyReason } from '../core/deny.js';
import { createE2eHarness } from './harness.js';

describe('e2e harness smoke', () => {
  it('approves a sensitive call end to end through the real Relay with the owner key', async () => {
    const h = await createE2eHarness();
    h.respondWith(h.keys.owner);
    const run = await h.runGuard({ argv: ['--assume-sensitive'] });
    expect(run.exitCode, run.stderr.join('')).toBe(0);
    expect(h.telegram.messages).toHaveLength(1);
    expect(h.telegram.link()).toMatch(/#\/approve\?relay=/);
    h.net.assertNoViolations();
  });

  it('denies when the attacker key signs', async () => {
    const h = await createE2eHarness();
    h.respondWith(h.keys.attacker);
    const run = await h.runGuard({ argv: ['--assume-sensitive'] });
    expect(run.exitCode).toBe(2);
    const reason = denyReason('signature_mismatch');
    expect(run.stderr.join('')).toContain(reason);
    expect(run.log.at(-1)).toMatchObject({ decision: 'deny', reason });
  });

  it('denies within the budget on the virtual clock when nobody answers, in little real time', async () => {
    const h = await createE2eHarness();
    const run = await h.runGuard({ argv: ['--assume-sensitive'] });
    expect(run.exitCode).toBe(2);
    expect(run.virtualMs).toBeLessThanOrEqual(290_000);
    expect(run.realMs).toBeLessThan(5000);
  });

  it('records and rejects any request to a non-loopback host', async () => {
    const h = await createE2eHarness();
    await expect(
      h.net.request({ method: 'GET', url: 'https://example.com/x', timeoutMs: 1000 }),
    ).rejects.toThrow(/loopback guard/);
    expect(h.net.violations).toEqual(['example.com']);
    expect(() => h.net.assertNoViolations()).toThrow();
  });
});
