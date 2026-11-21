import { describe, expect, it } from 'vitest';
import { createRegistryHarness, createWalletEnv } from './harness.js';

describe('e2e harness (smoke)', () => {
  it('boots the Registry, mints an offer and serves metadata over HTTP routes', async () => {
    const h = await createRegistryHarness();
    const offer = await h.mintOffer();
    expect(offer.credential_issuer).toBe(h.baseUrl);

    const res = await h.fetch(`${h.baseUrl}/.well-known/openid-credential-issuer`);
    expect(res.status).toBe(200);
    expect(h.calls).toEqual([`GET ${h.baseUrl}/.well-known/openid-credential-issuer`]);
    expect(h.logs.some((l) => l.includes('/.well-known/openid-credential-issuer 200'))).toBe(true);
    h.assertNoExternalCalls();
  });

  it('refuses and records a call outside the test process', async () => {
    const h = await createRegistryHarness();
    await expect(h.fetch('https://evil.example/x')).rejects.toThrow();
    expect(h.calls).toHaveLength(0);
    expect(() => h.assertNoExternalCalls()).toThrow(/evil\.example/);
  });

  for (const mode of ['prf', 'policy'] as const) {
    it(`creates a ${mode} wallet environment with an owner`, async () => {
      const h = await createRegistryHarness();
      const env = await createWalletEnv(h, mode);
      expect(env.owner.mode).toBe(mode);
      expect((await env.gate.mode())).toBe(mode);
    });
  }
});
