import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decryptPushBox, encryptPushBox, MAX_PUSH_ENDPOINT_LENGTH, parsePushSubscription } from './push-box.js';

const RUNS = { numRuns: 100 };

const secretArb = fc.uint8Array({ minLength: 32, maxLength: 32 });
const offerIdArb = fc.uint8Array({ minLength: 32, maxLength: 32 }).map((b) =>
  btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
);
const textArb = fc.string({ unit: 'binary', maxLength: 300 });

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const b64Arb = (len: number): fc.Arbitrary<string> =>
  fc.array(fc.constantFrom(...B64.split('')), { minLength: len, maxLength: len }).map((c) => c.join(''));

const endpointArb = fc
  .tuple(fc.stringMatching(/^[a-z]{1,12}$/), fc.stringMatching(/^[a-zA-Z0-9]{0,40}$/))
  .map(([host, path]) => `https://${host}.example/${path}`);

const subscriptionArb = fc.record({
  endpoint: endpointArb,
  keys: fc.record({ p256dh: b64Arb(87), auth: b64Arb(22) }),
});

describe('push box properties', () => {
  // Feature: wallet-push, Property 2: Push box round-trip and authenticity
  // **Validates: Requirements 3.3, 4.2, 4.4**
  it('Property 2: Push box round-trip and authenticity', async () => {
    await fc.assert(
      fc.asyncProperty(
        secretArb,
        secretArb,
        offerIdArb,
        offerIdArb,
        textArb,
        fc.nat(),
        fc.string({ maxLength: 80 }),
        async (secret, other, id, otherId, plaintext, pos, junk) => {
          const box = await encryptPushBox(secret, id, plaintext);
          expect(await decryptPushBox(secret, id, box)).toEqual({ ok: true, value: plaintext });

          if (other.some((b, i) => b !== secret[i])) {
            expect((await decryptPushBox(other, id, box)).ok).toBe(false);
          }
          if (otherId !== id) expect((await decryptPushBox(secret, otherId, box)).ok).toBe(false);

          const i = pos % box.length;
          const flipped = box[i] === 'A' ? 'B' : 'A';
          expect((await decryptPushBox(secret, id, box.slice(0, i) + flipped + box.slice(i + 1))).ok).toBe(false);
          expect((await decryptPushBox(secret, id, box.slice(0, pos % box.length))).ok).toBe(false);
          expect((await decryptPushBox(secret, id, box + 'A')).ok).toBe(false);
          expect((await decryptPushBox(secret, id, junk)).ok).toBe(false);
        },
      ),
      RUNS,
    );
  });

  // Feature: wallet-push, Property 3: Subscription parsing accepts only well-formed values
  // **Validates: Requirements 4.2, 4.3, 4.4**
  it('Property 3: Subscription parsing accepts only well-formed values', () => {
    fc.assert(
      fc.property(
        fc.oneof(textArb, fc.json(), fc.constant('none'), subscriptionArb.map((s) => JSON.stringify(s))),
        (text) => {
          const result = parsePushSubscription(text);
          if (result === 'none') {
            expect(text).toBe('none');
          } else if (result !== undefined) {
            const raw = JSON.parse(text) as { endpoint: string; keys: { p256dh: string; auth: string } };
            const url = new URL(result.endpoint);
            expect(url.protocol).toBe('https:');
            expect(url.username + url.password).toBe('');
            expect(result.endpoint.length).toBeLessThanOrEqual(MAX_PUSH_ENDPOINT_LENGTH);
            expect(result.keys.p256dh).toMatch(/^[A-Za-z0-9_-]{87}$/);
            expect(result.keys.auth).toMatch(/^[A-Za-z0-9_-]{22}$/);
            expect(result).toEqual({ endpoint: raw.endpoint, keys: { p256dh: raw.keys.p256dh, auth: raw.keys.auth } });
            expect(parsePushSubscription(JSON.stringify(result))).toEqual(result);
          }
        },
      ),
      RUNS,
    );
  });

  // Feature: wallet-push, Property 3: Subscription parsing accepts only well-formed values
  // **Validates: Requirements 4.2, 4.4**
  it('Property 3: well-formed subscriptions are accepted and extra fields dropped', () => {
    fc.assert(
      fc.property(subscriptionArb, fc.string({ maxLength: 20 }), (sub, extra) => {
        expect(parsePushSubscription(JSON.stringify(sub))).toEqual(sub);
        const withExtra = { ...sub, expirationTime: null, extra, keys: { ...sub.keys, more: extra } };
        expect(parsePushSubscription(JSON.stringify(withExtra))).toEqual(sub);
      }),
      RUNS,
    );
  });
});
