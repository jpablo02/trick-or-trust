import { describe, expect, it } from 'vitest';
import { InMemoryNonceStore } from './nonce-store.js';

describe('InMemoryNonceStore', () => {
  it('consumes a new nonce, then reports it as already used', async () => {
    const store = new InMemoryNonceStore();
    expect(await store.consume('n1')).toBe('consumed');
    expect(await store.consume('n1')).toBe('already_used');
  });

  it('tracks nonces independently', async () => {
    const store = new InMemoryNonceStore();
    expect(await store.consume('a')).toBe('consumed');
    expect(await store.consume('b')).toBe('consumed');
  });

  it('is atomic under concurrent calls: exactly one consumed', async () => {
    const store = new InMemoryNonceStore();
    const results = await Promise.all(Array.from({ length: 20 }, () => store.consume('x')));
    expect(results.filter((r) => r === 'consumed')).toHaveLength(1);
    expect(results.filter((r) => r === 'already_used')).toHaveLength(19);
  });
});
