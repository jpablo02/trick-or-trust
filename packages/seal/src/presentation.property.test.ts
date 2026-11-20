import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { jwkToDid } from './did.js';
import { createPresentation, verifyPresentation } from './presentation.js';
import { emptyRevocationList } from './revocation.js';
import { issueCredential } from './sdjwt.js';
import { arbClaims, initKeyPool, keyPool, type KeyPair } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { SpyNonceStore } from './testing/doubles.js';

const DAY_MS = 86_400_000;

const arbScenario = fc.record({
  indexes: fc.shuffledSubarray([0, 1, 2, 3, 4], { minLength: 3, maxLength: 3 }),
  nowSeconds: fc.integer({ min: 1_700_000_000, max: 2_000_000_000 }),
  claims: arbClaims,
  mask: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
  audience: fc.stringMatching(/^[a-z]{3,16}$/),
  nonce: fc.stringMatching(/^[A-Za-z0-9_-]{8,40}$/),
});
type Scenario = {
  indexes: number[];
  nowSeconds: number;
  claims: Record<string, unknown>;
  mask: boolean[];
  audience: string;
  nonce: string;
};

interface Fixture {
  now: number;
  owner: KeyPair;
  agent: KeyPair;
  other: KeyPair;
  credential: string;
  names: string[];
  chosen: string[];
  omitted: string[];
}

async function fixture(s: Scenario): Promise<Fixture> {
  const pool = keyPool();
  const [owner, agent, other] = s.indexes.map((i: number) => pool[i] as KeyPair) as [KeyPair, KeyPair, KeyPair];
  const ownerDid = jwkToDid(owner.publicJwk);
  const agentDid = jwkToDid(agent.publicJwk);
  if (!ownerDid.ok || !agentDid.ok) throw new Error('did');
  const now = s.nowSeconds * 1000;
  const names = Object.keys(s.claims);
  const issued = await issueCredential({
    issuerKey: owner.privateJwk,
    vct: 'urn:trickortrust:binding:1',
    iss: ownerDid.value,
    sub: agentDid.value,
    issuedAt: now - DAY_MS,
    expiresAt: now + 2 * DAY_MS,
    cnf: agent.publicJwk,
    claims: s.claims,
    disclosable: names,
  });
  const chosen = names.filter((_, i) => s.mask[i % s.mask.length]);
  const omitted = names.filter((n) => !chosen.includes(n));
  return { now, owner, agent, other, credential: issued.credential, names, chosen, omitted };
}

const create = (f: Fixture, s: Scenario, over: { claims?: string[]; holder?: KeyPair; at?: number } = {}) =>
  createPresentation(
    {
      holderKey: (over.holder ?? f.agent).privateJwk,
      credential: f.credential,
      claims: over.claims ?? f.chosen,
      nonce: s.nonce,
      audience: s.audience,
    },
    { clock: () => over.at ?? f.now },
  );

const verify = (
  presentation: string,
  s: Scenario,
  store: SpyNonceStore,
  at: number,
  over: { audience?: string; nonce?: string } = {},
) =>
  verifyPresentation(
    {
      presentation,
      expectedAudience: over.audience ?? s.audience,
      expectedNonce: over.nonce ?? s.nonce,
      revocations: emptyRevocationList(),
    },
    { clock: () => at, nonceStore: store },
  );

async function mustCreate(f: Fixture, s: Scenario, over: Parameters<typeof create>[2] = {}): Promise<string> {
  const p = await create(f, s, over);
  if (!p.ok) throw new Error(`create failed: ${p.reason}`);
  return p.value.presentation;
}

describe('presentation properties', () => {
  beforeAll(async () => {
    await initKeyPool();
  });

  // Feature: seal, Property 4: Selective disclosure reveals only what was chosen
  // **Validates: Requirements 8.1, 8.3, 12.1**
  it('Property 4: verification exposes exactly the chosen claims and none of the omitted ones', async () => {
    await fc.assert(
      fc.asyncProperty(arbScenario, async (s) => {
        const f = await fixture(s);
        const presentation = await mustCreate(f, s);
        const out = await verify(presentation, s, new SpyNonceStore(), f.now);
        expect(out.ok).toBe(true);
        if (!out.ok) return;
        for (const name of f.chosen) expect(out.value.claims[name]).toEqual(s.claims[name]);
        for (const name of f.omitted) expect(name in out.value.claims).toBe(false);
        // One disclosure per chosen claim, between the issuer JWT and the KB-JWT.
        expect(presentation.split('~').length - 2).toBe(f.chosen.length);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 4: Selective disclosure reveals only what was chosen (claim_not_found)
  // **Validates: Requirements 8.2, 8.3**
  it('Property 4: an unknown claim name yields claim_not_found with no partial output', async () => {
    await fc.assert(
      fc.asyncProperty(arbScenario, fc.stringMatching(/^[a-z]{3,10}$/), async (s, suffix) => {
        const f = await fixture(s);
        const unknown = `missing_${suffix}`;
        const claims = [...f.chosen, unknown];
        expect(await create(f, s, { claims })).toEqual({ ok: false, reason: 'claim_not_found' });
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 11: A nonce is single-use (presentation)
  // **Validates: Requirements 8.7, 12.4**
  it('Property 11: a second verification with the same nonce and store is nonce_reused', async () => {
    await fc.assert(
      fc.asyncProperty(arbScenario, async (s) => {
        const f = await fixture(s);
        const presentation = await mustCreate(f, s);
        const store = new SpyNonceStore();
        expect((await verify(presentation, s, store, f.now)).ok).toBe(true);
        expect(await verify(presentation, s, store, f.now)).toEqual({ ok: false, reason: 'nonce_reused' });
        expect(store.consumed).toEqual([s.nonce]);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 12: Failed presentation checks never consume the nonce
  // **Validates: Requirements 8.4, 8.5, 8.6, 8.8, 8.9, 8.10**
  it('Property 12: audience, nonce, key binding and iat failures leave the store untouched', async () => {
    const arbFailure = fc.constantFrom(
      'audience_mismatch',
      'nonce_mismatch',
      'key_binding_missing',
      'key_binding_mismatch',
      'expired_old',
      'expired_future',
    );
    await fc.assert(
      fc.asyncProperty(arbScenario, arbFailure, fc.integer({ min: 1, max: 3600 }), async (s, failure, extra) => {
        const f = await fixture(s);
        const store = new SpyNonceStore();
        let presentation = await mustCreate(f, s);
        let at = f.now;
        let over: { audience?: string; nonce?: string } = {};
        let reason: string = failure;
        switch (failure) {
          case 'audience_mismatch': over = { audience: `${s.audience}x` }; break;
          case 'nonce_mismatch': over = { nonce: `${s.nonce}x` }; break;
          case 'key_binding_missing':
            presentation = presentation.slice(0, presentation.lastIndexOf('~') + 1);
            break;
          case 'key_binding_mismatch': presentation = await mustCreate(f, s, { holder: f.other }); break;
          case 'expired_old': at = f.now + 300_000 + extra * 1000; reason = 'expired'; break;
          case 'expired_future': at = f.now - 60_000 - extra * 1000; reason = 'expired'; break;
        }
        expect(await verify(presentation, s, store, at, over)).toEqual({ ok: false, reason });
        expect(store.untouched).toBe(true);

        // The same nonce still verifies a corrected presentation.
        const fixed = await mustCreate(f, s, { at });
        expect((await verify(fixed, s, store, at)).ok).toBe(true);
        expect(store.consumed).toEqual([s.nonce]);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 12: iat window boundaries (300 s past, 60 s future)
  // **Validates: Requirements 8.8**
  it('Property 12: iat exactly 300 s old or 60 s ahead is accepted', async () => {
    await fc.assert(
      fc.asyncProperty(arbScenario, fc.constantFrom(300_000, -60_000), async (s, delta) => {
        const f = await fixture(s);
        const presentation = await mustCreate(f, s);
        const store = new SpyNonceStore();
        expect((await verify(presentation, s, store, f.now + delta)).ok).toBe(true);
        expect(store.consumed).toEqual([s.nonce]);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 13: Key binding rejects any other signer
  // **Validates: Requirements 8.4, 12.1**
  it('Property 13: a KB-JWT signed by another key is key_binding_mismatch with no claims', async () => {
    await fc.assert(
      fc.asyncProperty(arbScenario, async (s) => {
        const f = await fixture(s);
        const presentation = await mustCreate(f, s, { holder: f.other });
        const store = new SpyNonceStore();
        const out = await verify(presentation, s, store, f.now);
        expect(out).toEqual({ ok: false, reason: 'key_binding_mismatch' });
        expect(store.untouched).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });
});
