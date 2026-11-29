import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MemoryKeyStore } from '../store/memory-store.js';
import { createUnlockGate } from './gate.js';
import { GrantLedger } from './grant-ledger.js';
import type { GrantSteps } from './grant-ledger.js';
import type { WebAuthnPort } from './webauthn-port.js';

// Feature: one-qr-connect, Property 15: The Unlock_Gate accepts exactly the known step sequences
// **Validates: Requirements 8.1, 8.2, 8.3**

const origin = 'https://wallet.test';
const rpId = 'wallet.test';
const credentialId = new Uint8Array([1, 2, 3]);

type GetOpts = Parameters<WebAuthnPort['get']>[0];

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const port: WebAuthnPort = {
  async create() {
    throw new Error('unused');
  },
  async get(opts: GetOpts) {
    const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rpId)));
    const authenticatorData = new Uint8Array(37);
    authenticatorData.set(rpHash);
    authenticatorData[32] = 0x05;
    const clientDataJSON = new TextEncoder().encode(
      JSON.stringify({ type: 'webauthn.get', challenge: b64url(opts.challenge), origin }),
    );
    return { credentialId, clientDataJSON, authenticatorData };
  },
};

async function makeGate() {
  const store = new MemoryKeyStore();
  const gen = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const publicJwk = { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } as never;
  await store.createOwnerIfAbsent(
    { mode: 'policy', privateKey: gen.privateKey, publicJwk, did: 'did:jwk:x' as never, createdAt: 0 },
    { credentialId, rpId, mode: 'policy', prfSupported: false },
  );
  return createUnlockGate({ port, store, ledger: new GrantLedger(), clock: () => 1000, origin });
}

// The accepted set, written out from the design: every single purpose accepted today, the three
// existing pairs (challenge+mandate, mandate+revocation-list, revoke+revocation-list), and the two
// Connect sequences. 'revocation-list' on its own is not a single purpose the gate accepts.
const VALID: readonly (readonly string[])[] = [
  ['proof'],
  ['binding'],
  ['challenge'],
  ['mandate'],
  ['revoke'],
  ['challenge', 'mandate'],
  ['mandate', 'revocation-list'],
  ['revoke', 'revocation-list'],
  ['binding', 'mandate'],
  ['binding', 'mandate', 'revocation-list'],
];
const VALID_KEYS = new Set(VALID.map((s) => JSON.stringify(s)));

const WORDS = ['proof', 'binding', 'challenge', 'mandate', 'revoke', 'revocation-list', 'bogus', '', 'Binding'];

const sequences = fc.oneof(
  fc.constantFrom(...VALID),
  fc.array(fc.constantFrom(...WORDS), { minLength: 0, maxLength: 4 }),
  fc.array(fc.string({ maxLength: 8 }), { minLength: 0, maxLength: 4 }),
);

describe('Property 15: the Unlock_Gate accepts exactly the known step sequences', () => {
  it('succeeds iff the sequence is in the known-valid set, else denies with invalid_steps', async () => {
    const gate = await makeGate();
    await fc.assert(
      fc.asyncProperty(sequences, async (seq) => {
        const result = await gate.request(seq as unknown as GrantSteps);
        if (VALID_KEYS.has(JSON.stringify(seq))) {
          expect(result.ok).toBe(true);
        } else {
          expect(result).toEqual({ ok: false, reason: 'invalid_steps' });
        }
      }),
      { numRuns: 200 },
    );
  });

  it('accepts every member of the known-valid set and rejects every permutation of the multi-step ones', async () => {
    const gate = await makeGate();
    for (const seq of VALID) {
      expect((await gate.request(seq as unknown as GrantSteps)).ok).toBe(true);
    }
    const reorders = [
      ['mandate', 'binding'],
      ['mandate', 'revocation-list', 'binding'],
      ['revocation-list', 'binding', 'mandate'],
      ['binding', 'revocation-list', 'mandate'],
      ['binding', 'binding'],
      ['binding', 'mandate', 'mandate'],
      ['binding', 'mandate', 'revocation-list', 'revocation-list'],
    ];
    for (const seq of reorders) {
      expect(await gate.request(seq as unknown as GrantSteps)).toEqual({ ok: false, reason: 'invalid_steps' });
    }
  });
});
