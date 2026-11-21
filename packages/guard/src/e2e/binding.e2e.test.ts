// Binding e2e scenarios (6, 7, 8, 12). The real Agent_CLI `bind` talks to the real Relay app in process,
// and the Wallet double plays the Owner (or an impostor). Time is virtual: the test pumps the clock.
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runAgentCli } from '../agent-cli/index.js';
import { BINDING_FILE } from '../keystore.js';
import { createFakeTty, type FakeTty } from '../testing/io.js';
import type { TestKey } from '../testing/keys.js';
import { encodeBindPayload } from '../wire/index.js';
import { createE2eHarness, E2E_RELAY_ORIGIN, E2E_STORE, type E2eHarness } from './harness.js';

const BINDING_PATH = `${E2E_STORE}/${BINDING_FILE}`;
const TICK_MS = 2000;
const MAX_TICKS = 200;

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 3));

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 1000 && !condition(); i++) await tick();
  if (!condition()) throw new Error(`timed out waiting for ${what}`);
}

interface BindOutcome {
  readonly exitCode: 0 | 1;
  readonly tty: FakeTty;
  readonly stderr: string;
  readonly stdout: string;
}

/**
 * Runs `ttt-agent bind` against the real Relay. When the offer is on screen, `deliver` plays the Wallet
 * (it receives the scanned payload). Then the clock advances one poll interval at a time until `bind` ends.
 */
async function bindFlow(
  h: E2eHarness,
  options: {
    lines?: readonly (string | undefined)[];
    owner?: string;
    interactive?: boolean;
    deliver?: (payload: string) => Promise<unknown>;
  },
): Promise<BindOutcome> {
  const tty = createFakeTty({
    interactive: options.interactive ?? true,
    ...(options.lines !== undefined && { lines: options.lines }),
  });
  const argv = ['bind', '--relay', E2E_RELAY_ORIGIN, ...(options.owner !== undefined ? ['--owner', options.owner] : [])];
  let finished = false;
  const run = runAgentCli(h.agentCliDeps(tty), argv).finally(() => {
    finished = true;
  });
  run.catch(() => undefined);

  await until(() => tty.written.join('').includes('Offer: ') || finished, 'the binding offer');
  const text = tty.written.join('');
  const field = (label: string): string => new RegExp(`${label}:\\s+(\\S+)`).exec(text)?.[1] ?? '';
  const payload = encodeBindPayload({ did: field('DID'), relay: field('Relay'), id: field('Offer') });
  if (options.deliver !== undefined && !finished) await options.deliver(payload);

  for (let i = 0; i < MAX_TICKS && !finished; i++) {
    await h.clock.advance(TICK_MS);
    await tick();
  }
  const exitCode = await run;
  return { exitCode, tty, stderr: tty.errors.join(''), stdout: tty.written.join('') };
}

const deliverWith =
  (h: E2eHarness, key: TestKey, ttlMs: number) =>
  async (payload: string): Promise<void> => {
    const r = await h.wallet.bindFromPayload(payload, key, ttlMs);
    if (!r.ok) throw new Error(`wallet failed at ${r.stage}: ${r.detail}`);
  };

const DAY_MS = 86_400_000;

describe('binding e2e', () => {
  it('(6) offer, delivery and confirmation with y stores the verified credential and exits 0', async () => {
    const h = await createE2eHarness({ bound: false });
    const out = await bindFlow(h, { lines: ['y'], deliver: deliverWith(h, h.keys.owner, 30 * DAY_MS) });

    expect(out.exitCode, out.stderr).toBe(0);
    expect(out.stdout).toContain(h.keys.agent.did);
    expect(out.stdout).toMatch(/Owner fingerprint: \S+/);
    expect(out.tty.prompts).toHaveLength(1);
    const stored = JSON.parse(h.fs.read(BINDING_PATH) ?? 'null') as { v: number; credential: string };
    expect(stored.credential.length).toBeGreaterThan(0);
    expect(h.fs.modeOf(BINDING_PATH)).toBe(0o600);
    // The stored credential is accepted by the Guard path: status reports it as valid.
    const status = createFakeTty();
    expect(await runAgentCli(h.agentCliDeps(status), ['status'])).toBe(0);
    expect(status.written.join('')).toContain('valid');
    h.net.assertNoViolations();
  });

  it('(6) the pinned Owner needs no confirmation and the same flow stores the credential', async () => {
    const h = await createE2eHarness({ bound: false });
    const out = await bindFlow(h, {
      owner: h.keys.owner.did,
      interactive: false,
      deliver: deliverWith(h, h.keys.owner, 30 * DAY_MS),
    });
    expect(out.exitCode, out.stderr).toBe(0);
    expect(out.tty.prompts).toHaveLength(0);
    expect(h.fs.read(BINDING_PATH)).toBeDefined();
  });

  describe('(7) a credential that does not verify for this agent stores nothing', () => {
    it('rejects a credential issued for a different agent key', async () => {
      const h = await createE2eHarness({ bound: false });
      const out = await bindFlow(h, {
        lines: ['y'],
        deliver: async (payload) => {
          const stolen = await h.wallet.issueBinding(h.keys.owner, h.keys.attacker.did, 30 * DAY_MS);
          if (!stolen.ok) throw new Error(stolen.detail);
          const offer = /[?&]id=([^&]+)/.exec(payload)?.[1] ?? '';
          await h.wallet.deliverCredential(E2E_RELAY_ORIGIN, decodeURIComponent(offer), stolen.value);
        },
      });
      expect(out.exitCode).not.toBe(0);
      expect(out.stderr).toContain('Nothing was stored');
      expect(h.fs.read(BINDING_PATH)).toBeUndefined();
      expect(out.tty.prompts).toHaveLength(0);
    });

    it('rejects a credential whose signature was tampered with', async () => {
      const h = await createE2eHarness({ bound: false });
      const out = await bindFlow(h, {
        lines: ['y'],
        deliver: async (payload) => {
          const good = await h.wallet.issueBinding(h.keys.owner, h.keys.agent.did, 30 * DAY_MS);
          if (!good.ok) throw new Error(good.detail);
          const last = good.value.at(-1) === 'A' ? 'B' : 'A';
          const offer = decodeURIComponent(/[?&]id=([^&]+)/.exec(payload)?.[1] ?? '');
          await h.wallet.deliverCredential(E2E_RELAY_ORIGIN, offer, `${good.value.slice(0, -1)}${last}`);
        },
      });
      expect(out.exitCode).not.toBe(0);
      expect(out.stderr).toContain('credential was rejected');
      expect(h.fs.read(BINDING_PATH)).toBeUndefined();
    });

    it('rejects an expired credential', async () => {
      const h = await createE2eHarness({ bound: false });
      const out = await bindFlow(h, { lines: ['y'], deliver: deliverWith(h, h.keys.owner, 1000) });
      expect(out.exitCode).not.toBe(0);
      expect(out.stderr).toContain('Nothing was stored');
      expect(h.fs.read(BINDING_PATH)).toBeUndefined();
    });
  });

  describe('(8) an attacker binding is not stored', () => {
    it('with --owner pinned to the real Owner, a binding signed by the attacker is refused', async () => {
      const h = await createE2eHarness({ bound: false });
      const out = await bindFlow(h, {
        owner: h.keys.owner.did,
        interactive: false,
        deliver: deliverWith(h, h.keys.attacker, 30 * DAY_MS),
      });
      expect(out.exitCode).not.toBe(0);
      expect(out.stderr).toContain('not the pinned Owner');
      expect(out.stderr).toContain('Pinned Owner fingerprint');
      expect(out.stderr).toContain('Received Owner fingerprint');
      expect(h.fs.read(BINDING_PATH)).toBeUndefined();
    });

    it('with the answer n, even a well formed binding is not stored', async () => {
      const h = await createE2eHarness({ bound: false });
      const out = await bindFlow(h, { lines: ['n'], deliver: deliverWith(h, h.keys.attacker, 30 * DAY_MS) });
      expect(out.exitCode).not.toBe(0);
      expect(out.stderr).toContain('not confirmed');
      expect(h.fs.read(BINDING_PATH)).toBeUndefined();
    });

    it('without --owner and without a terminal, nothing is stored', async () => {
      const h = await createE2eHarness({ bound: false });
      const out = await bindFlow(h, { interactive: false, deliver: deliverWith(h, h.keys.attacker, 30 * DAY_MS) });
      expect(out.exitCode).not.toBe(0);
      expect(h.fs.read(BINDING_PATH)).toBeUndefined();
    });
  });

  it('(12) polling through the real Relay: a wrong pairing code gets 404, the right one gets the credential once', async () => {
    const h = await createE2eHarness({ bound: false });
    const pairingCode = Buffer.from(randomBytes(32)).toString('base64url');
    const otherCode = Buffer.from(randomBytes(32)).toString('base64url');
    const post = await h.net.request({
      method: 'POST',
      url: `${E2E_RELAY_ORIGIN}/v1/bindings`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentDid: h.keys.agent.did, pairingCode }),
      timeoutMs: 5000,
    });
    expect(post.status).toBe(201);
    const id = (JSON.parse(post.body) as { id: string }).id;

    const credential = await h.wallet.issueBinding(h.keys.owner, h.keys.agent.did, 30 * DAY_MS);
    if (!credential.ok) throw new Error(credential.detail);
    const delivered = await h.wallet.deliverCredential(E2E_RELAY_ORIGIN, id, credential.value);
    expect(delivered).toEqual({ ok: true, value: 202 });

    const poll = (code?: string) =>
      h.net.request({
        method: 'GET',
        url: `${E2E_RELAY_ORIGIN}/v1/bindings/${id}/credential`,
        ...(code !== undefined && { headers: { 'x-pairing-code': code } }),
        timeoutMs: 5000,
      });

    const wrong = await poll(otherCode);
    expect(wrong.status).toBe(404);
    expect(wrong.body).not.toContain(credential.value);
    expect((await poll()).status).toBe(404);

    const right = await poll(pairingCode);
    expect(right.status).toBe(200);
    expect((JSON.parse(right.body) as { credential: string }).credential).toBe(credential.value);

    expect((await poll(pairingCode)).status).toBe(404);
    h.net.assertNoViolations();
  });
});
