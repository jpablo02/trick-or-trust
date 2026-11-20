import fc from 'fast-check';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ChainSpec } from './testing/arbitraries.js';

// Full flow with Buffer stubbed away and node:crypto unusable. Requirements 2.1-2.7.
vi.mock('node:crypto', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:crypto')>();
  const boom = (): never => {
    throw new Error('node:crypto is unavailable');
  };
  return {
    ...original,
    randomBytes: boom,
    randomUUID: boom,
    createHash: boom,
    createPrivateKey: boom,
    createPublicKey: boom,
    sign: boom,
    verify: boom,
  };
});

const { createChallenge } = await import('./challenge.js');
const { verifyChain } = await import('./chain.js');
const { arbChainSpec, buildChain, initKeyPool, realChainIssuers } = await import('./testing/arbitraries.js');
const { emptyRevocationList } = await import('./revocation.js');
const { InMemoryNonceStore } = await import('./nonce-store.js');

describe('Seal flow without Buffer and node:crypto', () => {
  beforeAll(async () => {
    await initKeyPool();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('issues, presents and verifies a full chain, and rejects a replay', async () => {
    vi.stubGlobal('Buffer', undefined);
    const [spec] = fc.sample(arbChainSpec, { numRuns: 1, seed: 7 });
    const bundle = await buildChain(spec as ChainSpec, realChainIssuers);
    const ctx = { clock: () => bundle.now, nonceStore: new InMemoryNonceStore() };
    const args = { ...bundle.args, revocations: emptyRevocationList() };
    const first = await verifyChain(args, ctx);
    expect(first.ok, JSON.stringify(first)).toBe(true);
    expect(await verifyChain(args, ctx)).toEqual({ ok: false, reason: 'nonce_reused' });

    const challenge = createChallenge(
      { audience: 'owner', purpose: 'approve', lifetimeSeconds: 60 },
      { clock: () => bundle.now },
    );
    expect(challenge.ok).toBe(true);
  });
});
