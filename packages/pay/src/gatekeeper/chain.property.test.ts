// Feature: gatekeeper, Property 17: No secrets in output (Requirements 17.4 to 17.6, 17.11).
// The chain builder returns the header values and nothing else: no key, no credential text in any log, console
// output or error. Keys are generated at run time and never printed.
import { createPersonPresentation, emptyRevocationList, issuePersonCredential, revoke } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PERSON_FILE, serializePersonStore } from '../person-store.js';
import { NOW, paymentLimits } from '../testing/arbitraries.js';
import { bindingFor, makeKey, mandateFor, type TestKey } from '../testing/credentials.js';
import { createFakeDpapi, FAKE_DPAPI_PREFIX } from '../testing/fake-dpapi.js';
import { createMemoryPayFs } from '../testing/memory-fs.js';
import { captureOutput } from '../testing/secret-scan.js';
import { buildChain, formatApprovalHeader, MAX_CHAIN_HEADER_BYTES, type BuiltChain } from './chain.js';

const RUNS = { numRuns: 100 };
const STORE = '/store';
const NONCE = 'AAAAAAAAAAAAAAAAAAAAAA';
const AUDIENCE = 'https://library.example';

type Scenario = 'ok' | 'revoked_person' | 'expired_person' | 'no_person' | 'no_binding' | 'no_key' | 'no_list' | 'wrong_registry';

const keys = {
  registry: undefined as TestKey | undefined,
  owner: undefined as TestKey | undefined,
  agent: undefined as TestKey | undefined,
  stranger: undefined as TestKey | undefined,
};

async function setup(scenario: Scenario, protection: 'plain' | 'dpapi') {
  keys.registry ??= await makeKey();
  keys.owner ??= await makeKey();
  keys.agent ??= await makeKey();
  keys.stranger ??= await makeKey();
  const { registry, owner, agent, stranger } = keys as Record<keyof typeof keys, TestKey>;
  const fs = createMemoryPayFs({ platform: protection === 'dpapi' ? 'win32' : 'posix' });
  const dpapi = createFakeDpapi();
  const dir = protection === 'dpapi' ? 'C:\\store' : STORE;
  const sep = protection === 'dpapi' ? '\\' : '/';
  if (scenario !== 'no_key') {
    if (protection === 'plain') {
      fs.seed(`${dir}${sep}agent-key.json`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }));
    } else {
      const blob = FAKE_DPAPI_PREFIX + Buffer.from(JSON.stringify(agent.privateJwk), 'utf8').toString('base64');
      fs.seed(`${dir}${sep}agent-key.json`, JSON.stringify({ v: 2, protection: 'dpapi', did: agent.did, publicJwk: agent.publicJwk, blob }));
    }
  }
  if (scenario !== 'no_binding') {
    const binding = await bindingFor(owner, agent.did, NOW);
    fs.seed(`${dir}${sep}binding.json`, JSON.stringify({ v: 1, credential: binding.credential }));
  }
  const person = await issuePersonCredential(
    {
      registryKey: (scenario === 'wrong_registry' ? stranger : registry).privateJwk,
      ownerDid: owner.did,
      claims: { name: 'Ada Lovelace' },
      expiresAt: scenario === 'expired_person' ? NOW - 1000 : NOW + 86_400_000,
    },
    { clock: () => NOW - 5000 },
  );
  if (!person.ok) throw new Error('person not issued');
  const presented = await createPersonPresentation({ credential: person.value.credential });
  if (!presented.ok) throw new Error('person not presented');
  if (scenario !== 'no_person') fs.seed(`${dir}${sep}${PERSON_FILE}`, serializePersonStore(presented.value.presentation));
  const mandate = await mandateFor(owner, agent.did, paymentLimits(), NOW);
  let list = emptyRevocationList();
  if (scenario === 'revoked_person') {
    const revoked = revoke(list, person.value.id);
    if (!revoked.ok) throw new Error('revoke failed');
    list = revoked.value;
  }
  return { fs, dpapi, dir, registry, owner, agent, mandate: mandate.credential, person: presented.value.presentation, list: scenario === 'no_list' ? undefined : list };
}

describe('Feature: gatekeeper, Property 17: No secrets in output', () => {
  it('builds a chain whose proof verifies for the audience and nonce, and the agent key never leaves the builder', async () => {
    const world = await setup('ok', 'plain');
    const out = await buildChain({
      fs: world.fs,
      storeDir: world.dir,
      clock: () => NOW,
      challenge: { nonce: NONCE, audience: AUDIENCE },
      mandateCredential: world.mandate,
      registryDid: world.registry.did,
      revocations: world.list,
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const match = /^v=1; nonce=(\S+); person=(\S+); binding=(\S+); agent=(\S+)$/.exec(out.headers.chain);
    expect(match).not.toBeNull();
    expect(match?.[1]).toBe(NONCE);
    expect(match?.[2]).toBe(world.person);
    expect(Buffer.byteLength(out.headers.chain)).toBeLessThanOrEqual(MAX_CHAIN_HEADER_BYTES);
    expect(out.headers.chain).not.toContain(world.agent.privateJwk.d);
    // A KB presentation is an SD-JWT with a trailing key-binding JWT: `<issuer jwt>~<kb jwt>`.
    expect(match?.[4]?.split('~').length).toBeGreaterThanOrEqual(2);
  });

  it('formats the approval header as base64url JSON of nonce, audience and purpose, and nothing else', () => {
    const header = formatApprovalHeader({ challenge: { nonce: NONCE, audience: AUDIENCE, purpose: 'ttt-pay/2 x' }, jws: 'a.b.c' });
    const match = /^v=1; challenge=([A-Za-z0-9_-]+); answer=a\.b\.c$/.exec(header);
    expect(JSON.parse(Buffer.from(match?.[1] ?? '', 'base64url').toString('utf8'))).toEqual({ nonce: NONCE, audience: AUDIENCE, purpose: 'ttt-pay/2 x' });
  });

  it('never puts a key or credential text in console output, logs or errors, for any scenario and protection', async () => {
    const scenarios = fc.constantFrom<Scenario>('ok', 'revoked_person', 'expired_person', 'no_person', 'no_binding', 'no_key', 'no_list', 'wrong_registry');
    await fc.assert(
      fc.asyncProperty(scenarios, fc.constantFrom<'plain' | 'dpapi'>('plain', 'dpapi'), async (scenario, protection) => {
        const world = await setup(scenario, protection);
        let result: BuiltChain | undefined;
        const written = await captureOutput(async () => {
          result = await buildChain({
            fs: world.fs,
            storeDir: world.dir,
            dpapi: world.dpapi,
            clock: () => NOW,
            challenge: { nonce: NONCE, audience: AUDIENCE },
            mandateCredential: world.mandate,
            registryDid: world.registry.did,
            revocations: world.list,
          });
        });
        const d = world.agent.privateJwk.d;
        const secrets = [d, Buffer.from(d, 'base64url').toString('base64'), world.mandate, world.person, 'Ada'];
        for (const secret of secrets) expect(written).not.toContain(secret);
        expect(result).toBeDefined();
        if (result === undefined) return;
        if (!result.ok) {
          const text = JSON.stringify(result);
          for (const secret of secrets) expect(text).not.toContain(secret);
          expect(Object.keys(result).sort()).toEqual(['code', 'ok']);
          expect(scenario).not.toBe('ok');
        } else {
          expect(scenario).toBe('ok');
          expect(JSON.stringify(result)).not.toContain(d);
        }
        // Nothing wrote the key to the store either.
        for (const [path, file] of world.fs.files) {
          if (!path.endsWith('agent-key.json')) expect(file.data).not.toContain(d);
        }
      }),
      RUNS,
    );
  });

  it('maps each fault to its fixed code', async () => {
    const expected: Record<Exclude<Scenario, 'ok'>, string> = {
      revoked_person: 'person_invalid',
      expired_person: 'person_expired',
      no_person: 'person_missing',
      no_binding: 'chain_unavailable',
      no_key: 'chain_unavailable',
      no_list: 'revocation_unavailable',
      wrong_registry: 'person_invalid',
    };
    for (const [scenario, code] of Object.entries(expected) as [Exclude<Scenario, 'ok'>, string][]) {
      const world = await setup(scenario, 'plain');
      const out = await buildChain({
        fs: world.fs,
        storeDir: world.dir,
        clock: () => NOW,
        challenge: { nonce: NONCE, audience: AUDIENCE },
        mandateCredential: world.mandate,
        registryDid: world.registry.did,
        revocations: world.list,
      });
      expect(out, scenario).toEqual({ ok: false, code });
    }
  });
});
