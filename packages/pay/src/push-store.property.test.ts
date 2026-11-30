// Feature: wallet-push, Property 4: Subscription store keeps the last valid one
import { joinPath, PUSH_SUBSCRIPTION_FILE, VAPID_FILE } from '@trick-or-trust/guard';
import { parsePushSubscription, type PushSubscriptionJson } from '@trick-or-trust/guard/wire';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ensureVapidKeys, storePushSubscription } from './push-store.js';
import { createMemoryPayFs } from './testing/memory-fs.js';

const DIR = '/store';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'.split('');
const b64 = (n: number) => fc.array(fc.constantFrom(...ALPHABET), { minLength: n, maxLength: n }).map((c) => c.join(''));

const subscriptionArb: fc.Arbitrary<PushSubscriptionJson> = fc
  .record({ id: b64(24), p256dh: b64(87), auth: b64(22) })
  .map(({ id, p256dh, auth }) => ({ endpoint: `https://push.example/send/${id}`, keys: { p256dh, auth } }));

type Arrival = { readonly text: string; readonly valid?: PushSubscriptionJson };
const arrivalArb: fc.Arbitrary<Arrival> = fc.oneof(
  subscriptionArb.map((s) => ({ text: JSON.stringify(s), valid: s })),
  fc.constant({ text: 'none' }),
  fc.string({ maxLength: 40 }).map((text) => ({ text })),
  subscriptionArb.map((s) => ({ text: JSON.stringify({ ...s, endpoint: 'http://push.example/x' }) })),
);

const vapidArb = fc.record({ publicKey: b64(87), privateKey: b64(43) });

describe('push store', () => {
  it('Property 4: Subscription store keeps the last valid one', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(arrivalArb, { maxLength: 12 }), async (arrivals) => {
        const fs = createMemoryPayFs();
        const path = joinPath(fs, DIR, PUSH_SUBSCRIPTION_FILE);
        let expected: PushSubscriptionJson | undefined;
        for (const arrival of arrivals) {
          const parsed = parsePushSubscription(arrival.text);
          if (parsed !== undefined && parsed !== 'none') {
            expect((await storePushSubscription(fs, DIR, parsed)).ok).toBe(true);
            expected = parsed;
          }
          const stored = fs.text(path);
          expect(stored === undefined ? undefined : (JSON.parse(stored) as { subscription: unknown }).subscription).toEqual(expected);
          if (stored !== undefined) expect(fs.files.get(path)?.mode).toBe(0o600);
        }
        if (expected === undefined) expect(fs.files.has(path)).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it('Property 4: an existing VAPID file is reused byte-identical, a new one has mode 0o600', async () => {
    await fc.assert(
      fc.asyncProperty(vapidArb, vapidArb, async (first, second) => {
        const fs = createMemoryPayFs();
        const path = joinPath(fs, DIR, VAPID_FILE);
        const created = await ensureVapidKeys(fs, DIR, () => first);
        expect(created).toEqual({ ok: true, publicKey: first.publicKey, created: true });
        expect(fs.files.get(path)?.mode).toBe(0o600);
        const before = fs.text(path);
        let called = false;
        const reused = await ensureVapidKeys(fs, DIR, () => {
          called = true;
          return second;
        });
        expect(reused).toEqual({ ok: true, publicKey: first.publicKey, created: false });
        expect(called).toBe(false);
        expect(fs.text(path)).toBe(before);
      }),
      { numRuns: 100 },
    );
  });
});
