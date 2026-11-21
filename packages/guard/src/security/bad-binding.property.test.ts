// Property 36: a bad binding denies before any challenge is created.
import { issueBinding, serializeRevocationList, emptyRevocationList, revoke } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { denyReason } from '../core/deny.js';
import { BINDING_FILE } from '../keystore.js';
import {
  CHAOS_BOT_TOKEN,
  CHAOS_ENV,
  CHAOS_START_MS,
  CHAOS_STORE,
  agentKey,
  attackerKey,
  ownerKey,
  runGuardWithChaos,
  type MemoryFs,
  type TestKey,
} from '../testing/index.js';

const DAY_MS = 86_400_000;
const REVOCATIONS_PATH = '/policy/revocations.json';
const BINDING_PATH = `${CHAOS_STORE}/${BINDING_FILE}`;

interface BadBinding {
  readonly label: string;
  readonly env: Readonly<Record<string, string>>;
  readonly setup: (fs: MemoryFs) => void;
}

const b64u = (text: string): string => Buffer.from(text, 'utf8').toString('base64url');
const fromB64u = (text: string): string => Buffer.from(text, 'base64url').toString('utf8');

const storeBinding =
  (credential: string) =>
  (fs: MemoryFs): void =>
    fs.seedFile(BINDING_PATH, JSON.stringify({ v: 1, credential }), 0o600);

async function issue(owner: TestKey, agentDid: string, nowMs: number, expiresAt: number) {
  const issued = await issueBinding({ ownerKey: owner.signer, agentDid, expiresAt }, { clock: () => nowMs });
  if (!issued.ok) throw new Error(`issue failed: ${issued.reason}`);
  return issued.value;
}

interface Parts {
  readonly header: string;
  readonly payload: Record<string, unknown>;
  readonly signature: string;
  readonly tail: string;
}

function split(credential: string): Parts {
  const tildeAt = credential.indexOf('~');
  const jwt = credential.slice(0, tildeAt);
  const [header, payload, signature] = jwt.split('.') as [string, string, string];
  return {
    header,
    payload: JSON.parse(fromB64u(payload)) as Record<string, unknown>,
    signature,
    tail: credential.slice(tildeAt),
  };
}

/** Re-assembles a credential from edited claims, signed by `signer` (not necessarily the issuer). */
async function resign(parts: Parts, payload: Record<string, unknown>, signer: TestKey): Promise<string> {
  const data = `${parts.header}.${b64u(JSON.stringify(payload))}`;
  return `${data}.${await signer.signer.sign(data)}${parts.tail}`;
}

type Kind =
  | { kind: 'expired'; lifetimeMs: number; agoMs: number }
  | { kind: 'revoked'; others: readonly string[] }
  | { kind: 'wrong_subject' }
  | { kind: 'wrong_cnf' }
  | { kind: 'other_signer' }
  | { kind: 'tampered'; how: 'exp' | 'sub' | 'iss' | 'signature' }
  | { kind: 'malformed'; text: string };

const arbKind: fc.Arbitrary<Kind> = fc.oneof(
  fc.record({
    kind: fc.constant('expired' as const),
    lifetimeMs: fc.integer({ min: 1000, max: 30 * DAY_MS }),
    agoMs: fc.integer({ min: 0, max: 20 * DAY_MS }),
  }),
  fc.record({
    kind: fc.constant('revoked' as const),
    others: fc.array(fc.stringMatching(/^[A-Za-z0-9_-]{1,20}$/), { maxLength: 4 }),
  }),
  fc.constant<Kind>({ kind: 'wrong_subject' }),
  fc.constant<Kind>({ kind: 'wrong_cnf' }),
  fc.constant<Kind>({ kind: 'other_signer' }),
  fc.record({
    kind: fc.constant('tampered' as const),
    how: fc.constantFrom('exp' as const, 'sub' as const, 'iss' as const, 'signature' as const),
  }),
  fc.record({
    kind: fc.constant('malformed' as const),
    text: fc.oneof(
      fc.string({ minLength: 1, maxLength: 80 }),
      fc.constantFrom('a.b.c', 'a.b.c~', '~', '...', 'eyJ.eyJ.sig~', 'not a jwt', '{}', 'null'),
      fc.integer({ min: 1, max: 200 }).map((n) => 'x'.repeat(n)),
      fc.stringMatching(/^[A-Za-z0-9_-]{1,30}\.[A-Za-z0-9_-]{1,30}\.[A-Za-z0-9_-]{1,30}~?$/),
    ),
  }),
);

async function build(kind: Kind): Promise<BadBinding> {
  const owner = await ownerKey();
  const attacker = await attackerKey();
  const agent = await agentKey();
  const valid = () => issue(owner, agent.did, CHAOS_START_MS, CHAOS_START_MS + 10 * DAY_MS);
  switch (kind.kind) {
    case 'expired': {
      const expiresAt = CHAOS_START_MS - kind.agoMs;
      const { credential } = await issue(owner, agent.did, expiresAt - kind.lifetimeMs, expiresAt);
      return { label: 'expired', env: CHAOS_ENV, setup: storeBinding(credential) };
    }
    case 'revoked': {
      const { credential, id } = await valid();
      let list = emptyRevocationList();
      for (const other of [...kind.others, id]) {
        const next = revoke(list, other);
        if (!next.ok) throw new Error('revoke failed');
        list = next.value;
      }
      return {
        label: 'revoked',
        env: { ...CHAOS_ENV, TTT_GUARD_REVOCATIONS: REVOCATIONS_PATH },
        setup: (fs) => {
          storeBinding(credential)(fs);
          fs.seedFile(REVOCATIONS_PATH, serializeRevocationList(list), 0o600);
        },
      };
    }
    case 'wrong_subject': {
      // A valid binding, but for another agent (sub and cnf both name the attacker's key).
      const { credential } = await issue(owner, attacker.did, CHAOS_START_MS, CHAOS_START_MS + 10 * DAY_MS);
      return { label: 'wrong subject', env: CHAOS_ENV, setup: storeBinding(credential) };
    }
    case 'wrong_cnf': {
      // sub names this agent, cnf holds another key, and the owner's signature is genuine.
      const parts = split((await valid()).credential);
      const payload = { ...parts.payload, cnf: { jwk: attacker.publicJwk } };
      return { label: 'wrong cnf', env: CHAOS_ENV, setup: storeBinding(await resign(parts, payload, owner)) };
    }
    case 'other_signer': {
      // Claims name the owner as issuer, but the attacker produced the signature.
      const parts = split((await valid()).credential);
      return { label: 'signed by another key', env: CHAOS_ENV, setup: storeBinding(await resign(parts, parts.payload, attacker)) };
    }
    case 'tampered': {
      const { credential } = await valid();
      const parts = split(credential);
      if (kind.how === 'signature') {
        const flipped = parts.signature.startsWith('A') ? `B${parts.signature.slice(1)}` : `A${parts.signature.slice(1)}`;
        const text = `${parts.header}.${b64u(JSON.stringify(parts.payload))}.${flipped}${parts.tail}`;
        return { label: 'tampered signature', env: CHAOS_ENV, setup: storeBinding(text) };
      }
      const edited: Record<string, unknown> = { ...parts.payload };
      if (kind.how === 'exp') edited['exp'] = (parts.payload['exp'] as number) + 1_000_000;
      if (kind.how === 'sub') edited['sub'] = attacker.did;
      if (kind.how === 'iss') edited['iss'] = attacker.did;
      const text = `${parts.header}.${b64u(JSON.stringify(edited))}.${parts.signature}${parts.tail}`;
      return { label: `tampered ${kind.how}`, env: CHAOS_ENV, setup: storeBinding(text) };
    }
    case 'malformed':
      return { label: 'malformed', env: CHAOS_ENV, setup: storeBinding(kind.text) };
  }
}

describe('a bad binding', () => {
  // Feature: guard, Property 36: A bad binding denies before any challenge is created
  // **Validates: Requirements 12.1, 12.2, 12.3, 12.6**
  it('exits 2 with a bind-again reason and contacts neither Relay nor Telegram', async () => {
    await fc.assert(
      fc.asyncProperty(arbKind, async (kind) => {
        const bad = await build(kind);
        const run = await runGuardWithChaos({
          script: [{ kind: 'drop' }],
          env: bad.env,
          setup: bad.setup,
        });
        expect(run.exitCode, bad.label).toBe(2);
        expect(run.stdout, bad.label).toEqual([]);
        expect(run.stderr.join(''), bad.label).toContain(denyReason('binding_invalid'));
        expect(run.stderr.join(''), bad.label).not.toContain(CHAOS_BOT_TOKEN);
        expect(run.requests, bad.label).toEqual([]);
        expect(run.posted, bad.label).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  }, 600_000);
});
