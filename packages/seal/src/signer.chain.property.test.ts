import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { verifyChain } from './chain.js';
import { jwkToDid, didToJwk } from './did.js';
import { issueBinding } from './binding.js';
import { MANDATE_VCT, issueMandate } from './mandate.js';
import { createPersonPresentation, issuePersonCredential } from './person.js';
import { createPresentation } from './presentation.js';
import { emptyRevocationList } from './revocation.js';
import { issueCredential } from './sdjwt.js';
import { resolveSigningKey } from './signer.js';
import {
  arbChain,
  buildChain,
  initKeyPool,
  keyPool,
  realChainIssuers,
  type ChainBundle,
  type ChainIssuers,
  type KeyPair,
} from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { SpyNonceStore } from './testing/doubles.js';
import { signerFromPrivateJwk } from './testing/signers.js';
import type { PrivateJwk, Signer } from './types.js';

beforeAll(async () => {
  await initKeyPool();
}, 60_000);

/** The pooled key pair a fixture PrivateJwk belongs to, found by its public coordinates. */
function pairOf(key: PrivateJwk): KeyPair {
  const pair = keyPool().find((p) => p.privateJwk.x === key.x && p.privateJwk.y === key.y);
  if (!pair) throw new Error('fixture: key is not in the pool');
  return pair;
}

const signerOf = (key: PrivateJwk): Signer => signerFromPrivateJwk(pairOf(key));

/** The real issuers, but every private key the fixture hands over is replaced by a Signer over the same key. */
const signerChainIssuers: ChainIssuers = {
  issuePersonCredential: (args, ctx) =>
    issuePersonCredential({ ...args, registryKey: signerOf(args.registryKey) }, ctx),
  createPersonPresentation,
  issueBinding: (args, ctx) => issueBinding({ ...args, ownerKey: signerOf(args.ownerKey) }, ctx),
  issueMandate: (args, ctx) => issueMandate({ ...args, ownerKey: signerOf(args.ownerKey) }, ctx),
  createPresentation: (args, ctx) => createPresentation({ ...args, holderKey: signerOf(args.holderKey) }, ctx),
  async forgeMandateWithCnf(args, ctx) {
    const owner = pairOf(args.ownerKey);
    const did = jwkToDid(owner.publicJwk);
    const key = resolveSigningKey(signerOf(args.ownerKey));
    if (!did.ok || !didToJwk(args.agentDid).ok || key === undefined) return { ok: false, reason: 'invalid_input' };
    const issued = await issueCredential({
      issuerKey: key,
      vct: MANDATE_VCT,
      iss: did.value,
      sub: args.agentDid,
      issuedAt: ctx.clock(),
      expiresAt: args.expiresAt,
      cnf: args.cnf,
      claims: { limits: args.limits },
    });
    return { ok: true, value: issued };
  },
};

const arbCase = arbChain(realChainIssuers);

async function verify(b: ChainBundle) {
  return verifyChain(
    { ...b.args, revocations: emptyRevocationList() },
    { clock: () => b.now, nonceStore: new SpyNonceStore() },
  );
}

describe('signer chain properties', () => {
  // Feature: seal-signer-callback, Property 8: Chain verification is unaffected by how credentials were signed
  // **Validates: Requirements 3.5**
  it('Property 8: Signer-built and PrivateJwk-built chains give the same verifyChain ok and reason', async () => {
    await fc.assert(
      fc.asyncProperty(arbCase, fc.constantFrom(0, 1, 2, 3, 4) as fc.Arbitrary<0 | 1 | 2 | 3 | 4>, async (c, link) => {
        const viaJwk = await c.build();
        const viaSigner = await buildChain(c.spec, signerChainIssuers);
        const [a, b] = await Promise.all([
          verify(link === 0 ? viaJwk : await viaJwk.breakLink(link)),
          verify(link === 0 ? viaSigner : await viaSigner.breakLink(link)),
        ]);
        expect(b.ok).toBe(a.ok);
        if (!a.ok && !b.ok) expect(b.reason).toBe(a.reason);
        expect(a.ok).toBe(link === 0);
        if (!a.ok) expect(a.reason).toBe('chain_broken');
      }),
      { numRuns: RUNS },
    );
  }, 120_000);
});
