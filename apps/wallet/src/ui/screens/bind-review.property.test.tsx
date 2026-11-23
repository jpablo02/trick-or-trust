import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { encodeBindPayload } from '@trick-or-trust/guard/wire';
import { ownerFingerprint } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import type { OwnerKeyRecord } from '../../store/types.js';
import { generateTestKey } from '../../testing/keys.js';
import { bindScreen, guardUi } from '../messages.js';
import { clearPendingBind } from '../pending-bind.js';
import { Bind } from './Bind.js';

// Feature: wallet-approval-flow-ux, Property 20: The shown agent fingerprint comes from the agent DID in the Bind_Text
// **Validates: Requirements 10.3, 10.7, 10.8, 10.9, 10.10, 16.8, 16.22, 16.23**

const ISSUER = 'https://registry.example';
const RELAY = 'https://relay.example';
const NOW = Date.UTC(2026, 5, 1);
const OFFER_ID = 'A'.repeat(43);
const RUNS = 25;

const b64url = (s: string): string => Buffer.from(s, 'utf8').toString('base64url');

/** A syntactically valid did:jwk for an EC P-256 public key with arbitrary coordinates. */
const validDidJwk = fc
  .tuple(fc.uint8Array({ minLength: 32, maxLength: 32 }), fc.uint8Array({ minLength: 32, maxLength: 32 }))
  .map(([x, y]) =>
    `did:jwk:${b64url(JSON.stringify({ kty: 'EC', crv: 'P-256', x: Buffer.from(x).toString('base64url'), y: Buffer.from(y).toString('base64url') }))}`,
  );

const invalidDidJwk = fc.oneof(
  fc.constant('did:jwk:!!!'),
  fc.string({ minLength: 1, maxLength: 20 }).map((s) => `did:jwk:${b64url(`not json ${s}`)}`),
  fc.constantFrom(`did:jwk:${b64url('{}')}`, `did:jwk:${b64url('[1]')}`),
);

async function mount(): Promise<{ ownerDid: string }> {
  const store = new MemoryKeyStore();
  const owner = await generateTestKey();
  store.getOwner = async () => ({ mode: 'prf', did: owner.did, createdAt: NOW }) as unknown as OwnerKeyRecord;
  await store.setHosts([RELAY]);
  await store.replacePerson(ISSUER, { id: 'p1', issuer: ISSUER, name: 'Ada', expiresAt: NOW + 86_400_000, token: 't' });
  const key = await generateTestKey();
  const services: AppServices = {
    store,
    ledger: {} as AppServices['ledger'],
    gate: {} as AppServices['gate'],
    port: {} as AppServices['port'],
    clock: () => NOW,
    fetch: (() => Promise.reject(new Error('no network'))) as unknown as typeof fetch,
    config: loadWalletConfig({ VITE_REGISTRY_ORIGIN: ISSUER, VITE_REGISTRY_DID: key.did }),
    refreshHosts: async () => undefined,
  };
  render(
    <AppProvider services={services}>
      <Bind />
    </AppProvider>,
  );
  return { ownerDid: owner.did };
}

async function submit(did: string): Promise<void> {
  const text = encodeBindPayload({ did, relay: RELAY, id: OFFER_ID });
  fireEvent.change(await screen.findByLabelText(bindScreen.agentField), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: bindScreen.next }));
}

afterEach(() => {
  cleanup();
  clearPendingBind();
});

describe('Property 20: agent fingerprint comes from the Bind_Text agent DID', () => {
  it('shows ownerFingerprint(agent did), separate from the owner fingerprint, plus the check line', async () => {
    await fc.assert(
      fc.asyncProperty(validDidJwk, async (did) => {
        const { ownerDid } = await mount();
        try {
          await submit(did);
          const review = await screen.findByTestId('bind-confirm');
          const expected = await ownerFingerprint(did as never);
          const ownerFp = await ownerFingerprint(ownerDid as never);
          expect(expected.ok && ownerFp.ok).toBe(true);
          if (!expected.ok || !ownerFp.ok) return;
          expect(screen.getByTestId('bind-agent-fingerprint').textContent).toBe(expected.value);
          expect(screen.getByTestId('bind-fingerprint').textContent).toBe(ownerFp.value);
          expect(review.textContent).toContain(bindScreen.agentFingerprint);
          expect(review.textContent).toContain(bindScreen.checkAgentFingerprint);
        } finally {
          cleanup();
        }
      }),
      { numRuns: RUNS },
    );
  }, 120_000);

  it('shows the not-valid message and no review for an invalid agent did:jwk', async () => {
    await fc.assert(
      fc.asyncProperty(invalidDidJwk, async (did) => {
        await mount();
        try {
          await submit(did);
          expect((await screen.findByRole('alert')).textContent).toBe(guardUi.qrNotValid);
          expect(screen.queryByTestId('bind-confirm')).toBeNull();
          expect(screen.queryByTestId('bind-agent-fingerprint')).toBeNull();
        } finally {
          cleanup();
        }
      }),
      { numRuns: RUNS },
    );
  }, 120_000);
});
