import fc from 'fast-check';
import { base64url } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { issueBinding, verifyBinding } from './binding.js';
import { createChallenge, signChallenge, verifyChallengeResponse } from './challenge.js';
import { jwkToDid } from './did.js';
import { issueMandate, verifyMandate } from './mandate.js';
import { InMemoryNonceStore } from './nonce-store.js';
import { createPersonPresentation, issuePersonCredential, verifyPersonPresentation } from './person.js';
import { createPresentation, verifyPresentation } from './presentation.js';
import { emptyRevocationList } from './revocation.js';
import { arbChainSpec, initKeyPool, keyPool, type KeyPair } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { signerFromPrivateJwk } from './testing/signers.js';
import type { Result, Signer } from './types.js';

beforeAll(async () => {
  await initKeyPool();
}, 60_000);

/** Honest Signer that also records every signature string it returned. */
function capturing(pair: KeyPair): Signer & { readonly outputs: string[]; readonly calls: unknown[][] } {
  const base = signerFromPrivateJwk(pair);
  const outputs: string[] = [];
  return {
    publicJwk: base.publicJwk,
    calls: base.calls,
    outputs,
    sign: async (data: string): Promise<string> => {
      const signature = await base.sign(data);
      outputs.push(signature);
      return signature;
    },
  };
}

function unwrap<T>(what: string, result: Result<T>): T {
  if (!result.ok) throw new Error(`${what} failed with ${result.reason}`);
  return result.value;
}

function didOf(pair: KeyPair): string {
  return unwrap('did', jwkToDid(pair.publicJwk));
}

function decodeJson(segment: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(base64url.decode(segment))) as Record<string, unknown>;
}

interface Shape {
  readonly header: Record<string, unknown>;
  readonly claims: Record<string, unknown>;
  readonly sdCount: number;
  readonly disclosureNames: string[];
  readonly signature: string;
  readonly jwt: string;
}

/** Structure of the JWT in `token` (the first `~` part for SD-JWTs) plus its disclosure names. */
function shapeOf(token: string, disclosures: readonly string[] = []): Shape {
  const jwt = token.split('~')[0] as string;
  const [h, p, s] = jwt.split('.') as [string, string, string];
  const payload = decodeJson(p);
  const { jti: _jti, _sd, ...claims } = payload;
  const names = disclosures
    .map((d) => (JSON.parse(new TextDecoder().decode(base64url.decode(d))) as unknown[])[1] as string)
    .sort();
  return {
    header: decodeJson(h),
    claims,
    sdCount: Array.isArray(_sd) ? _sd.length : 0,
    disclosureNames: names,
    signature: s,
    jwt,
  };
}

function disclosuresOf(token: string): string[] {
  const parts = token.split('~');
  return parts.slice(1, -1).filter((d) => d.length > 0);
}

function expectSameStructure(a: Shape, b: Shape): void {
  expect(a.header).toEqual(b.header);
  expect(a.header['alg']).toBe('ES256');
  expect(Object.keys(a.claims).sort()).toEqual(Object.keys(b.claims).sort());
  expect(a.claims).toEqual(b.claims);
  expect(a.sdCount).toBe(b.sdCount);
  expect(a.disclosureNames).toEqual(b.disclosureNames);
}

describe('seal-signer-callback equivalence', () => {
  // Feature: seal-signer-callback, Property 1: Signer output equals PrivateJwk output in structure and verifies the same
  // **Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 3.1, 3.2, 3.6**
  it('Property 1: Signer output equals PrivateJwk output in structure and verifies the same', async () => {
    await fc.assert(
      fc.asyncProperty(arbChainSpec, fc.boolean(), async (spec, useIssuerOverride) => {
        const keys = keyPool();
        const pick = (i: number): KeyPair => keys[spec.keyIndexes[i] ?? i] as KeyPair;
        const [registry, owner, agent] = [pick(0), pick(1), pick(2)];
        const now = spec.nowSeconds * 1000;
        const ctx = { clock: () => now };
        const revocations = emptyRevocationList();
        const registryIssuer = useIssuerOverride ? spec.registryIssuer : undefined;

        // ---- issuePersonCredential ----
        const registrySigner = capturing(registry);
        const personArgs = {
          ownerDid: didOf(owner),
          claims: spec.claims,
          expiresAt: now + spec.personTtlSeconds * 1000,
          ...(registryIssuer === undefined ? {} : { registryIssuer }),
        };
        const personP = unwrap(
          'person (jwk)',
          await issuePersonCredential({ ...personArgs, registryKey: registry.privateJwk }, ctx),
        );
        const personS = unwrap(
          'person (signer)',
          await issuePersonCredential({ ...personArgs, registryKey: registrySigner }, ctx),
        );
        const personShapeP = shapeOf(personP.credential, disclosuresOf(personP.credential));
        const personShapeS = shapeOf(personS.credential, disclosuresOf(personS.credential));
        expectSameStructure(personShapeP, personShapeS);
        expect(personShapeS.claims['iss']).toBe(registryIssuer ?? didOf(registry));
        expect(registrySigner.calls).toHaveLength(1);
        expect(personShapeS.signature).toBe(registrySigner.outputs[0]);

        const presP = unwrap('person presentation (jwk)', await createPersonPresentation({ credential: personP.credential }));
        const presS = unwrap('person presentation (signer)', await createPersonPresentation({ credential: personS.credential }));
        expect(shapeOf(presS.presentation, disclosuresOf(presS.presentation)).disclosureNames).toEqual(
          shapeOf(presP.presentation, disclosuresOf(presP.presentation)).disclosureNames,
        );
        const personVerified = await verifyPersonPresentation(
          {
            presentation: presS.presentation,
            registryKey: registry.publicJwk,
            registryIssuer: registryIssuer ?? didOf(registry),
            revocations,
          },
          ctx,
        );
        expect(personVerified.ok).toBe(true);

        // ---- issueBinding ----
        const bindingOwnerSigner = capturing(owner);
        const bindingArgs = { agentDid: didOf(agent), expiresAt: now + spec.bindingTtlSeconds * 1000 };
        const bindingP = unwrap('binding (jwk)', await issueBinding({ ...bindingArgs, ownerKey: owner.privateJwk }, ctx));
        const bindingS = unwrap('binding (signer)', await issueBinding({ ...bindingArgs, ownerKey: bindingOwnerSigner }, ctx));
        const bindingShapeP = shapeOf(bindingP.credential, disclosuresOf(bindingP.credential));
        const bindingShapeS = shapeOf(bindingS.credential, disclosuresOf(bindingS.credential));
        expectSameStructure(bindingShapeP, bindingShapeS);
        expect(bindingShapeS.claims['iss']).toBe(didOf(owner));
        expect(bindingOwnerSigner.calls).toHaveLength(1);
        expect(bindingShapeS.signature).toBe(bindingOwnerSigner.outputs[0]);
        const bindingVerified = await verifyBinding({ credential: bindingS.credential, revocations }, ctx);
        expect(bindingVerified.ok).toBe(true);

        // ---- issueMandate ----
        const mandateOwnerSigner = capturing(owner);
        const mandateArgs = {
          agentDid: didOf(agent),
          limits: spec.limits,
          expiresAt: spec.limits.notAfter - (spec.limits.notAfter % 1000),
        };
        const mandateP = unwrap('mandate (jwk)', await issueMandate({ ...mandateArgs, ownerKey: owner.privateJwk }, ctx));
        const mandateS = unwrap('mandate (signer)', await issueMandate({ ...mandateArgs, ownerKey: mandateOwnerSigner }, ctx));
        const mandateShapeP = shapeOf(mandateP.credential, disclosuresOf(mandateP.credential));
        const mandateShapeS = shapeOf(mandateS.credential, disclosuresOf(mandateS.credential));
        expectSameStructure(mandateShapeP, mandateShapeS);
        expect(mandateShapeS.claims['iss']).toBe(didOf(owner));
        expect(mandateOwnerSigner.calls).toHaveLength(1);
        expect(mandateShapeS.signature).toBe(mandateOwnerSigner.outputs[0]);
        const mandateVerified = await verifyMandate({ credential: mandateS.credential, revocations }, ctx);
        expect(mandateVerified.ok).toBe(true);

        // ---- createPresentation (KB-JWT signed by the agent) ----
        const holderSigner = capturing(agent);
        const presentArgs = { credential: mandateS.credential, claims: [], nonce: spec.nonce, audience: spec.audience };
        const agentP = unwrap('presentation (jwk)', await createPresentation({ ...presentArgs, holderKey: agent.privateJwk }, ctx));
        const agentS = unwrap('presentation (signer)', await createPresentation({ ...presentArgs, holderKey: holderSigner }, ctx));
        const kbOf = (t: string): string => t.slice(t.lastIndexOf('~') + 1);
        const kbP = shapeOf(kbOf(agentP.presentation));
        const kbS = shapeOf(kbOf(agentS.presentation));
        expect(kbS.header).toEqual(kbP.header);
        expect(kbS.header['alg']).toBe('ES256');
        expect(Object.keys(kbS.claims).sort()).toEqual(Object.keys(kbP.claims).sort());
        expect(kbS.claims).toEqual(kbP.claims);
        expect(shapeOf(agentS.presentation, disclosuresOf(agentS.presentation)).disclosureNames).toEqual(
          shapeOf(agentP.presentation, disclosuresOf(agentP.presentation)).disclosureNames,
        );
        expect(holderSigner.calls).toHaveLength(1);
        expect(kbS.signature).toBe(holderSigner.outputs[0]);
        const presentationVerified = await verifyPresentation(
          {
            presentation: agentS.presentation,
            expectedAudience: spec.audience,
            expectedNonce: spec.nonce,
            revocations,
          },
          { clock: ctx.clock, nonceStore: new InMemoryNonceStore() },
        );
        expect(presentationVerified.ok).toBe(true);

        // ---- signChallenge ----
        const challengeSigner = capturing(owner);
        const challenge = unwrap(
          'challenge',
          createChallenge({ audience: spec.audience, purpose: spec.action.action, lifetimeSeconds: 60 }, ctx),
        );
        const respP = unwrap('challenge (jwk)', await signChallenge({ ownerKey: owner.privateJwk, challenge }));
        const respS = unwrap('challenge (signer)', await signChallenge({ ownerKey: challengeSigner, challenge }));
        const [hP, pP] = respP.jws.split('.') as [string, string];
        const [hS, pS, sS] = respS.jws.split('.') as [string, string, string];
        expect(decodeJson(hS)).toEqual(decodeJson(hP));
        expect(decodeJson(hS)['alg']).toBe('ES256');
        expect(decodeJson(pS)).toEqual(decodeJson(pP));
        expect(challengeSigner.calls).toHaveLength(1);
        expect(sS).toBe(challengeSigner.outputs[0]);
        const challengeVerified = await verifyChallengeResponse(
          { response: respS, challenge, ownerKey: owner.publicJwk },
          { clock: ctx.clock, nonceStore: new InMemoryNonceStore() },
        );
        expect(challengeVerified.ok).toBe(true);
      }),
      { numRuns: RUNS },
    );
  }, 120_000);
});
