import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { InMemoryStore } from './memory-store.js';
import { StoreFullError } from './store.js';

// Feature: registry, Property 20: Store capacity is bounded
// **Validates: Requirements 6.9, 10.5**

type Kind = 'session' | 'state' | 'code' | 'grant' | 'nonce';

type Op =
  | { type: 'put'; kind: Kind; ttl: number }
  | { type: 'advance'; ms: number };

interface Live {
  kind: Kind;
  key: string;
  expiresAt: number;
}

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 5, arbitrary: fc.record({
    type: fc.constant('put' as const),
    kind: fc.constantFrom<Kind>('session', 'state', 'code', 'grant', 'nonce'),
    ttl: fc.integer({ min: 1, max: 50 }),
  }) },
  { weight: 2, arbitrary: fc.record({
    type: fc.constant('advance' as const),
    ms: fc.integer({ min: 0, max: 30 }),
  }) },
);

describe('Property 20: Store capacity is bounded', () => {
  it('never exceeds maxima, rejects writes at capacity without changing entries, and counts nonces separately', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 0, max: 6 }),
        fc.array(opArb, { minLength: 1, maxLength: 60 }),
        async (maxEntries, maxNonces, ops) => {
          let now = 1_000;
          const store = new InMemoryStore(() => now, { maxEntries, maxNonces });
          let model: Live[] = [];
          let counter = 0;

          for (const op of ops) {
            if (op.type === 'advance') {
              now += op.ms;
              continue;
            }
            model = model.filter((e) => e.expiresAt > now);
            const key = `${op.kind}-${counter++}`;
            const expiresAt = now + op.ttl;
            const isNonce = op.kind === 'nonce';
            const liveOfClass = model.filter((e) => (e.kind === 'nonce') === isNonce).length;
            const limit = isNonce ? maxNonces : maxEntries;
            const expectFull = liveOfClass + 1 > limit;

            let threw: unknown;
            try {
              switch (op.kind) {
                case 'session':
                  await store.putSession({ sid: key, expiresAt });
                  break;
                case 'state':
                  await store.putOAuthState({ state: key, sid: key, expiresAt });
                  break;
                case 'code':
                  await store.putPreAuthCode({ code: key, sid: key, name: 'n', expiresAt });
                  break;
                case 'grant':
                  await store.putAccessGrant({ token: key, name: 'n', expiresAt });
                  break;
                case 'nonce':
                  await store.putNonce({ nonce: key, expiresAt });
                  break;
              }
            } catch (e) {
              threw = e;
            }

            if (expectFull) {
              expect(threw).toBeInstanceOf(StoreFullError);
            } else {
              expect(threw).toBeUndefined();
              model.push({ kind: op.kind, key, expiresAt });
            }

            // Live counts never exceed the maxima.
            expect(model.filter((e) => e.kind !== 'nonce').length).toBeLessThanOrEqual(maxEntries);
            expect(model.filter((e) => e.kind === 'nonce').length).toBeLessThanOrEqual(maxNonces);
          }

          // The store holds exactly the live model entries: rejected writes left nothing
          // behind and nothing existing was dropped. Consume each live entry once.
          const live = model.filter((e) => e.expiresAt > now);
          for (const e of live) {
            switch (e.kind) {
              case 'session':
                expect(await store.getSession(e.key)).toBeDefined();
                break;
              case 'state':
                expect(await store.consumeOAuthState(e.key, e.key)).toBe(true);
                break;
              case 'code':
                expect(await store.consumePreAuthCode(e.key)).toBeDefined();
                break;
              case 'grant':
                expect(await store.getAccessGrant(e.key)).toBeDefined();
                break;
              case 'nonce':
                expect(await store.consumeNonce(e.key)).toBe(true);
                break;
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('a full nonce table does not block other kinds, and full general entries do not block nonces', async () => {
    const store = new InMemoryStore(() => 0, { maxEntries: 1, maxNonces: 1 });
    await store.putNonce({ nonce: 'n1', expiresAt: 100 });
    await expect(store.putNonce({ nonce: 'n2', expiresAt: 100 })).rejects.toBeInstanceOf(StoreFullError);
    await store.putSession({ sid: 's1', expiresAt: 100 });
    await expect(store.putAccessGrant({ token: 'g1', name: 'n', expiresAt: 100 })).rejects.toBeInstanceOf(
      StoreFullError,
    );
    expect(await store.consumeNonce('n1')).toBe(true);
    await store.putNonce({ nonce: 'n3', expiresAt: 100 });
  });
});
