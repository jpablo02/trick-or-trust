import { describe, expect, it } from 'vitest';
import { emptyRevocationList, isPublicJwk, verifyPersonPresentation } from '@trick-or-trust/seal';
import { runIssuance } from '../flows/issuance.js';
import { createRegistryHarness, createWalletEnv } from './harness.js';

/** Validates: Requirements 17.2, 17.3, 17.7 */
describe('issuance e2e: nominal flow', () => {
  for (const mode of ['prf', 'policy'] as const) {
    it(`issues a person credential bound to the Owner_Did in ${mode} mode`, async () => {
      const h = await createRegistryHarness();
      const env = await createWalletEnv(h, mode);
      const offer = await h.mintOffer();

      const result = await runIssuance(offer, env.issuanceDeps, { confirmReplace: () => Promise.resolve(false) });
      expect(result).toMatchObject({ ok: true });

      // Every step went through the Registry HTTP routes, in order.
      const paths = h.calls.map((c) => {
        const [method, url] = c.split(' ') as [string, string];
        return `${method} ${new URL(url).pathname}`;
      });
      expect(paths).toEqual([
        'GET /.well-known/openid-credential-issuer',
        'GET /.well-known/oauth-authorization-server',
        'POST /token',
        'POST /nonce',
        'POST /credential',
        'GET /registry-key',
      ]);
      h.assertNoExternalCalls();

      // The stored credential verifies with the Seal against the Registry key.
      const stored = await env.store.getPerson(h.config.registryDid);
      expect(stored).toBeDefined();
      const keyDoc = (await (await h.app.request(`${h.baseUrl}/registry-key`)).json()) as { jwk: unknown };
      if (!isPublicJwk(keyDoc.jwk)) throw new Error('registry key is not a public JWK');
      const verified = await verifyPersonPresentation(
        {
          presentation: stored!.token,
          registryKey: keyDoc.jwk,
          registryIssuer: h.config.registryDid,
          revocations: emptyRevocationList(),
        },
        { clock: h.clock.sealClock },
      );
      expect(verified.ok).toBe(true);
      if (!verified.ok) return;
      expect(verified.value.claims.sub).toBe(env.owner.did);
      expect(verified.value.disclosed['name']).toBe(h.githubName);
      expect(stored!.name).toBe(h.githubName);
    });
  }
});
