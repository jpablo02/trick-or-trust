import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { MemoryKeyStore } from '../store/memory-store.js';
import { createUnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { createWebAuthnDouble, deterministicPrf } from '../testing/webauthn-double.js';
import { approveChallenge, denyChallenge, receiveChallenge } from './challenge.js';
import type { SigningDeps } from './deps.js';
import { runSetup } from './setup.js';

const T0 = 1_000_000;
const RUNS = 100;

async function setup() {
  const store = new MemoryKeyStore();
  const port = createWebAuthnDouble({ prfOutput: deterministicPrf('p8') });
  const state = { now: T0 };
  const clock = () => state.now;
  await runSetup({
    port,
    store,
    clock,
    origin: 'https://wallet.test',
    rpId: 'wallet.test',
    checkPlatform: async () => ({ ok: true as const }),
  });
  const ledger = new GrantLedger();
  const gate = createUnlockGate({ port, store, ledger, clock, origin: 'https://wallet.test' });
  const deps: SigningDeps = { gate, ledger, store, clock };
  return { deps, store, state };
}

const arbText = fc.string({ minLength: 1, maxLength: 20 });

describe('Feature: wallet, Property 8: Expired or used challenges are never signed', () => {
  it('an expired challenge is rejected, never reaches the gate and is not approved', async () => {
    const { deps, store, state } = await setup();
    let counter = 0;
    await fc.assert(
      fc.asyncProperty(
        arbText,
        arbText,
        fc.integer({ min: 1, max: 100_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        async (audience, purpose, ttl, lateness) => {
          state.now = T0;
          const nonce = `exp-${counter++}`;
          const received = await receiveChallenge({ nonce, audience, purpose, expiresAt: T0 + ttl }, deps);
          expect(received.ok).toBe(true);
          if (!received.ok) return;
          state.now = T0 + ttl + lateness; // now >= expiresAt
          const spy = vi.spyOn(deps.gate, 'request');
          const res = await approveChallenge(received.value, deps);
          expect(res.ok).toBe(false);
          if (!res.ok) expect(res.error.code).toBe('expired');
          expect(spy).not.toHaveBeenCalled();
          spy.mockRestore();
          expect((await store.getChallenge(nonce))?.state).not.toBe('approved');
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('an already decided nonce is rejected, never reaches the gate and yields no response', async () => {
    const { deps, store, state } = await setup();
    let counter = 0;
    await fc.assert(
      fc.asyncProperty(
        arbText,
        arbText,
        fc.constantFrom('approve', 'deny'),
        async (audience, purpose, firstDecision) => {
          state.now = T0;
          const nonce = `used-${counter++}`;
          const raw = { nonce, audience, purpose, expiresAt: T0 + 60_000 };
          const received = await receiveChallenge(raw, deps);
          expect(received.ok).toBe(true);
          if (!received.ok) return;
          if (firstDecision === 'approve') {
            const first = await approveChallenge(received.value, deps);
            expect(first.ok).toBe(true);
          } else {
            await denyChallenge(received.value, deps);
          }
          const activityBefore = (await store.listActivity()).length;
          const spy = vi.spyOn(deps.gate, 'request');
          const again = await approveChallenge(received.value, deps);
          expect(again.ok).toBe(false);
          if (!again.ok) expect(again.error.code).toBe('already_decided');
          expect(spy).not.toHaveBeenCalled();
          spy.mockRestore();
          // Re-receiving a decided nonce is also rejected.
          const reReceived = await receiveChallenge(raw, deps);
          expect(!reReceived.ok && reReceived.error.code).toBe('already_decided');
          expect((await store.listActivity()).length).toBe(activityBefore);
        },
      ),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: wallet-approval-flow-ux, Property 17: A Challenge is decided at most once', () => {
  /**
   * **Validates: Requirements 3.4, 14.1**
   */
  it('records one outcome; every later action fails and yields no signed response', async () => {
    const { deps, store, state } = await setup();
    let counter = 0;
    await fc.assert(
      fc.asyncProperty(
        arbText,
        arbText,
        fc.array(fc.constantFrom('approve', 'deny'), { minLength: 1, maxLength: 6 }),
        async (audience, purpose, actions) => {
          state.now = T0;
          const nonce = `once-${counter++}`;
          const received = await receiveChallenge({ nonce, audience, purpose, expiresAt: T0 + 60_000 }, deps);
          expect(received.ok).toBe(true);
          if (!received.ok) return;
          let successes = 0;
          let firstOutcome: string | undefined;
          for (const [i, action] of actions.entries()) {
            if (action === 'approve') {
              const res = await approveChallenge(received.value, deps);
              if (i === 0) {
                expect(res.ok).toBe(true);
                firstOutcome = 'approved';
              }
              if (res.ok) successes++;
              else expect(res.error.code).toBe('already_decided');
            } else {
              const res = await denyChallenge(received.value, deps);
              if (i === 0) {
                expect(res.recorded).toBe('recorded');
                firstOutcome = 'denied';
                successes++;
              } else {
                expect(res.recorded).toBe('not_pending');
                expect(res.decline).toBeUndefined();
              }
            }
          }
          expect(successes).toBe(1);
          expect((await store.getChallenge(nonce))?.state).toBe(firstOutcome);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
