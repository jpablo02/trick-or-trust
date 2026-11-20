import { describe, expect, it, vi } from 'vitest';

// node:crypto is made unusable: the challenge nonce must not depend on it. Requirements 1.3, 2.3.
vi.mock('node:crypto', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:crypto')>();
  const boom = (): never => {
    throw new Error('node:crypto is unavailable');
  };
  return { ...original, randomBytes: boom, createHash: boom, randomUUID: boom };
});

const { createChallenge } = await import('./challenge.js');

describe('createChallenge without node:crypto', () => {
  it('still returns a nonce', () => {
    const out = createChallenge(
      { audience: 'owner', purpose: 'approve', lifetimeSeconds: 60 },
      { clock: () => 1_800_000_000_000 },
    );
    expect(out.ok, JSON.stringify(out)).toBe(true);
    if (out.ok) expect(out.value.nonce).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});
