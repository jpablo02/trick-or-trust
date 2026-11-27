// Feature: gatekeeper, Property 24: Delivery (Requirements 16.5 to 16.10).
// The receive parser is total, and a person presentation is stored only when every check passes; a failing one never blocks
// the mandate. Keys are generated at run time and never printed.
import { createPersonPresentation, emptyRevocationList, issuePersonCredential, revoke, serializeRevocationList } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { generatePrivateKey } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { runMandateImport } from './cli/mandate-import.js';
import { PERSON_CHECK_MESSAGES } from './cli/mandate-intake.js';
import type { CommandDeps } from './cli/common.js';
import { MAX_ENVELOPE_BYTES, parseDelivery } from './delivery.js';
import { MANDATES_FILE, parseMandateStore } from './mandate-store.js';
import { addressOf, PAY_KEY_FILE, payKeyV1, printPayKeyFile } from './pay-key.js';
import { MAX_PERSON_STORE_BYTES, parsePersonStore, PERSON_FILE, serializePersonStore } from './person-store.js';
import { NOW, paymentLimits } from './testing/arbitraries.js';
import { collectOut } from './testing/cli-world.js';
import { makeKey, mandateFor, type TestKey } from './testing/credentials.js';
import { createVirtualClock, type VirtualClock } from './testing/memory-fs.js';
import { createWorld, STORE } from './testing/world.js';

const RUNS = { numRuns: 100 };
const REVOCATIONS = '/rev/list.json';

describe('Feature: gatekeeper, Property 24: Delivery (receive parser)', () => {
  it('is total: never throws and returns one of three kinds for any input', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ maxLength: 9000 }), fc.json(), fc.anything()), (input) => {
        expect(['plain', 'envelope', 'invalid']).toContain(parseDelivery(input).kind);
      }),
      RUNS,
    );
  });

  it('reads every well-formed envelope and plain credential back', () => {
    const credential = fc.stringMatching(/^[A-Za-z0-9._~-]{1,1000}$/);
    fc.assert(
      fc.property(credential, fc.option(fc.string({ maxLength: 500 }), { nil: undefined }), (mandate, person) => {
        const plain = parseDelivery(mandate);
        expect(plain).toEqual({ kind: 'plain', mandate });
        const body = person === undefined ? { v: 1, mandate } : { v: 1, mandate, person };
        expect(parseDelivery(JSON.stringify(body))).toEqual({ kind: 'envelope', mandate, person });
      }),
      RUNS,
    );
  });

  it('rejects a wrong version, an extra key, a bad mandate and an envelope over 6144 bytes', () => {
    expect(parseDelivery('{"v":2,"mandate":"abc"}').kind).toBe('invalid');
    expect(parseDelivery('{"v":1,"mandate":"abc","x":1}').kind).toBe('invalid');
    expect(parseDelivery('{"v":1,"mandate":"a b"}').kind).toBe('invalid');
    expect(parseDelivery('{"v":1,"mandate":"abc","person":5}').kind).toBe('invalid');
    expect(parseDelivery(JSON.stringify({ v: 1, mandate: 'abc', person: 'x'.repeat(MAX_ENVELOPE_BYTES) })).kind).toBe('invalid');
  });
});

describe('person store file', () => {
  it('round-trips and is strict', () => {
    expect(parsePersonStore(serializePersonStore('abc.def~ghi'))).toEqual({ ok: true, presentation: 'abc.def~ghi' });
    expect(parsePersonStore('{"v":2,"presentation":"abc"}').ok).toBe(false);
    expect(parsePersonStore('{"v":1,"presentation":"abc","x":1}').ok).toBe(false);
    expect(parsePersonStore('{"v":1,"presentation":"a b"}').ok).toBe(false);
    expect(parsePersonStore(`{"v":1,"presentation":"${'a'.repeat(MAX_PERSON_STORE_BYTES)}"}`).ok).toBe(false);
    expect(parsePersonStore('not json').ok).toBe(false);
  });
});

type Scenario = 'ok' | 'other_registry' | 'other_subject' | 'expired' | 'revoked' | 'no_registry_did' | 'garbage' | 'absent';
const FAILING: Readonly<Record<Exclude<Scenario, 'ok' | 'absent'>, string>> = {
  other_registry: 'signature',
  other_subject: 'subject',
  expired: 'expiry',
  revoked: 'revoked',
  no_registry_did: 'registry',
  garbage: 'format',
};

async function personFor(registry: TestKey, ownerDid: string, expiresAt: number): Promise<{ presentation: string; id: string }> {
  const issued = await issuePersonCredential({ registryKey: registry.privateJwk, ownerDid, claims: { name: 'Ada' }, expiresAt }, { clock: () => NOW });
  if (!issued.ok) throw new Error('person not issued');
  const presented = await createPersonPresentation({ credential: issued.value.credential });
  if (!presented.ok) throw new Error('person not presented');
  return { presentation: presented.value.presentation, id: issued.value.id };
}

async function deliver(scenario: Scenario): Promise<{ code: number; person: string | undefined; mandates: string[]; stderr: string; all: string }> {
  const registry = await makeKey();
  const world = await createWorld({ env: { TTT_GUARD_REVOCATIONS: REVOCATIONS, ...(scenario === 'no_registry_did' ? {} : { TTT_REGISTRY_DID: registry.did }) } });
  const key = generatePrivateKey();
  const payer = addressOf(key);
  world.fs.seed(`${STORE}/${PAY_KEY_FILE}`, printPayKeyFile(payKeyV1(key)));
  const base = createVirtualClock(NOW);
  // A sleep with a signal is a timeout guard (the binding check has one): it never wins a race.
  const clock: VirtualClock = {
    ...base,
    sleep: (ms, signal) =>
      signal === undefined
        ? base.sleep(ms)
        : new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })),
  };
  const signer = scenario === 'other_registry' ? await makeKey() : registry;
  const subject = scenario === 'other_subject' ? (await makeKey()).did : world.owner.did;
  const person = await personFor(signer, subject, scenario === 'expired' ? NOW + 2000 : NOW + 86_400_000);
  const list = scenario === 'revoked' ? revoke(emptyRevocationList(), person.id) : { ok: true as const, value: emptyRevocationList() };
  if (!list.ok) throw new Error('revoke failed');
  world.fs.seed(REVOCATIONS, serializeRevocationList(list.value));
  if (scenario === 'expired') base.set(NOW + 10_000);
  const mandate = (await mandateFor(world.owner, world.agent.did, paymentLimits({ payerAddress: payer }), NOW)).credential;
  const text =
    scenario === 'absent' ? mandate : JSON.stringify({ v: 1, mandate, person: scenario === 'garbage' ? 'not a presentation!' : person.presentation });
  const { out, collected } = collectOut();
  const deps: CommandDeps = {
    fs: world.fs,
    proc: world.deps.proc,
    out,
    clock,
    net: { request: async () => Promise.reject(new Error('no network')) },
    stdin: { chunks: async function* () { yield new TextEncoder().encode(text); } },
    random: (bytes) => new Uint8Array(bytes),
  };
  const code = await runMandateImport(deps, '-');
  const stored = parseMandateStore(world.fs.text(`${STORE}/${MANDATES_FILE}`) ?? '');
  return { code, person: world.fs.text(`${STORE}/${PERSON_FILE}`), mandates: stored.ok ? stored.credentials : [], stderr: collected.stderr.join(''), all: collected.all() + text };
}

describe('Feature: gatekeeper, Property 24: Delivery (storage)', () => {
  it('stores the person presentation only when every check passes, and always stores a valid mandate', async () => {
    const scenarios = fc.constantFrom<Scenario>('ok', 'other_registry', 'other_subject', 'expired', 'revoked', 'no_registry_did', 'garbage', 'absent');
    await fc.assert(
      fc.asyncProperty(scenarios, async (scenario) => {
        const result = await deliver(scenario);
        expect(result.code, result.stderr).toBe(0);
        expect(result.mandates).toHaveLength(1);
        if (scenario === 'ok') {
          expect(parsePersonStore(result.person).ok).toBe(true);
          expect(result.stderr).toBe('');
        } else {
          expect(result.person).toBeUndefined();
          if (scenario !== 'absent') {
            const check = FAILING[scenario];
            expect(result.stderr).toContain(`the "${check}" check failed (${PERSON_CHECK_MESSAGES[check as keyof typeof PERSON_CHECK_MESSAGES]})`);
            expect(result.stderr).not.toContain('Ada');
          }
        }
      }),
      RUNS,
    );
  });
});
