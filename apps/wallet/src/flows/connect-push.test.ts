import { decryptPushBox, encodeConnectPayload } from '@trick-or-trust/guard/wire';
import type { ConnectPayload } from '@trick-or-trust/guard/wire';
import { jwkToDid } from '@trick-or-trust/seal';
import type { Did, PublicJwk } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { prepareConnectOffer } from './connect.js';
import type { ConnectOffer } from './connect.js';
import { subscribeAndSend, turnOnAlerts } from './connect-push.js';
import type { AlertPermission } from './connect-push.js';

const NOW = 1_700_000_000_000;
const RELAY = 'https://relay.example';
const HOSTS: ReadonlySet<string> = new Set([RELAY]);
const PUSH_ID = 'C'.repeat(43);

const toB64Url = (b: Uint8Array): string =>
  btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const SECRET_BYTES = new Uint8Array(32).map((_, i) => i + 1);
const SECRET = toB64Url(SECRET_BYTES);
const VAPID_BYTES = new Uint8Array(65).map((_, i) => (i === 0 ? 4 : i));
const VAPID = toB64Url(VAPID_BYTES);
const SUB = { endpoint: 'https://push.example/abc', keys: { p256dh: 'P'.repeat(87), auth: 'A'.repeat(22) } };

async function newDid(): Promise<Did> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

const payloadFor = (did: string, over: Partial<ConnectPayload> = {}): string =>
  encodeConnectPayload({
    did,
    relay: RELAY,
    bindingId: 'A'.repeat(43),
    mandateId: 'B'.repeat(43),
    payer: `0x${'a'.repeat(40)}`,
    counterparty: 'https://shop.example',
    maxPerPayment: '20000',
    maxPerDay: '100000',
    days: '90',
    ...over,
  });

async function offerWithPush(): Promise<ConnectOffer> {
  const [agent, owner] = [await newDid(), await newDid()];
  const r = prepareConnectOffer(
    payloadFor(agent, { pushId: PUSH_ID, vapidKey: VAPID, pushSecret: SECRET }),
    HOSTS,
    owner,
    true,
    NOW,
  );
  if (!r.ok) throw new Error('offer');
  return r.value;
}

interface Posted {
  url: string;
  headers: unknown;
  body: string;
}

function harness(opts: { permission: AlertPermission; subscribe?: () => Promise<unknown>; status?: number; throws?: boolean }) {
  const posts: Posted[] = [];
  const subscribed: Uint8Array[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    posts.push({ url, headers: init.headers, body: String(init.body) });
    if (opts.throws === true) throw new Error('network');
    return new Response(null, { status: opts.status ?? 202 });
  }) as unknown as typeof fetch;
  const deps = {
    notification: { current: () => opts.permission, request: async () => opts.permission },
    push: {
      subscribe: async (key: Uint8Array) => {
        subscribed.push(key);
        return (opts.subscribe ?? (async () => SUB))();
      },
    },
    fetch: fetchFn,
  };
  return { deps, posts, subscribed };
}

async function plaintextOf(post: Posted): Promise<string> {
  const { credential } = JSON.parse(post.body) as { credential: string };
  const r = await decryptPushBox(SECRET_BYTES, PUSH_ID, credential);
  if (!r.ok) throw new Error('decrypt');
  return r.value;
}

describe('prepareConnectOffer push field', () => {
  it('fills push from the payload', async () => {
    expect((await offerWithPush()).push).toEqual({ id: PUSH_ID, vapidKey: VAPID, secret: SECRET });
  });

  it('an old payload has no push field and no alert steps', async () => {
    const [agent, owner] = [await newDid(), await newDid()];
    const r = prepareConnectOffer(payloadFor(agent), HOSTS, owner, true, NOW);
    if (!r.ok) throw new Error('offer');
    expect('push' in r.value).toBe(false);
    const h = harness({ permission: 'granted' });
    expect(await subscribeAndSend(r.value, h.deps)).toBe('post_failed');
    expect(h.posts).toHaveLength(0);
    expect(h.subscribed).toHaveLength(0);
  });
});

describe('subscribeAndSend', () => {
  it('granted: subscribes with the VAPID key and posts the encrypted subscription', async () => {
    const h = harness({ permission: 'granted' });
    expect(await subscribeAndSend(await offerWithPush(), h.deps)).toBe('sent');
    expect(h.subscribed[0]).toEqual(VAPID_BYTES);
    expect(h.posts).toHaveLength(1);
    expect(h.posts[0]?.url).toBe(`${RELAY}/v1/bindings/${PUSH_ID}/credential`);
    expect(JSON.parse(await plaintextOf(h.posts[0] as Posted))).toEqual(SUB);
  });

  it('denied: posts an encrypted none and never subscribes', async () => {
    const h = harness({ permission: 'denied' });
    expect(await subscribeAndSend(await offerWithPush(), h.deps)).toBe('none_sent');
    expect(h.subscribed).toHaveLength(0);
    expect(await plaintextOf(h.posts[0] as Posted)).toBe('none');
  });

  it('subscribe error: posts an encrypted none', async () => {
    const h = harness({
      permission: 'granted',
      subscribe: async () => {
        throw new Error('no push');
      },
    });
    expect(await subscribeAndSend(await offerWithPush(), h.deps)).toBe('none_sent');
    expect(await plaintextOf(h.posts[0] as Posted)).toBe('none');
  });

  it('POST failure is swallowed (status and network error)', async () => {
    const offer = await offerWithPush();
    expect(await subscribeAndSend(offer, harness({ permission: 'granted', status: 500 }).deps)).toBe('post_failed');
    expect(await subscribeAndSend(offer, harness({ permission: 'granted', throws: true }).deps)).toBe('post_failed');
  });

  it('the Push_Secret appears in no URL, header or body', async () => {
    const h = harness({ permission: 'granted' });
    await subscribeAndSend(await offerWithPush(), h.deps);
    const bytesText = Array.from(SECRET_BYTES).join(',');
    for (const p of h.posts) {
      for (const text of [p.url, JSON.stringify(p.headers), p.body]) {
        expect(text).not.toContain(SECRET);
        expect(text).not.toContain(encodeURIComponent(SECRET));
        expect(text).not.toContain(bytesText);
      }
    }
  });
});

describe('turnOnAlerts', () => {
  it('returns the permission, and denied when the request throws', async () => {
    const ok = harness({ permission: 'granted' });
    expect(await turnOnAlerts(ok.deps)).toBe('granted');
    const bad = { notification: { current: () => 'default' as const, request: async () => Promise.reject(new Error('x')) } };
    expect(await turnOnAlerts(bad)).toBe('denied');
  });
});
