import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { jwkToDid } from './did.js';
import { createPersonPresentation, issuePersonCredential, verifyPersonPresentation } from './person.js';
import { emptyRevocationList } from './revocation.js';
import { presentCredential } from './sdjwt.js';
import { RUNS } from './testing/config.js';
import { arbClaims, arbKeyPair, initKeyPool, keyPool } from './testing/arbitraries.js';

const ISSUER = 'https://registry.example';

function ownerDidOf(index: number): string {
  const did = jwkToDid(keyPool()[index % keyPool().length]!.publicJwk);
  if (!did.ok) throw new Error('did');
  return did.value;
}

/** Splits an SD-JWT presentation into its disclosures and the trailing key-binding segment. */
function parts(presentation: string): { disclosureNames: string[]; trailing: string } {
  const segments = presentation.split('~');
  const trailing = segments[segments.length - 1] ?? '';
  const disclosureNames = segments.slice(1, -1).map((d) => {
    const decoded = JSON.parse(Buffer.from(d, 'base64url').toString('utf8')) as unknown[];
    return String(decoded[1]);
  });
  return { disclosureNames, trailing };
}

describe('person credential properties', () => {
  beforeAll(async () => {
    await initKeyPool();
  });

  // Feature: seal, Property 3: Person credential issuance validates expiry and assigns unique ids
  // **Validates: Requirements 3.2, 3.5**
  it('Property 3: rejects expiry not after the clock and assigns distinct ids', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbKeyPair,
        arbKeyPair,
        arbClaims,
        fc.integer({ min: 1_700_000_000_000, max: 2_000_000_000_000 }),
        fc.integer({ min: 0, max: 365 * 86_400_000 }),
        fc.integer({ min: 2, max: 5 }),
        async (registry, owner, claims, now, delta, count) => {
          const ownerDid = jwkToDid(owner.publicJwk);
          if (!ownerDid.ok) throw new Error('did');
          const ctx = { clock: () => now };
          const base = { registryKey: registry.privateJwk, ownerDid: ownerDid.value, claims };

          // Expiry at or before the clock is always invalid_expiry.
          const past = await issuePersonCredential({ ...base, expiresAt: now - delta }, ctx);
          expect(past).toEqual({ ok: false, reason: 'invalid_expiry' });

          // Any later expiry succeeds, and N credentials have N distinct ids.
          const ids = new Set<string>();
          for (let i = 0; i < count; i++) {
            const issued = await issuePersonCredential({ ...base, expiresAt: now + 1000 + delta }, ctx);
            expect(issued.ok).toBe(true);
            if (issued.ok) ids.add(issued.value.id);
          }
          expect(ids.size).toBe(count);
        },
      ),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 4: Selective disclosure reveals only what was chosen (person presentation part)
  // **Validates: Requirements 3.4, 3.6**
  it('Property 4: person presentation discloses exactly name and carries no KB-JWT', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbClaims, fc.nat(1000), async (registry, claims, ownerIndex) => {
        const now = 1_800_000_000_000;
        const ctx = { clock: () => now };
        const issued = await issuePersonCredential(
          {
            registryKey: registry.privateJwk,
            ownerDid: ownerDidOf(ownerIndex),
            claims,
            expiresAt: now + 3_600_000,
            registryIssuer: ISSUER,
          },
          ctx,
        );
        expect(issued.ok).toBe(true);
        if (!issued.ok) return;

        const pres = await createPersonPresentation({ credential: issued.value.credential });
        expect(pres.ok).toBe(true);
        if (!pres.ok) return;

        // Structure: exactly one disclosure (name), nothing after the last "~" (no KB-JWT).
        const { disclosureNames, trailing } = parts(pres.value.presentation);
        expect(disclosureNames).toEqual(['name']);
        expect(trailing).toBe('');

        // Verification exposes exactly the name claim.
        const verified = await verifyPersonPresentation(
          {
            presentation: pres.value.presentation,
            registryKey: registry.publicJwk,
            registryIssuer: ISSUER,
            revocations: emptyRevocationList(),
          },
          ctx,
        );
        expect(verified.ok).toBe(true);
        if (verified.ok) expect(verified.value.disclosed).toEqual({ name: claims.name });
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 4: Selective disclosure reveals only what was chosen (empty disclosure part)
  // **Validates: Requirements 3.4, 3.6**
  it('Property 4: a presentation with no disclosures omits every claim', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbClaims, async (registry, claims) => {
        const now = 1_800_000_000_000;
        const issued = await issuePersonCredential(
          { registryKey: registry.privateJwk, ownerDid: ownerDidOf(0), claims, expiresAt: now + 3_600_000 },
          { clock: () => now },
        );
        expect(issued.ok).toBe(true);
        if (!issued.ok) return;
        const empty = await presentCredential({ credential: issued.value.credential, disclose: [] });
        expect(empty.ok).toBe(true);
        if (!empty.ok) return;
        const { disclosureNames, trailing } = parts(empty.value);
        expect(disclosureNames).toEqual([]);
        expect(trailing).toBe('');
        // The decoded payload never carries the name value in clear.
        const payload = Buffer.from(empty.value.split('.')[1] ?? '', 'base64url').toString('utf8');
        expect(JSON.parse(payload)).not.toHaveProperty('name');
      }),
      { numRuns: RUNS },
    );
  });
});
