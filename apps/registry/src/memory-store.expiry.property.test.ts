import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { InMemoryStore } from './memory-store.js';
import { ACCESS_TTL_MS, NONCE_TTL_MS, PRE_AUTH_TTL_MS, STATE_TTL_MS } from './constants.js';

// Feature: registry, Property 8: Entries expire exactly at their lifetime
// **Validates: Requirements 3.3, 5.3, 5.6, 6.4, 10.4, 12.2**

const id = fc.string({ minLength: 1, maxLength: 24 });
const start = fc.integer({ min: 0, max: 2_000_000_000_000 });

/** Elapsed time concentrated around the lifetime boundary, plus arbitrary values. */
const elapsedFor = (ttl: number) =>
  fc.oneof(
    fc.integer({ min: 0, max: ttl * 2 }),
    fc.integer({ min: -2, max: 2 }).map((d) => ttl + d),
  );

function setup(t0: number) {
  let now = t0;
  const store = new InMemoryStore(() => now, { maxEntries: 100, maxNonces: 100 });
  return { store, advance: (t: number) => void (now = t0 + t) };
}

describe('Property 8: Entries expire exactly at their lifetime', () => {
  it('Pre_Authorized_Code is redeemable iff t < lifetime', async () => {
    await fc.assert(
      fc.asyncProperty(id, id, start, elapsedFor(PRE_AUTH_TTL_MS), async (code, sid, t0, t) => {
        const { store, advance } = setup(t0);
        await store.putPreAuthCode({ code, sid, name: 'n', expiresAt: t0 + PRE_AUTH_TTL_MS });
        advance(t);
        const got = await store.consumePreAuthCode(code);
        expect(got !== undefined).toBe(t < PRE_AUTH_TTL_MS);
      }),
      { numRuns: 100 },
    );
  });

  it('Access_Token is usable iff t < lifetime', async () => {
    await fc.assert(
      fc.asyncProperty(id, start, elapsedFor(ACCESS_TTL_MS), fc.boolean(), async (token, t0, t, viaConsume) => {
        const { store, advance } = setup(t0);
        await store.putAccessGrant({ token, name: 'n', expiresAt: t0 + ACCESS_TTL_MS });
        advance(t);
        const usable = t < ACCESS_TTL_MS;
        if (viaConsume) expect(await store.consumeAccessGrant(token)).toBe(usable);
        else expect((await store.getAccessGrant(token)) !== undefined).toBe(usable);
      }),
      { numRuns: 100 },
    );
  });

  it('C_Nonce is accepted iff t < lifetime', async () => {
    await fc.assert(
      fc.asyncProperty(id, start, elapsedFor(NONCE_TTL_MS), async (nonce, t0, t) => {
        const { store, advance } = setup(t0);
        await store.putNonce({ nonce, expiresAt: t0 + NONCE_TTL_MS });
        advance(t);
        expect(await store.consumeNonce(nonce)).toBe(t < NONCE_TTL_MS);
      }),
      { numRuns: 100 },
    );
  });

  it('OAuth state is accepted iff t < lifetime', async () => {
    await fc.assert(
      fc.asyncProperty(id, id, start, elapsedFor(STATE_TTL_MS), async (state, sid, t0, t) => {
        const { store, advance } = setup(t0);
        await store.putOAuthState({ state, sid, expiresAt: t0 + STATE_TTL_MS });
        advance(t);
        expect(await store.consumeOAuthState(state, sid)).toBe(t < STATE_TTL_MS);
      }),
      { numRuns: 100 },
    );
  });
});
