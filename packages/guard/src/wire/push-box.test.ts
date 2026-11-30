import { describe, expect, it } from 'vitest';
import { decryptPushBox, encryptPushBox, parsePushSubscription } from './push-box.js';

const secret = new Uint8Array(32).fill(7);
const id = 'A'.repeat(43);
const p256dh = 'B'.repeat(87);
const auth = 'C'.repeat(22);
const sub = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ endpoint: 'https://push.example/abc', keys: { p256dh, auth }, ...over });

describe('parsePushSubscription', () => {
  it('returns none only for the exact text', () => {
    expect(parsePushSubscription('none')).toBe('none');
    expect(parsePushSubscription('None')).toBeUndefined();
    expect(parsePushSubscription(' none')).toBeUndefined();
    expect(parsePushSubscription('"none"')).toBeUndefined();
  });

  it('accepts a well-formed subscription', () => {
    expect(parsePushSubscription(sub())).toEqual({ endpoint: 'https://push.example/abc', keys: { p256dh, auth } });
  });

  it('accepts only https endpoints without credentials', () => {
    expect(parsePushSubscription(sub({ endpoint: 'http://push.example/abc' }))).toBeUndefined();
    expect(parsePushSubscription(sub({ endpoint: 'ftp://push.example/abc' }))).toBeUndefined();
    expect(parsePushSubscription(sub({ endpoint: 'not a url' }))).toBeUndefined();
    expect(parsePushSubscription(sub({ endpoint: 'https://user:pw@push.example/abc' }))).toBeUndefined();
  });

  it('enforces the endpoint length limit', () => {
    const ok = `https://push.example/${'a'.repeat(2048 - 'https://push.example/'.length)}`;
    expect(ok).toHaveLength(2048);
    expect(parsePushSubscription(sub({ endpoint: ok }))).toBeDefined();
    expect(parsePushSubscription(sub({ endpoint: `${ok}a` }))).toBeUndefined();
  });

  it('enforces key shapes and lengths', () => {
    expect(parsePushSubscription(sub({ keys: { p256dh: 'B'.repeat(86), auth } }))).toBeUndefined();
    expect(parsePushSubscription(sub({ keys: { p256dh, auth: 'C'.repeat(23) } }))).toBeUndefined();
    expect(parsePushSubscription(sub({ keys: { p256dh: `${'B'.repeat(86)}+`, auth } }))).toBeUndefined();
    expect(parsePushSubscription(sub({ keys: { p256dh } }))).toBeUndefined();
    expect(parsePushSubscription(sub({ keys: null }))).toBeUndefined();
  });

  it('rejects non-JSON and non-object text', () => {
    for (const t of ['', '{', '[]', 'null', '42', '"x"']) expect(parsePushSubscription(t)).toBeUndefined();
  });
});

describe('push box', () => {
  it('round-trips and uses a fresh IV each time', async () => {
    const a = await encryptPushBox(secret, id, 'none');
    const b = await encryptPushBox(secret, id, 'none');
    expect(a).not.toBe(b);
    expect(await decryptPushBox(secret, id, a)).toEqual({ ok: true, value: 'none' });
  });

  it('rejects a short box, a non-base64url box and a wrong secret length', async () => {
    expect(await decryptPushBox(secret, id, '')).toEqual({ ok: false });
    expect(await decryptPushBox(secret, id, 'A'.repeat(37))).toEqual({ ok: false });
    expect(await decryptPushBox(secret, id, 'AAAA')).toEqual({ ok: false });
    const box = await encryptPushBox(secret, id, 'none');
    expect(await decryptPushBox(secret, id, `${box}+/=`)).toEqual({ ok: false });
    expect(await decryptPushBox(secret, id, `${box.slice(0, -1)}!`)).toEqual({ ok: false });
    expect(await decryptPushBox(new Uint8Array(16), id, box)).toEqual({ ok: false });
  });

  it('rejects a box replayed under another offer id', async () => {
    const box = await encryptPushBox(secret, id, 'none');
    expect(await decryptPushBox(secret, 'B'.repeat(43), box)).toEqual({ ok: false });
  });
});
