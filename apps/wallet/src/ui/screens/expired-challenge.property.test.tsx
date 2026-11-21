import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApprovalLink } from '@trick-or-trust/guard/wire';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { approveChallenge, receiveChallenge } from '../../flows/challenge.js';
import type { SigningDeps } from '../../flows/deps.js';
import { runSetup } from '../../flows/setup.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import { createWebAuthnDouble, deterministicPrf, type WebAuthnDouble } from '../../testing/webauthn-double.js';
import { createUnlockGate } from '../../unlock/gate.js';
import { GrantLedger } from '../../unlock/grant-ledger.js';
import { addIncomingChallenge, clearIncomingChallenges, listIncomingChallenges } from '../challenge-inbox.js';
import { guardUi, labels } from '../messages.js';
import { Approve } from './Approve.js';
import { Challenges } from './Challenges.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

const RUNS = 100;
const ID = 'A'.repeat(43);
const RELAY = 'https://relay.test';
const T0 = 1_000_000;

/** Under jsdom, TextEncoder bytes fail the global instanceof check. Re-wrapping keeps the assertion check strict. */
function realmSafe(inner: WebAuthnDouble): WebAuthnDouble {
  const wrap = (b: Uint8Array): Uint8Array => new Uint8Array(b);
  const originalGet = inner.get.bind(inner);
  inner.get = async (opts) => {
    const r = await originalGet(opts);
    return { ...r, credentialId: wrap(r.credentialId), clientDataJSON: wrap(r.clientDataJSON), authenticatorData: wrap(r.authenticatorData) };
  };
  return inner;
}

interface Rig {
  services: AppServices;
  store: MemoryKeyStore;
  double: WebAuthnDouble;
  fetchFn: ReturnType<typeof vi.fn>;
  state: { now: number };
}

async function makeRig(): Promise<Rig> {
  const store = new MemoryKeyStore();
  const double = realmSafe(
    createWebAuthnDouble({
      origin: window.location.origin,
      rpId: window.location.hostname,
      prfOutput: deterministicPrf('expired-property'),
    }),
  );
  const state = { now: T0 };
  const clock = (): number => state.now;
  const ledger = new GrantLedger();
  const gate = createUnlockGate({ port: double, store, ledger, clock, origin: window.location.origin });
  const fetchFn = vi.fn(async () => new Response('{}', { status: 202 }));
  const services: AppServices = {
    store,
    ledger,
    gate,
    port: double,
    clock,
    fetch: fetchFn as unknown as typeof fetch,
    config: loadWalletConfig({}),
    refreshHosts: async () => {},
  };
  const setup = await runSetup({
    port: double,
    store,
    clock,
    origin: window.location.origin,
    rpId: window.location.hostname,
  });
  expect(setup).toMatchObject({ ok: true });
  return { services, store, double, fetchFn, state };
}

afterEach(() => {
  cleanup();
  clearIncomingChallenges();
  window.location.hash = '';
});

const arbText = fc.string({ minLength: 1, maxLength: 20 });

describe('Feature: guard, Property 44: The Wallet never signs or posts for an expired challenge', () => {
  // Feature: guard, Property 44
  it('at fetch time: an expired challenge from the Relay is never listed, signed or answered', async () => {
    const rig = await makeRig();
    let counter = 0;
    await fc.assert(
      fc.asyncProperty(arbText, arbText, fc.integer({ min: 0, max: 100_000 }), async (audience, purpose, lateness) => {
        cleanup();
        clearIncomingChallenges();
        rig.state.now = T0;
        rig.fetchFn.mockClear();
        const getsBefore = rig.double.getCalls.length;
        const expiresAt = T0 - lateness; // now >= expiresAt
        rig.fetchFn.mockImplementation(
          async () =>
            new Response(
              JSON.stringify({ challenge: { nonce: `fetch-exp-${counter++}`, audience, purpose, expiresAt: Math.max(1, expiresAt) } }),
              { status: 200 },
            ),
        );
        window.location.hash = new URL(buildApprovalLink('https://wallet.test/', { relay: RELAY, id: ID })).hash;
        render(
          <AppProvider services={rig.services}>
            <Approve />
          </AppProvider>,
        );
        expect((await screen.findByTestId('approve-expired')).textContent).toContain(guardUi.expired);
        expect(listIncomingChallenges()).toHaveLength(0);
        // Only the single GET of the challenge; no POST of a response.
        expect(rig.fetchFn).toHaveBeenCalledTimes(1);
        const init = rig.fetchFn.mock.calls[0]?.[1] as RequestInit | undefined;
        expect(init?.method).toBe('GET');
        expect(rig.double.getCalls.length).toBe(getsBefore);
      }),
      { numRuns: RUNS },
    );
  }, 120_000);

  // Feature: guard, Property 44
  it('at approval time (card still on screen): Approve signs nothing and posts nothing', async () => {
    const rig = await makeRig();
    let counter = 0;
    await fc.assert(
      fc.asyncProperty(
        arbText,
        arbText,
        fc.integer({ min: 1_000, max: 100_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        async (audience, purpose, ttl, lateness) => {
          cleanup();
          clearIncomingChallenges();
          rig.state.now = T0;
          rig.fetchFn.mockClear();
          const nonce = `card-exp-${counter++}`;
          const getsBefore = rig.double.getCalls.length;
          addIncomingChallenge({
            challenge: { nonce, audience, purpose, expiresAt: T0 + ttl },
            relay: { origin: RELAY, id: ID },
          });
          render(
            <AppProvider services={rig.services}>
              <Challenges />
            </AppProvider>,
          );
          await screen.findByTestId('challenge-card');
          // The clock passes expiry before the countdown tick refreshes the card, then Approve is pressed.
          rig.state.now = T0 + ttl + lateness;
          const button = screen.getByRole('button', { name: labels.approve }) as HTMLButtonElement;
          if (!button.disabled) fireEvent.click(button);
          await waitFor(async () => expect((await rig.store.getChallenge(nonce))?.state).toBe('expired'));
          expect(rig.fetchFn).not.toHaveBeenCalled();
          expect(rig.double.getCalls.length).toBe(getsBefore);
          expect(screen.queryByTestId('challenge-response')).toBeNull();
        },
      ),
      { numRuns: RUNS },
    );
  }, 120_000);

  // Feature: guard, Property 44
  it('at approval time (expires while the passkey prompt is open): no response is signed or released', async () => {
    const store = new MemoryKeyStore();
    const port = createWebAuthnDouble({ prfOutput: deterministicPrf('expired-during-unlock') });
    const state = { now: T0 };
    const clock = (): number => state.now;
    await runSetup({
      port,
      store,
      clock,
      origin: 'https://wallet.test',
      rpId: 'wallet.test',
      checkPlatform: async () => ({ ok: true as const }),
    });
    const ledger = new GrantLedger();
    const realGate = createUnlockGate({ port, store, ledger, clock, origin: 'https://wallet.test' });
    let expireDuringPrompt = 0;
    const gate: SigningDeps['gate'] = {
      ...realGate,
      request: async (...args: Parameters<typeof realGate.request>) => {
        state.now += expireDuringPrompt;
        return realGate.request(...args);
      },
    };
    const deps: SigningDeps = { gate, ledger, store, clock };
    let counter = 0;
    await fc.assert(
      fc.asyncProperty(
        arbText,
        arbText,
        fc.integer({ min: 1_000, max: 100_000 }),
        fc.integer({ min: 0, max: 50_000 }),
        async (audience, purpose, ttl, lateness) => {
          state.now = T0;
          expireDuringPrompt = 0;
          const nonce = `unlock-exp-${counter++}`;
          const received = await receiveChallenge({ nonce, audience, purpose, expiresAt: T0 + ttl }, deps);
          expect(received.ok).toBe(true);
          if (!received.ok) return;
          expireDuringPrompt = ttl + lateness; // the clock reaches expiresAt while the prompt is open
          const res = await approveChallenge(received.value, deps);
          expect(res.ok).toBe(false);
          expect((await store.getChallenge(nonce))?.state).not.toBe('approved');
        },
      ),
      { numRuns: RUNS },
    );
  }, 120_000);
});
