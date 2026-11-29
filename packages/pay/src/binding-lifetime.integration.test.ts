// Feature: one-qr-connect, Property 20 (integration half): one 90-day Binding_Credential is accepted by every
// verifier that Pay can reach: the Seal `verifyBinding`, the Guard `loadBinding` and the Pay intake context
// (Requirements 10.6, 10.8). The Gatekeeper case lives in `apps/gatekeeper/src/binding-lifetime.test.ts`, because a
// package must not import an app.
//
// Only `issueBinding` caps the lifetime (at `MAX_BINDING_MS`, 90 days). The verifiers read `exp` and nothing more, so
// a 90-day binding is accepted from issue time up to its expiry and every longer binding is refused at issue.
import { BINDING_FILE, loadBinding } from '@trick-or-trust/guard';
import { issueBinding, MAX_BINDING_MS, verifyBinding, emptyRevocationList } from '@trick-or-trust/seal';
import { generatePrivateKey } from 'viem/accounts';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadIntakeContext } from './cli/mandate-intake.js';
import { addressOf, PAY_KEY_FILE, payKeyV1, printPayKeyFile } from './pay-key.js';
import { NOW } from './testing/arbitraries.js';
import { createCommandWorld } from './testing/cli-world.js';
import { makeKey, type TestKey } from './testing/credentials.js';

const STORE = '/store';
const GUARD_VERIFY_TIMEOUT_MS = 5000;
const DAY_MS = 86_400_000;
const EXPIRES_AT = NOW + MAX_BINDING_MS;
/** Instants at which the binding must be accepted: at issue time and one minute before it expires. */
const ACCEPTED_AT = [NOW, EXPIRES_AT - 60_000] as const;

let owner: TestKey;
let agent: TestKey;
let credential: string;
let bindingId: string;
let payer: string;
let payKeyText: string;

beforeAll(async () => {
  [owner, agent] = await Promise.all([makeKey(), makeKey()]);
  const issued = await issueBinding({ ownerKey: owner.privateJwk, agentDid: agent.did, expiresAt: EXPIRES_AT }, { clock: () => NOW });
  if (!issued.ok) throw new Error(`binding not issued: ${issued.reason}`);
  credential = issued.value.credential;
  bindingId = issued.value.id;
  const key = generatePrivateKey();
  payer = addressOf(key);
  payKeyText = printPayKeyFile(payKeyV1(key));
});

/** A memory store holding the agent key, the Pay_Key and the 90-day binding, with the clock set to `at`. */
function worldAt(at: number) {
  const world = createCommandWorld({ env: { TTT_AGENT_STORE: STORE } });
  world.fs.seed(`${STORE}/agent-key.json`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }));
  world.fs.seed(`${STORE}/${PAY_KEY_FILE}`, payKeyText);
  world.fs.seed(`${STORE}/${BINDING_FILE}`, JSON.stringify({ v: 1, credential }));
  world.clock.set(at);
  // The Guard's `loadBinding` races real crypto against a 5 s timeout; that one virtual sleep must never end by itself.
  const clock = {
    now: world.clock.now,
    sleep: (ms: number, signal?: AbortSignal) =>
      ms === GUARD_VERIFY_TIMEOUT_MS
        ? new Promise<void>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
        : world.clock.sleep(ms, signal),
  };
  return { world, clock };
}

describe('Feature: one-qr-connect, Property 20 (integration): a 90-day binding is accepted by every verifier', () => {
  it('has exactly the 90-day lifetime that issueBinding allows', () => {
    expect(MAX_BINDING_MS).toBe(90 * DAY_MS);
  });

  it.each(ACCEPTED_AT)('Seal verifyBinding accepts it at %i', async (at) => {
    const out = await verifyBinding({ credential, revocations: emptyRevocationList() }, { clock: () => at });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.value.id).toBe(bindingId);
      expect(out.value.sub).toBe(agent.did);
      expect(out.value.exp * 1000).toBe(EXPIRES_AT);
    }
  });

  it.each(ACCEPTED_AT)('Guard loadBinding accepts it at %i', async (at) => {
    const { world, clock } = worldAt(at);
    const out = await loadBinding({ clock, fs: world.fs, agentStore: STORE });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.value.bindingId).toBe(bindingId);
      expect(out.value.agentDid).toBe(agent.did);
    }
  });

  it.each(ACCEPTED_AT)('the Pay intake context accepts it at %i', async (at) => {
    const { world, clock } = worldAt(at);
    const out = await loadIntakeContext({ ...world.deps, clock });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.context.binding.bindingId).toBe(bindingId);
      expect(out.context.payerAddress).toBe(payer);
    }
  });

  it('refuses at issue a binding longer than 90 days with invalid_expiry', async () => {
    const issued = await issueBinding(
      { ownerKey: owner.privateJwk, agentDid: agent.did, expiresAt: NOW + MAX_BINDING_MS + 1000 },
      { clock: () => NOW },
    );
    expect(issued).toEqual({ ok: false, reason: 'invalid_expiry' });
  });
});
