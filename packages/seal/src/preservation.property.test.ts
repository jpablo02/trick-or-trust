// Preservation tests (seal-browser-compat, Property 2). They pin the Node.js 22 behaviour of the Seal
// and must pass both before and after the browser-compat fix. `node:crypto` is used here, in tests only,
// as an independent reference implementation.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { base64url } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { issueBinding, verifyBinding } from './binding.js';
import { createChallenge } from './challenge.js';
import { authorize } from './limits.js';
import { issueMandate, verifyMandate } from './mandate.js';
import { InMemoryNonceStore } from './nonce-store.js';
import { createPersonPresentation, issuePersonCredential, verifyPersonPresentation } from './person.js';
import { createPresentation, verifyPresentation } from './presentation.js';
import { emptyRevocationList, revoke } from './revocation.js';
import { newCredentialId } from './sdjwt.js';
import { jwkToDid } from './did.js';
import { arbActionRequest, arbClaims, arbKeyPair, arbLimits, initKeyPool } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import type { PrivateJwk, PublicJwk, RevocationList } from './types.js';

// ---- fixtures captured from the unfixed (node:crypto + Buffer) implementation ----

interface Fixture {
  NOW: number;
  NONCE: string;
  AUD: string;
  REG_ISS: string;
  keys: Record<'registry' | 'owner' | 'agent', { priv: PrivateJwk; pub: PublicJwk; did: string }>;
  limits: { action: string; counterparty: string; maxDurationMinutes: number; notBefore: number; notAfter: number };
  binding: { credential: string; id: string };
  mandate: { credential: string; id: string };
  person: { credential: string; id: string };
  personPresentation: string;
  agentPresentation: string;
  sdHash: string;
  expected: {
    results: Record<'binding' | 'mandate' | 'person' | 'presentation', unknown>;
    malformed: Record<string, Record<'binding' | 'mandate' | 'person' | 'presentation', unknown>>;
  };
}

// The private JWKs in this fixture are throwaway test keys: fixed vectors for the Node and browser
// equivalence tests, never used anywhere else. See testing/fixtures/README.md.
const fx: Fixture = JSON.parse(
  readFileSync(new URL('./testing/fixtures/node-baseline.json', import.meta.url), 'utf8'),
) as Fixture;

const NOW = fx.NOW;
const ctxAt = (now: number) => ({ clock: () => now });
const noRevocations = emptyRevocationList();

const verifyBindingAt = (credential: string, now = NOW, revocations: RevocationList | undefined = noRevocations) =>
  verifyBinding({ credential, revocations }, ctxAt(now));
const verifyMandateAt = (credential: string, now = NOW, revocations: RevocationList | undefined = noRevocations) =>
  verifyMandate({ credential, revocations }, ctxAt(now));
const verifyPersonAt = (presentation: string, now = NOW, revocations: RevocationList | undefined = noRevocations) =>
  verifyPersonPresentation(
    { presentation, registryKey: fx.keys.registry.pub, registryIssuer: fx.REG_ISS, revocations },
    ctxAt(now),
  );
const verifyAgentAt = (
  presentation: string,
  store = new InMemoryNonceStore(),
  over: Record<string, unknown> = {},
  now = NOW,
) =>
  verifyPresentation(
    {
      presentation,
      expectedAudience: fx.AUD,
      expectedNonce: fx.NONCE,
      revocations: noRevocations,
      ...over,
    },
    { clock: () => now, nonceStore: store },
  );

const B64URL_UNPADDED = /^[A-Za-z0-9_-]+$/;
const jsonOf = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** Replaces the payload segment of the issuer JWT (first `~` part) of a token. */
function swapPayload(token: string, segment: string): string {
  const parts = token.split('~');
  const jwt = (parts[0] ?? '').split('.');
  jwt[1] = segment;
  parts[0] = jwt.join('.');
  return parts.join('~');
}

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('preservation: captured Node fixtures', () => {
  it('verify with the recorded results (binding, mandate, person, presentation)', async () => {
    expect(jsonOf(await verifyBindingAt(fx.binding.credential))).toEqual(fx.expected.results.binding);
    expect(jsonOf(await verifyMandateAt(fx.mandate.credential))).toEqual(fx.expected.results.mandate);
    expect(jsonOf(await verifyPersonAt(fx.personPresentation))).toEqual(fx.expected.results.person);
    expect(jsonOf(await verifyAgentAt(fx.agentPresentation))).toEqual(fx.expected.results.presentation);
  });

  it('keeps non-ASCII UTF-8 claims intact', async () => {
    const out = await verifyPersonAt(fx.personPresentation);
    expect(out.ok && out.value.disclosed['name']).toBe('Ada Lovelace \u00dc\u2603');
  });

  it('the recorded sd_hash equals SHA-256 over the presented SD-JWT part', () => {
    const lastTilde = fx.agentPresentation.lastIndexOf('~');
    const reference = createHash('sha256').update(fx.agentPresentation.slice(0, lastTilde + 1)).digest('base64url');
    expect(reference).toBe(fx.sdHash);
    const kbPayload = JSON.parse(
      new TextDecoder().decode(base64url.decode(fx.agentPresentation.slice(lastTilde + 1).split('.')[1] as string)),
    ) as Record<string, unknown>;
    expect(kbPayload['sd_hash']).toBe(fx.sdHash);
  });

  it('records the same failure reasons for the fixtures under the usual faults', async () => {
    // expired: exactly at exp, and after
    const bindingExp = ((await verifyBindingAt(fx.binding.credential)) as { value: { exp: number } }).value.exp * 1000;
    expect(await verifyBindingAt(fx.binding.credential, bindingExp)).toEqual({ ok: false, reason: 'expired' });
    // revoked and unreadable revocation list
    const revoked = revoke(emptyRevocationList(), fx.mandate.id);
    if (!revoked.ok) throw new Error('revoke');
    expect(await verifyMandateAt(fx.mandate.credential, NOW, revoked.value)).toEqual({ ok: false, reason: 'revoked' });
    expect(await verifyMandate({ credential: fx.mandate.credential, revocations: undefined }, ctxAt(NOW))).toEqual({
      ok: false,
      reason: 'revocation_unavailable',
    });
    // wrong registry key / issuer
    const wrongKey = await verifyPersonPresentation(
      { presentation: fx.personPresentation, registryKey: fx.keys.agent.pub, registryIssuer: fx.REG_ISS, revocations: noRevocations },
      ctxAt(NOW),
    );
    expect(wrongKey).toEqual({ ok: false, reason: 'invalid_signature' });
    // reused nonce
    const store = new InMemoryNonceStore();
    expect((await verifyAgentAt(fx.agentPresentation, store)).ok).toBe(true);
    expect(await verifyAgentAt(fx.agentPresentation, store)).toEqual({ ok: false, reason: 'nonce_reused' });
  });
});

describe('preservation: malformed payload segments', () => {
  const recorded = fx.expected.malformed;

  it('recorded segment categories yield the recorded results', async () => {
    const segs: Record<string, string> = {
      invalid_b64: '***!!!***',
      invalid_json: base64url.encode(utf8('{not json')),
      array: base64url.encode(utf8('[1,2]')),
      string: base64url.encode(utf8('"x"')),
      null: base64url.encode(utf8('null')),
      number: base64url.encode(utf8('42')),
      nonascii: base64url.encode(utf8('{"name":"\u00dc\u2603\ud83d\udc7b"}')),
      badutf8: base64url.encode(new Uint8Array([0xff, 0xfe, 0x7b, 0x7d])),
      empty: '',
    };
    for (const [name, seg] of Object.entries(segs)) {
      const expected = recorded[name];
      expect(expected, name).toBeDefined();
      expect(jsonOf(await verifyBindingAt(swapPayload(fx.binding.credential, seg))), name).toEqual(expected?.binding);
      expect(jsonOf(await verifyMandateAt(swapPayload(fx.mandate.credential, seg))), name).toEqual(expected?.mandate);
      expect(jsonOf(await verifyPersonAt(swapPayload(fx.personPresentation, seg))), name).toEqual(expected?.person);
      expect(jsonOf(await verifyAgentAt(swapPayload(fx.agentPresentation, seg))), name).toEqual(
        expected?.presentation,
      );
    }
  });

  const arbSegment = fc.oneof(
    fc.string({ maxLength: 60 }),
    fc.uint8Array({ maxLength: 60 }).map((b) => base64url.encode(b)),
    fc.string({ maxLength: 40 }).map((s) => base64url.encode(utf8(s))),
    fc
      .oneof(fc.array(fc.integer()), fc.string(), fc.integer(), fc.constant(null), fc.boolean())
      .map((v) => base64url.encode(utf8(JSON.stringify(v)))),
  );

  it('property: malformed segments never throw and give the recorded reasons', async () => {
    // **Validates: Requirements 3.3, 3.6**
    await fc.assert(
      fc.asyncProperty(arbSegment, async (seg) => {
        const outs = await Promise.all([
          verifyBindingAt(swapPayload(fx.binding.credential, seg)),
          verifyMandateAt(swapPayload(fx.mandate.credential, seg)),
          verifyPersonAt(swapPayload(fx.personPresentation, seg)),
          verifyAgentAt(swapPayload(fx.agentPresentation, seg)),
        ]);
        for (const out of outs.slice(0, 3)) expect(out).toEqual({ ok: false, reason: 'invalid_input' });
        const presentation = outs[3];
        expect(presentation?.ok).toBe(false);
        if (presentation && !presentation.ok) {
          expect(['invalid_input', 'key_binding_mismatch']).toContain(presentation.reason);
        }
      }),
      { numRuns: RUNS },
    );
  });
});

describe('preservation: nonce and credential id shape', () => {
  it('property: nonces keep 16-byte length (22 chars) and the unpadded base64url alphabet', async () => {
    // **Validates: Requirements 3.4**
    const seen = new Set<string>();
    await fc.assert(
      fc.property(
        fc.record({
          audience: fc.string({ minLength: 1, maxLength: 40 }),
          purpose: fc.string({ minLength: 1, maxLength: 40 }),
          lifetimeSeconds: fc.integer({ min: 1, max: 300 }),
          now: fc.integer({ min: 1_600_000_000_000, max: 2_000_000_000_000 }),
        }),
        ({ now, ...args }) => {
          const out = createChallenge(args, ctxAt(now));
          expect(out.ok).toBe(true);
          if (!out.ok) return;
          expect(out.value.nonce).toHaveLength(22);
          expect(out.value.nonce).toMatch(B64URL_UNPADDED);
          expect(base64url.decode(out.value.nonce)).toHaveLength(16);
          expect(out.value.expiresAt).toBe(now + args.lifetimeSeconds * 1000);
          expect(seen.has(out.value.nonce)).toBe(false);
          seen.add(out.value.nonce);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('property: credential ids are 16 bytes of unpadded base64url', () => {
    // **Validates: Requirements 3.4, 3.5**
    fc.assert(
      fc.property(fc.constant(null), () => {
        const id = newCredentialId();
        expect(id).toHaveLength(22);
        expect(id).toMatch(B64URL_UNPADDED);
        expect(base64url.decode(id)).toHaveLength(16);
      }),
      { numRuns: RUNS },
    );
  });

  it('property: newCredentialId retries at most 3 times on a local repeat, then throws', () => {
    // **Validates: Requirements 3.5**
    let counter = 0;
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 5 }), (repeats) => {
        const taken = `taken-${(counter += 1)}-${Math.random().toString(36).slice(2)}`;
        expect(newCredentialId(() => taken)).toBe(taken);
        const fresh = `fresh-${counter}-${Math.random().toString(36).slice(2)}`;
        let calls = 0;
        const source = () => {
          calls += 1;
          return calls <= repeats ? taken : fresh;
        };
        if (repeats < 3) {
          expect(newCredentialId(source)).toBe(fresh);
          expect(calls).toBe(repeats + 1);
        } else {
          expect(() => newCredentialId(source)).toThrow();
          expect(calls).toBe(3);
        }
      }),
      { numRuns: RUNS },
    );
  });
});

describe('preservation: security properties', () => {
  beforeAll(async () => {
    await initKeyPool();
  });

  it('property: a presentation signed by a key other than the bound key is always rejected', async () => {
    // **Validates: Requirements 3.3, 3.5**
    await fc.assert(
      fc.asyncProperty(
        arbKeyPair.filter((k) => k.publicJwk.x !== fx.keys.agent.pub.x),
        fc.string({ minLength: 1, maxLength: 40 }),
        async (other, nonce) => {
          const made = await createPresentation(
            { holderKey: other.privateJwk, credential: fx.mandate.credential, claims: [], nonce, audience: fx.AUD },
            ctxAt(NOW),
          );
          if (!made.ok) throw new Error(made.reason);
          const store = new InMemoryNonceStore();
          const out = await verifyAgentAt(made.value.presentation, store, { expectedNonce: nonce });
          expect(out).toEqual({ ok: false, reason: 'key_binding_mismatch' });
          expect(await store.consume(nonce)).toBe('consumed'); // the failed check left the store untouched
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('property: expiry is exact and an expired binding or mandate is always rejected', async () => {
    // **Validates: Requirements 3.3**
    const bindingExp = 1_800_086_400_000;
    const mandateExp = 1_800_003_600_000;
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 100_000_000 }), async (delta) => {
        const afterB = await verifyBindingAt(fx.binding.credential, bindingExp + delta);
        expect(afterB).toEqual({ ok: false, reason: 'expired' });
        const afterM = await verifyMandateAt(fx.mandate.credential, mandateExp + delta);
        expect(afterM).toEqual({ ok: false, reason: 'expired' });
        const beforeM = await verifyMandateAt(fx.mandate.credential, mandateExp - 1 - (delta % 3_600_000));
        expect(beforeM.ok).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  it('property: a revoked binding or mandate is rejected for any later clock', async () => {
    // **Validates: Requirements 3.3**
    const rb = revoke(emptyRevocationList(), fx.binding.id);
    const rm = revoke(emptyRevocationList(), fx.mandate.id);
    if (!rb.ok || !rm.ok) throw new Error('revoke');
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 3_000_000 }), async (delta) => {
        expect(await verifyBindingAt(fx.binding.credential, NOW + delta, rb.value)).toEqual({
          ok: false,
          reason: 'revoked',
        });
        expect(await verifyMandateAt(fx.mandate.credential, NOW + delta, rm.value)).toEqual({
          ok: false,
          reason: 'revoked',
        });
      }),
      { numRuns: RUNS },
    );
  });

  it('property: a reused nonce is always rejected', async () => {
    // **Validates: Requirements 3.3, 3.4**
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 60 }), async (nonce) => {
        const made = await createPresentation(
          { holderKey: fx.keys.agent.priv, credential: fx.mandate.credential, claims: [], nonce, audience: fx.AUD },
          ctxAt(NOW),
        );
        if (!made.ok) throw new Error(made.reason);
        const store = new InMemoryNonceStore();
        const first = await verifyAgentAt(made.value.presentation, store, { expectedNonce: nonce });
        expect(first.ok).toBe(true);
        const second = await verifyAgentAt(made.value.presentation, store, { expectedNonce: nonce });
        expect(second).toEqual({ ok: false, reason: 'nonce_reused' });
      }),
      { numRuns: RUNS },
    );
  });

  it('property: a mandate never authorizes an action outside its limits', async () => {
    // **Validates: Requirements 3.3**
    await fc.assert(
      fc.property(
        arbLimits.chain((limits) => fc.tuple(fc.constant(limits), arbActionRequest(limits))),
        ([limits, request]) => {
          const end = request.start + request.durationMinutes * 60_000;
          const inside =
            request.action === limits.action &&
            request.counterparty === limits.counterparty &&
            Number.isInteger(request.durationMinutes) &&
            request.durationMinutes >= 1 &&
            request.durationMinutes <= limits.maxDurationMinutes &&
            request.start >= limits.notBefore &&
            end <= limits.notAfter;
          expect(authorize(request, limits).ok).toBe(inside);
        },
      ),
      { numRuns: RUNS },
    );
  });
});

describe('preservation: cross-implementation checks (node:crypto in tests only)', () => {
  beforeAll(async () => {
    await initKeyPool();
  });

  const nodeVerify = (data: string, sig: string, jwk: PublicJwk): boolean =>
    verify(
      'sha256',
      Buffer.from(data),
      { key: createPublicKey({ key: { ...jwk }, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
      Buffer.from(sig, 'base64url'),
    );

  const nodeSign = (data: string, jwk: PrivateJwk): string =>
    sign('sha256', Buffer.from(data), {
      key: createPrivateKey({ key: { ...jwk }, format: 'jwk' }),
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');

  it('property: issuer and KB-JWT signatures are ES256 P1363 and verify with node:crypto', async () => {
    // **Validates: Requirements 3.5**
    await fc.assert(
      fc.asyncProperty(
        arbKeyPair,
        arbKeyPair,
        fc.integer({ min: 1, max: 30 * 86_400 }),
        fc.string({ minLength: 1, maxLength: 40 }),
        async (owner, agent, ttl, nonce) => {
          const agentDid = jwkToDid(agent.publicJwk);
          if (!agentDid.ok) throw new Error('did');
          const issued = await issueBinding(
            { ownerKey: owner.privateJwk, agentDid: agentDid.value, expiresAt: NOW + ttl * 1000 },
            ctxAt(NOW),
          );
          if (!issued.ok) throw new Error(issued.reason);
          const [signingInput, signature] = [
            issued.value.credential.split('~')[0]!.split('.').slice(0, 2).join('.'),
            issued.value.credential.split('~')[0]!.split('.')[2]!,
          ];
          expect(base64url.decode(signature)).toHaveLength(64);
          expect(nodeVerify(signingInput, signature, owner.publicJwk)).toBe(true);
          expect(nodeVerify(signingInput, signature, agent.publicJwk)).toBe(owner.publicJwk.x === agent.publicJwk.x);

          const presented = await createPresentation(
            { holderKey: agent.privateJwk, credential: issued.value.credential, claims: [], nonce, audience: 'aud' },
            ctxAt(NOW),
          );
          if (!presented.ok) throw new Error(presented.reason);
          const kb = presented.value.presentation.split('~').pop()!.split('.');
          expect(base64url.decode(kb[2]!)).toHaveLength(64);
          expect(nodeVerify(`${kb[0]}.${kb[1]}`, kb[2]!, agent.publicJwk)).toBe(true);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('property: a binding signed by node:crypto verifies with the Seal', async () => {
    // **Validates: Requirements 3.5**
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbKeyPair, fc.integer({ min: 1, max: 30 * 86_400 }), async (owner, agent, ttl) => {
        const ownerDid = jwkToDid(owner.publicJwk);
        const agentDid = jwkToDid(agent.publicJwk);
        if (!ownerDid.ok || !agentDid.ok) throw new Error('did');
        const header = base64url.encode(utf8(JSON.stringify({ typ: 'dc+sd-jwt', alg: 'ES256' })));
        const payload = base64url.encode(
          utf8(
            JSON.stringify({
              vct: 'urn:trickortrust:binding:1',
              iss: ownerDid.value,
              sub: agentDid.value,
              jti: 'node-signed-id',
              iat: NOW / 1000,
              exp: NOW / 1000 + ttl,
              cnf: { jwk: agent.publicJwk },
            }),
          ),
        );
        const token = `${header}.${payload}.${nodeSign(`${header}.${payload}`, owner.privateJwk)}~`;
        const out = await verifyBindingAt(token);
        expect(out.ok).toBe(true);
        // Signed by the wrong key: rejected.
        const forged = `${header}.${payload}.${nodeSign(`${header}.${payload}`, agent.privateJwk)}~`;
        const bad = await verifyBindingAt(forged);
        expect(bad.ok).toBe(owner.publicJwk.x === agent.publicJwk.x);
      }),
      { numRuns: RUNS },
    );
  });

  it('property: sd_hash and disclosure digests equal SHA-256 base64url computed by node:crypto', async () => {
    // **Validates: Requirements 3.4, 3.5**
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbClaims, fc.string({ minLength: 1, maxLength: 60 }), async (registry, claims, nonce) => {
        const owner = jwkToDid(registry.publicJwk);
        if (!owner.ok) throw new Error('did');
        const issued = await issuePersonCredential(
          { registryKey: registry.privateJwk, ownerDid: owner.value, claims, expiresAt: NOW + 86_400_000 },
          ctxAt(NOW),
        );
        if (!issued.ok) throw new Error(issued.reason);
        const parts = issued.value.credential.split('~');
        const payload = JSON.parse(
          new TextDecoder().decode(base64url.decode(parts[0]!.split('.')[1]!)),
        ) as { _sd: string[] };
        const disclosures = parts.slice(1).filter((p) => p.length > 0);
        expect(disclosures.length).toBe(Object.keys(claims).length);
        for (const disclosure of disclosures) {
          const digest = createHash('sha256').update(disclosure).digest('base64url');
          expect(payload._sd).toContain(digest);
        }

        const presented = await createPresentation(
          { holderKey: registry.privateJwk, credential: issued.value.credential, claims: ['name'], nonce, audience: 'aud' },
          ctxAt(NOW),
        );
        if (!presented.ok) throw new Error(presented.reason);
        const text = presented.value.presentation;
        const lastTilde = text.lastIndexOf('~');
        const kbPayload = JSON.parse(
          new TextDecoder().decode(base64url.decode(text.slice(lastTilde + 1).split('.')[1]!)),
        ) as { sd_hash: string };
        expect(kbPayload.sd_hash).toBe(createHash('sha256').update(text.slice(0, lastTilde + 1)).digest('base64url'));
      }),
      { numRuns: RUNS },
    );
  });

  it('property: platform.ts (once it exists) matches node:crypto for SHA-256 and ES256', async () => {
    // **Validates: Requirements 3.4, 3.5**
    // Ready for the fix: skipped while the internal module does not exist yet.
    const modulePath = './platform' + '.js';
    let platform: Record<string, (...a: never[]) => unknown> | undefined;
    try {
      platform = (await import(/* @vite-ignore */ modulePath)) as typeof platform;
    } catch {
      platform = undefined;
    }
    if (platform === undefined) return;
    const { sha256, signEs256, verifyEs256 } = platform as unknown as {
      sha256: (d: Uint8Array) => Promise<Uint8Array>;
      signEs256: (d: string, k: PrivateJwk) => Promise<string>;
      verifyEs256: (d: string, s: string, k: PublicJwk) => Promise<boolean>;
    };
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ maxLength: 300 }), arbKeyPair, fc.string({ maxLength: 80 }), async (bytes, pair, text) => {
        expect(base64url.encode(await sha256(bytes))).toBe(createHash('sha256').update(bytes).digest('base64url'));
        const sig = await signEs256(text, pair.privateJwk);
        expect(nodeVerify(text, sig, pair.publicJwk)).toBe(true);
        expect(await verifyEs256(text, nodeSign(text, pair.privateJwk), pair.publicJwk)).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });
});
