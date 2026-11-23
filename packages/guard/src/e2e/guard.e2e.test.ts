// Guard end-to-end scenarios 1, 2, 3, 4, 5, 9 and 11 (Requirements 9.13, 20.15, 21.1 to 21.5, 21.8, 21.11).
// Real Relay, Seal and `runGuard` in one process, on a virtual clock, with loopback-only networking.
import { randomBytes } from 'node:crypto';
import { createChallenge, signChallenge } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { denyReason } from '../core/deny.js';
import type { GuardDeps } from '../deps.js';
import { APPROVED_LINE, runGuard } from '../guard.js';
import { createFakeProcess, createFakeStdin } from '../testing/io.js';
import {
  createE2eHarness,
  E2E_BOT_TOKEN,
  E2E_LOG,
  E2E_STORE,
  E2E_RELAY_ORIGIN,
  E2E_TELEGRAM_ORIGIN,
  type E2eHarness,
} from './harness.js';
import { callJson, ownerMessages, relayPosts, waitForLink } from './fatigue-support.js';
import { createLoopbackNetwork, type LocalService } from './loopback-network.js';
import { parseApprovalLink } from '../wire/index.js';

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
    expect(stderrOf(run)).toBe(`${APPROVED_LINE}\n`);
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

describe('approval fatigue e2e', () => {
  const ECHO = callJson('Bash', { command: 'echo hola desde telegram' });
  const text = (run: { stderr: readonly string[] }): string => run.stderr.join('');

  it('the reported case: a retry after the timeout is refused, and after the cooldown the Owner is asked again', async () => {
    const h = await createE2eHarness();
    h.respondWith(undefined);
    const first = await h.runGuard({ argv: ASSUME, stdin: ECHO });
    expect(text(first)).toContain(denyReason('owner_no_answer'));
    const posts = relayPosts(h);
    const messages = ownerMessages(h);

    await h.clock.advance(5000);
    const retry = await h.runGuard({ argv: ASSUME, stdin: ECHO });
    expect(retry.exitCode).toBe(2);
    expect(text(retry)).toContain(denyReason('retry_cooldown'));
    expect(relayPosts(h) - posts).toBe(0);
    expect(ownerMessages(h) - messages).toBe(0);

    await h.clock.advance(600_000);
    h.respondWith(h.keys.owner);
    const later = await h.runGuard({ argv: ASSUME, stdin: ECHO });
    expect(later.exitCode, text(later)).toBe(0);
    expect(relayPosts(h)).toBe(posts + 1);
    expect(ownerMessages(h)).toBe(messages + 1);
  });

  it('an impostor answer, then an immediate retry gives retry_cooldown; a different action is unaffected', async () => {
    const h = await createE2eHarness();
    h.respondWith(h.keys.attacker);
    expect(text(await h.runGuard({ argv: ASSUME, stdin: ECHO }))).toContain(denyReason('signature_mismatch'));
    const retry = await h.runGuard({ argv: ASSUME, stdin: ECHO });
    expect(text(retry)).toContain(denyReason('retry_cooldown'));
    expect(relayPosts(h)).toBe(1);

    h.respondWith(h.keys.owner);
    const other = await h.runGuard({ argv: ASSUME, stdin: callJson('Bash', { command: 'echo adios' }) });
    expect(other.exitCode, text(other)).toBe(0);
    expect(relayPosts(h)).toBe(2);
  });

  it('an explicit Deny ends the run within seconds, the repeat is refused, and a stale post finds no challenge', async () => {
    const h = await createE2eHarness();
    h.respondWith(undefined);
    const pending = h.runGuard({ argv: ASSUME, stdin: ECHO });
    const link = await waitForLink(h);
    expect((await h.wallet.decline(link, h.keys.owner)).ok).toBe(true);
    const run = await pending;
    expect(run.exitCode).toBe(2);
    expect(text(run)).toContain(denyReason('owner_declined'));
    expect(run.virtualMs).toBeLessThan(5000);

    const repeat = await h.runGuard({ argv: ASSUME, stdin: ECHO });
    expect(text(repeat)).toContain(denyReason('retry_cooldown'));
    expect(relayPosts(h)).toBe(1);
    expect(ownerMessages(h)).toBe(1);

    const target = parseApprovalLink(link);
    if (!target.ok) throw new Error('bad link');
    // The Relay forgot the challenge when the Guard collected the decline, so a late post cannot revive it.
    const stale = await h.wallet.postResponse(target.value.relay, target.value.id, 'a.b.c');
    expect(stale).toMatchObject({ ok: false, detail: 'http_404' });
  });

  it('a burst of three denials pauses whitespace variations, then the Owner is asked after the oldest leaves the window', async () => {
    const h = await createE2eHarness();
    h.respondWith(h.keys.attacker);
    for (const command of ['ls /tmp', 'cat /etc/hosts', 'whoami']) {
      expect((await h.runGuard({ argv: ASSUME, stdin: callJson('Bash', { command }) })).exitCode).toBe(2);
    }
    expect(relayPosts(h)).toBe(3);
    const entries = (JSON.parse(h.fs.read(`${E2E_STORE}/retry-denials.json`) ?? '') as { entries: { at: number }[] }).entries;
    expect(entries).toHaveLength(3);

    for (const command of ['echo hola', 'echo hola ', 'echo  hola']) {
      const run = await h.runGuard({ argv: ASSUME, stdin: callJson('Bash', { command }) });
      expect(run.exitCode).toBe(2);
      expect(text(run)).toContain(denyReason('owner_paused'));
    }
    expect(relayPosts(h)).toBe(3);
    expect(ownerMessages(h)).toBe(3);

    const oldest = Math.min(...entries.map((e) => e.at));
    await h.clock.advance(oldest + 600_000 - h.clock.now());
    h.respondWith(h.keys.owner);
    const open = await h.runGuard({ argv: ASSUME, stdin: callJson('Bash', { command: 'echo hola' }) });
    expect(open.exitCode, text(open)).toBe(0);
    expect(relayPosts(h)).toBe(4);
  });

  it('the decision log has the new reasons and never the tool_input', async () => {
    const h = await createE2eHarness();
    const secretCall = callJson('Bash', { command: 'echo SUPER-SECRET-VALUE' });
    h.respondWith(h.keys.attacker);
    await h.runGuard({ argv: ASSUME, stdin: secretCall });
    const cooldown = await h.runGuard({ argv: ASSUME, stdin: secretCall });
    expect(cooldown.log.at(-1)).toMatchObject({ decision: 'deny', tool: 'Bash', reason: denyReason('retry_cooldown') });

    for (const command of ['a1', 'a2']) await h.runGuard({ argv: ASSUME, stdin: callJson('Bash', { command }) });
    const paused = await h.runGuard({ argv: ASSUME, stdin: secretCall.replace('echo ', 'echo  ') });
    expect(paused.log.at(-1)).toMatchObject({ decision: 'deny', reason: denyReason('owner_paused') });

    const h2 = await createE2eHarness();
    h2.respondWith(undefined);
    const pending = h2.runGuard({ argv: ASSUME, stdin: secretCall });
    await h2.wallet.decline(await waitForLink(h2), h2.keys.owner);
    const declined = await pending;
    expect(declined.log.at(-1)).toMatchObject({ decision: 'deny', reason: denyReason('owner_declined') });

    const logs = `${h.fs.read(E2E_LOG)}${h2.fs.read(E2E_LOG)}`;
    expect(logs).not.toContain('SUPER-SECRET-VALUE');
    expect(logs).not.toContain('tool_input');
  });
});
