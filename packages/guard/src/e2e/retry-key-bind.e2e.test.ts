// guard-retry-key-bind-fixes: integration scenarios (tasks 3.9; Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 3.3).
// Real Relay, Seal, `runGuard`, `runBind` and the other key readers in one process, on a virtual clock.
import { describe, expect, it } from 'vitest';
import { denyReason } from '../core/deny.js';
import { runBind } from '../agent-cli/bind.js';
import { runInit, type AgentCliDeps } from '../agent-cli/init.js';
import { runStatus } from '../agent-cli/status.js';
import { BINDING_FILE } from '../keystore.js';
import { createFakeDpapi } from '../testing/dpapi.js';
import { createFakeTty } from '../testing/io.js';
import { createFakeRunner } from '../testing/runner.js';
import { BIND_PAYLOAD_PREFIX } from '../wire/index.js';
import { VAR_AGENT_STORE } from '../config/types.js';
import { createE2eHarness, E2E_RELAY_ORIGIN } from './harness.js';
import { ASSUME, callJson, ownerMessages, relayPosts, waitForLink } from './fatigue-support.js';

const DAY_MS = 86_400_000;
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 3));

describe('retry cooldown ignores descriptive fields (end to end)', () => {
  it('a declined shell command retried with another explanation gets retry_cooldown, no post, no message', async () => {
    const h = await createE2eHarness();
    h.respondWith(undefined);
    const first = h.runGuard({
      argv: ASSUME,
      stdin: callJson('Bash', { command: 'echo prueba negada', explanation: 'Prueba' }),
    });
    const link = await waitForLink(h);
    expect((await h.wallet.decline(link, h.keys.owner)).ok).toBe(true);
    const declined = await first;
    expect(declined.exitCode).toBe(2);
    expect(declined.stderr.join('')).toContain(denyReason('owner_declined'));
    const posts = relayPosts(h);
    const messages = ownerMessages(h);

    const retry = await h.runGuard({
      argv: ASSUME,
      stdin: callJson('Bash', { command: 'echo prueba negada', explanation: 'Prueba de nuevo' }),
    });
    expect(retry.exitCode).toBe(2);
    expect(retry.stderr.join('')).toContain(denyReason('retry_cooldown'));
    expect(relayPosts(h) - posts).toBe(0);
    expect(ownerMessages(h) - messages).toBe(0);

    expect(retry.log).toHaveLength(2);
    for (const entry of retry.log) {
      expect(entry).toMatchObject({ tool: 'Bash', fields: ['command', 'explanation'] });
    }
    // Names only: no value reaches the log.
    expect(JSON.stringify(retry.log)).not.toContain('Prueba');
    h.net.assertNoViolations();
  });
});

describe('protected key flow: init, status, bind, Guard binding check', () => {
  it('all four read the same protected key', async () => {
    const store = 'C:\\ttt\\agent';
    const dpapi = createFakeDpapi();
    const h = await createE2eHarness({
      bound: false,
      platform: 'win32',
      dpapi,
      env: { [VAR_AGENT_STORE]: store },
    });
    const tty = createFakeTty({ interactive: false });
    const cli: AgentCliDeps = {
      fs: h.fs,
      tty,
      runner: createFakeRunner(),
      clock: h.clock,
      proc: h.agentCliDeps().proc,
    };

    // init writes a protected (v2) key.
    expect(await runInit(cli, { dpapi, store })).toBe(0);
    const did = /did:jwk:\S+/.exec(tty.written.join(''))?.[0] ?? '';
    expect(did).not.toBe('');
    expect(dpapi.protectCalls).toHaveLength(1);

    // status reads it through the Dpapi.
    const status = createFakeTty();
    expect(await runStatus({ ...cli, tty: status }, { dpapi, store })).toBe(0);
    expect(status.written.join('')).toContain(did);

    // bind --owner reads it too, then the Wallet double plays the Owner.
    const bindTty = createFakeTty({ interactive: false });
    const base = h.agentCliDeps(bindTty);
    let finished = false;
    const run = runBind(
      { clock: base.clock, net: base.net, fs: base.fs, tty: bindTty, random: base.random },
      { relayOrigin: E2E_RELAY_ORIGIN, storeDir: store, owner: h.keys.owner.did, dpapi },
    ).finally(() => {
      finished = true;
    });
    run.catch(() => undefined);
    for (let i = 0; i < 1000 && !bindTty.written.join('').includes(BIND_PAYLOAD_PREFIX) && !finished; i++) await tick();
    const payload = new RegExp(`${BIND_PAYLOAD_PREFIX.replace('?', '\\?')}\\S+`).exec(bindTty.written.join(''))?.[0];
    expect(payload, bindTty.errors.join('')).toBeDefined();
    const delivered = await h.wallet.bindFromPayload(payload as string, h.keys.owner, 30 * DAY_MS);
    expect(delivered.ok).toBe(true);
    for (let i = 0; i < 200 && !finished; i++) {
      await h.clock.advance(2000);
      await tick();
    }
    expect(await run, bindTty.errors.join('')).toBe(0);
    expect(h.fs.read(`${store}\\${BINDING_FILE}`)).toBeDefined();

    // The Guard binding check reads the same key and accepts the credential.
    h.respondWith(h.keys.owner);
    const guard = await h.runGuard({ argv: ASSUME, stdin: callJson('Bash', { command: 'echo hola' }) });
    expect(guard.exitCode, guard.stderr.join('')).toBe(0);
    expect(dpapi.unprotectCalls.length).toBeGreaterThanOrEqual(3);
    h.net.assertNoViolations();
  }, 30_000);

  it('the Guard fails closed when the protected key cannot be decrypted', async () => {
    const store = 'C:\\ttt\\agent';
    const dpapi = createFakeDpapi();
    const h = await createE2eHarness({ bound: false, platform: 'win32', dpapi, env: { [VAR_AGENT_STORE]: store } });
    const tty = createFakeTty({ interactive: false });
    const proc = h.agentCliDeps().proc;
    expect(await runInit({ fs: h.fs, tty, runner: createFakeRunner(), clock: h.clock, proc }, { dpapi, store })).toBe(0);
    dpapi.failWith('dpapi_failed');
    h.respondWith(h.keys.owner);
    const guard = await h.runGuard({ argv: ASSUME, stdin: callJson('Bash', { command: 'echo hola' }) });
    expect(guard.exitCode).toBe(2);
    expect(guard.stderr.join('')).toContain(denyReason('key_store_unreadable'));
    expect(ownerMessages(h)).toBe(0);
  });
});
