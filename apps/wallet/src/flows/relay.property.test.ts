import { describe, it } from 'vitest';
import fc from 'fast-check';
import { fetchRelayChallenge, postRelayResponse } from './relay.js';

const ORIGIN = 'https://relay.example.com';
const ID = 'A'.repeat(43);
const CHALLENGE = { nonce: 'n1', audience: 'did:jwk:abc', purpose: 'Write File x', expiresAt: 1_900_000_000_000 };

// Response statuses must be 200..599 (the Response constructor rejects others); 204/205/304 forbid a body.
const status = fc.integer({ min: 200, max: 599 }).filter((s) => ![204, 205, 304].includes(s));

const stub =
  (s: number, body: string | null): typeof fetch =>
  async () =>
    new Response(s === 204 || s === 205 || s === 304 ? null : body, { status: s });

describe('relay transport properties', () => {
  // Feature: wallet-approval-flow-ux, Property 11: Relay status maps to the right error code
  // **Validates: Requirements 5.1, 5.3, 5.5, 5.6, 16.7**
  it('Property 11: fetchRelayChallenge maps status to not_found/rejected/success', async () => {
    await fc.assert(
      fc.asyncProperty(status, async (s) => {
        const r = await fetchRelayChallenge(stub(s, JSON.stringify({ challenge: CHALLENGE })), ORIGIN, ID);
        if (s === 200) return r.ok && r.value.nonce === CHALLENGE.nonce;
        if (s === 404) return !r.ok && r.error.code === 'not_found';
        return !r.ok && r.error.code === 'rejected';
      }),
      { numRuns: 100 },
    );
  });

  // Feature: wallet-approval-flow-ux, Property 11: Relay status maps to the right error code
  // **Validates: Requirements 5.1, 5.3, 5.5, 5.6, 16.7**
  it('Property 11: postRelayResponse maps status to success/not_found/server_error/rejected', async () => {
    await fc.assert(
      fc.asyncProperty(status, async (s) => {
        const r = await postRelayResponse(stub(s, null), ORIGIN, ID, { jws: 'a.b.c' } as never);
        if (s === 202) return r.ok;
        if (r.ok) return false;
        if (s === 404) return r.error.code === 'not_found';
        if (s >= 500) return r.error.code === 'server_error';
        return r.error.code === 'rejected';
      }),
      { numRuns: 100 },
    );
  });

  // Feature: wallet-approval-flow-ux, Property 11: Relay status maps to the right error code
  // **Validates: Requirements 5.1, 5.3, 5.5, 5.6, 16.7**
  it('Property 11: not_found is returned for no status other than 404', async () => {
    await fc.assert(
      fc.asyncProperty(status, async (s) => {
        const g = await fetchRelayChallenge(stub(s, '{}'), ORIGIN, ID);
        const p = await postRelayResponse(stub(s, null), ORIGIN, ID, { jws: 'a.b.c' } as never);
        const gNotFound = !g.ok && g.error.code === 'not_found';
        const pNotFound = !p.ok && p.error.code === 'not_found';
        return gNotFound === (s === 404) && pNotFound === (s === 404);
      }),
      { numRuns: 100 },
    );
  });
});
