import fc from 'fast-check';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { issueBinding, verifyBinding } from './binding.js';
import { jwkToDid } from './did.js';
import { issueMandate, verifyMandate } from './mandate.js';
import { createPersonPresentation, issuePersonCredential, verifyPersonPresentation } from './person.js';
import { emptyRevocationList } from './revocation.js';
import { arbClaims, arbKeyPair, arbLimits, initKeyPool } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';

// Browsers have no Buffer global. Valid tokens must still verify. Requirements 1.2, 2.2.
// Tokens are issued with Buffer present; only verification runs with Buffer stubbed away.

const didOf = (jwk: Parameters<typeof jwkToDid>[0]): string => {
  const did = jwkToDid(jwk);
  if (!did.ok) throw new Error('did');
  return did.value;
};

describe('Buffer-less verification', () => {
  beforeAll(async () => {
    await initKeyPool();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // **Validates: Requirements 1.2, 2.2**
  it('verifyBinding, verifyMandate and verifyPerson accept valid tokens without Buffer', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbKeyPair,
        arbKeyPair,
        arbKeyPair,
        arbClaims,
        arbLimits,
        fc.integer({ min: 1_700_000_000, max: 2_000_000_000 }),
        async (registry, owner, agent, claims, limits, nowSeconds) => {
          const now = nowSeconds * 1000;
          const ctx = { clock: () => now };
          const expiresAt = now + 3_600_000;
          const revocations = emptyRevocationList();

          const binding = await issueBinding(
            { ownerKey: owner.privateJwk, agentDid: didOf(agent.publicJwk), expiresAt },
            ctx,
          );
          const mandate = await issueMandate(
            { ownerKey: owner.privateJwk, agentDid: didOf(agent.publicJwk), limits: { ...limits, notAfter: Math.max(limits.notAfter, expiresAt) }, expiresAt },
            ctx,
          );
          const person = await issuePersonCredential(
            { registryKey: registry.privateJwk, ownerDid: didOf(owner.publicJwk), claims, expiresAt, registryIssuer: 'https://registry.example' },
            ctx,
          );
          if (!binding.ok || !mandate.ok || !person.ok) throw new Error('setup');
          const presented = await createPersonPresentation({ credential: person.value.credential });
          if (!presented.ok) throw new Error('setup presentation');

          vi.stubGlobal('Buffer', undefined);
          let results;
          try {
            results = {
              binding: await verifyBinding({ credential: binding.value.credential, revocations }, ctx),
              mandate: await verifyMandate({ credential: mandate.value.credential, revocations }, ctx),
              person: await verifyPersonPresentation(
                { presentation: presented.value.presentation, registryKey: registry.publicJwk, registryIssuer: 'https://registry.example', revocations },
                ctx,
              ),
            };
          } finally {
            vi.unstubAllGlobals();
          }
          expect(results.binding.ok, `binding: ${JSON.stringify(results.binding)}`).toBe(true);
          expect(results.mandate.ok, `mandate: ${JSON.stringify(results.mandate)}`).toBe(true);
          expect(results.person.ok, `person: ${JSON.stringify(results.person)}`).toBe(true);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
