// Guard end-to-end scenarios 1, 2, 3, 4, 5, 9 and 11 (Requirements 9.13, 20.15, 21.1 to 21.5, 21.8, 21.11).
// Real Relay, Seal and `runGuard` in one process, on a virtual clock, with loopback-only networking.
import { randomBytes } from 'node:crypto';
import { createChallenge, signChallenge } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { denyReason } from '../core/deny.js';
import type { GuardDeps } from '../deps.js';
import { runGuard } from '../guard.js';
import { createFakeProcess, createFakeStdin } from '../testing/io.js';
import {
  createE2eHarness,
  E2E_BOT_TOKEN,
  E2E_RELAY_ORIGIN,
  E2E_TELEGRAM_ORIGIN,
  type E2eHarness,
} from './harness.js';
import { createLoopbackNetwork, type LocalService } from './loopback-network.js';

const REAL_TIME_LIMIT_MS = 5000;
const HOOK_LIMIT_MS = 290_000;
const ASSUME = ['--assume-sensitive'];

const stderrOf = (run: { stderr: readonly string[] }): string => run.stderr.join('');
const lastLog = (run: { log: readonly Record<string, unknown>[] }): Record<string, unknown> | undefined =>
  run.log.at(-1);

function expectDenied(h: E2eHarness, run: Awaited<ReturnType<E2eHarness['runGuard']>>, code: Parameters<typeof denyReason>[0]) {
  const reason = denyReason(code);
  expect(run.exitCode).toBe(2);
  expect(stderrOf(run)).toContain(reason);
  expect(stderrOf(run)).not.toContain(E2E_BOT_TOKEN);
  expect(run.log).toHaveLength(1);
  expect(lastLog(run)).toMatchObject({ decision: 'deny', reason });
  expect(run.realMs).toBeLessThan(REAL_TIME_LIMIT_MS);
  h.net.assertNoViolations();
}

describe('guard e2e', () => {
  it('(1) exits 0 when the bound owner key signs the approval', async () => {
    const h = await createE2eHarness();
    h.respondWith(h.keys.owner);
    const run = await h.runGuard({ argv: ASSUME });
    expect(run.exitCode, stderrOf(run)).toBe(0);
    expect(stderrOf(run)).toBe('');
    expect(h.telegram.messages).toHaveLength(1);
    expect(lastLog(run)).toMatchObject({ decision: 'allow', tool: 'sendMessage', reason: '' });
    expect(typeof lastLog(run)?.['challengeId']).toBe('string');
    expect(run.realMs).toBeLessThan(REAL_TIME_LIMIT_MS);
    h.net.assertNoViolations();
  });

  it('(2) exits 2 with signature_mismatch when an attacker key signs', async () => {
    const h = await createE2eHarness();
    h.respondWith(h.keys.attacker);
    const run = await h.runGuard({ argv: ASSUME });
    expectDenied(h, run, 'signature_mismatch');
  });

  it('(3) exits 2 within 280 s on the virtual clock when nobody answers', async () => {
    const h = await createE2eHarness();
    const run = await h.runGuard({ argv: ASSUME });
    expect(run.exitCode).toBe(2);
    expect(stderrOf(run)).toContain(denyReason('owner_no_answer'));
    expect(stderrOf(run)).not.toContain(denyReason('internal_timeout'));
    expect(run.log).toHaveLength(1);
    expect(run.realMs).toBeLessThan(REAL_TIME_LIMIT_MS);
    h.net.assertNoViolations();
    expect(run.virtualMs).toBeGreaterThanOrEqual(270_000);
    expect(run.virtualMs).toBeLessThanOrEqual(HOOK_LIMIT_MS);
    expect(h.telegram.messages).toHaveLength(1);
  });

  it('(4) rejects a recorded valid response replayed by a malicious Relay', async () => {
    const h = await createE2eHarness();
    // A genuine, valid response from the Owner for an earlier Challenge.
    const earlier = createChallenge(
      { audience: h.keys.agent.did, purpose: 'earlier action', lifetimeSeconds: 200 },
      { clock: () => h.clock.now() },
    );
    if (!earlier.ok) throw new Error(earlier.reason);
    const signed = await signChallenge({ ownerKey: h.keys.owner.signer, challenge: earlier.value });
    if (!signed.ok) throw new Error(signed.reason);
    const recorded = signed.value.jws;

    const evilId = 'A'.repeat(43);
    const malicious: LocalService = {
      fetch(request) {
        const { pathname } = new URL(request.url);
        if (request.method === 'POST' && pathname === '/v1/challenges') {
          return Response.json({ id: evilId }, { status: 201 });
        }
        if (request.method === 'GET' && pathname === `/v1/challenges/${evilId}/response`) {
          return Response.json({ jws: recorded });
        }
        return Response.json({}, { status: 404 });
      },
    };
    const net = createLoopbackNetwork({
      clock: h.clock,
      services: { [E2E_RELAY_ORIGIN]: malicious, [E2E_TELEGRAM_ORIGIN]: h.telegram },
      rewrites: { 'https://api.telegram.org': E2E_TELEGRAM_ORIGIN },
    });
    const proc = createFakeProcess({ env: h.env, argv: ASSUME });
    const deps: GuardDeps = {
      clock: h.clock,
      net,
      fs: h.fs,
      stdin: createFakeStdin(['{"tool_name":"sendMessage","tool_input":{"text":"hi"}}']),
      proc,
      random: (n) => new Uint8Array(randomBytes(n)),
    };
    const exit = await runGuard(deps);
    const reason = denyReason('response_mismatch');
    expect(exit).toBe(2);
    expect(proc.stderrText.join('')).toContain(reason);
    expect(h.telegram.messages).toHaveLength(1);
    net.assertNoViolations();
  });

  it('(5) the loopback guard trips on any request to an outside host', async () => {
    const h = await createE2eHarness({ env: { TTT_RELAY_ORIGIN: 'https://relay.example.com' } });
    const run = await h.runGuard({ argv: ASSUME });
    expect(run.exitCode).toBe(2);
    expect(h.net.violations).toContain('relay.example.com');
    expect(() => h.net.assertNoViolations()).toThrow(/non-loopback/);
  });

  it('(9) exits 2 no later than 290 s after starting when the budget is exhausted', async () => {
    const h = await createE2eHarness();
    const run = await h.runGuard({ argv: ASSUME });
    expect(run.exitCode).toBe(2);
    expect(run.virtualMs).toBeLessThanOrEqual(HOOK_LIMIT_MS);
    expect(run.realMs).toBeLessThan(REAL_TIME_LIMIT_MS);
    expect(lastLog(run)).toMatchObject({ decision: 'deny' });
  });

  describe('(11) Crew-style calls', () => {
    it('--assume-sensitive creates a Challenge for a Crew display title', async () => {
      const h = await createE2eHarness();
      h.respondWith(h.keys.owner);
      const run = await h.runGuard({
        argv: ASSUME,
        stdin: JSON.stringify({ tool_name: 'Write File', tool_input: { path: 'a.txt' } }),
      });
      expect(run.exitCode, stderrOf(run)).toBe(0);
      expect(h.telegram.messages).toHaveLength(1);
      expect(lastLog(run)).toMatchObject({ decision: 'allow', tool: 'Write File' });
    });

    it('--assume-sensitive creates a Challenge for a read-only fs_read call', async () => {
      const h = await createE2eHarness();
      h.respondWith(h.keys.owner);
      const run = await h.runGuard({
        argv: ASSUME,
        stdin: JSON.stringify({ tool_name: 'fs_read', tool_input: { path: 'a.txt' } }),
      });
      expect(run.exitCode, stderrOf(run)).toBe(0);
      expect(h.telegram.messages).toHaveLength(1);
      expect(lastLog(run)).toMatchObject({ decision: 'allow', tool: 'fs_read' });
    });

    it('a read-only call without the flag needs no Challenge', async () => {
      const h = await createE2eHarness();
      const run = await h.runGuard({
        stdin: JSON.stringify({ tool_name: 'fs_read', tool_input: { path: 'a.txt' } }),
      });
      expect(run.exitCode).toBe(0);
      expect(h.telegram.messages).toHaveLength(0);
      expect(run.log).toHaveLength(0);
    });
  });
});
