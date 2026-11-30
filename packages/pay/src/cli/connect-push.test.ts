// Unit tests for the push step of `ttt-pay connect` (wallet-push task 7.2, Requirements 1.1-1.4, 2.1, 2.2, 2.4, 4.1-4.5, 8.1).
import { PUSH_SUBSCRIPTION_FILE, VAPID_FILE } from '@trick-or-trust/guard';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  makePushCredentials,
  pushOfferId,
  PUSH_STORE,
  runPushConnect,
  type PushCredentials,
  type PushOfferBehaviour,
} from '../testing/connect-push-world.js';
import { CONNECT_MESSAGES } from './connect.js';

const sub = (tag: string) => ({ endpoint: `https://push.example/${tag}`, keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } });
const SUB_PATH = `${PUSH_STORE}/${PUSH_SUBSCRIPTION_FILE}`;
const EARLIER = `${JSON.stringify({ v: 1, subscription: sub('earlier') })}\n`;

let creds: PushCredentials;
beforeAll(async () => {
  creds = await makePushCredentials();
});

const run = (push: PushOfferBehaviour, seed?: Record<string, string>) =>
  runPushConnect(creds, { push, ...(seed !== undefined ? { seed } : {}) });

describe('the third offer', () => {
  it('is posted after the first two, with its own 43-character code, and its id goes into the payload', async () => {
    const r = await run({ kind: 'box', plaintext: JSON.stringify(sub('new')) });
    expect(r.code).toBe(0);
    expect(r.posts).toHaveLength(3);
    const codes = r.posts.map((p) => p.pairingCode);
    expect(codes[2]).toHaveLength(43);
    expect(new Set(codes).size).toBe(3);
    expect(r.posts.every((p) => p.agentDid === creds.agent.did)).toBe(true);
    expect(r.payload?.pushId).toBe(pushOfferId(2));
    expect(r.payload?.pushSecret).toHaveLength(43);
    expect(r.payload?.vapidKey).toHaveLength(87);
    // The push offer is polled with its own code.
    expect(r.polls.filter((p) => p.id === pushOfferId(2)).every((p) => p.code === codes[2])).toBe(true);
  });

  it('stores the VAPID keys (0600) and the decrypted subscription (0600), and prints the alerts-on line', async () => {
    const r = await run({ kind: 'box', plaintext: JSON.stringify(sub('new')) });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.world.fs.text(SUB_PATH) ?? '{}')).toEqual({ v: 1, subscription: sub('new') });
    expect(r.world.fs.files.get(SUB_PATH)?.mode).toBe(0o600);
    expect(r.world.fs.files.get(`${PUSH_STORE}/${VAPID_FILE}`)?.mode).toBe(0o600);
    expect(r.stdout).toContain(CONNECT_MESSAGES.connected);
    expect(r.stdout).toContain(CONNECT_MESSAGES.alertsOn);
    expect(r.stdout).not.toContain(CONNECT_MESSAGES.alertsTelegram);
  });

  it('replaces an earlier stored subscription', async () => {
    const r = await run({ kind: 'box', plaintext: JSON.stringify(sub('new')) }, { [PUSH_SUBSCRIPTION_FILE]: EARLIER });
    expect(JSON.parse(r.world.fs.text(SUB_PATH) ?? '{}').subscription).toEqual(sub('new'));
  });

  it('reuses an existing VAPID file byte for byte', async () => {
    const text = `${JSON.stringify({ v: 1, publicKey: `B${'x'.repeat(86)}`, privateKey: 'private-stored' })}\n`;
    const r = await run({ kind: 'never' }, { [VAPID_FILE]: text });
    expect(r.world.fs.text(`${PUSH_STORE}/${VAPID_FILE}`)).toBe(text);
    expect(r.payload?.vapidKey).toBe(`B${'x'.repeat(86)}`);
  });
});

describe('a Relay refusal', () => {
  it('omits the three push fields, prints the Telegram line and still connects with exit 0', async () => {
    const r = await run({ kind: 'refuse' });
    expect(r.code).toBe(0);
    expect(r.payload).toBeDefined();
    expect(r.payload?.pushId).toBeUndefined();
    expect(r.payload?.vapidKey).toBeUndefined();
    expect(r.payload?.pushSecret).toBeUndefined();
    expect(r.stdout).toContain(CONNECT_MESSAGES.alertsTelegram);
    expect(r.stdout).toContain(CONNECT_MESSAGES.connected);
    expect(r.world.fs.text(SUB_PATH)).toBeUndefined();
  });
});

describe.each([
  ['none', { kind: 'box', plaintext: 'none' } as PushOfferBehaviour],
  ['a timeout', { kind: 'never' } as PushOfferBehaviour],
  ['a box under another secret', { kind: 'wrong-secret', plaintext: JSON.stringify(sub('x')) } as PushOfferBehaviour],
  ['a box that is not base64url', { kind: 'raw', credential: 'not a box!' } as PushOfferBehaviour],
  ['an invalid subscription', { kind: 'box', plaintext: JSON.stringify({ endpoint: 'http://push.example/x', keys: sub('x').keys }) } as PushOfferBehaviour],
])('%s', (_name, behaviour) => {
  it('keeps the earlier subscription, prints the Telegram line, and leaves binding, mandate and exit code alone', async () => {
    const r = await run(behaviour, { [PUSH_SUBSCRIPTION_FILE]: EARLIER });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(CONNECT_MESSAGES.connected);
    expect(r.stdout).toContain(CONNECT_MESSAGES.alertsTelegram);
    expect(r.stderr).toBe('');
    expect(r.world.fs.text(SUB_PATH)).toBe(EARLIER);
  });
});

describe('secrets at rest', () => {
  it('never writes the Push_Secret or any pairing code to the store directory', async () => {
    const r = await run({ kind: 'box', plaintext: JSON.stringify(sub('new')) });
    const secret = r.payload?.pushSecret as string;
    const hex = Buffer.from(secret, 'base64url').toString('hex');
    for (const [path, file] of r.world.fs.files) {
      expect(file.data, path).not.toContain(secret);
      expect(file.data, path).not.toContain(hex);
      for (const p of r.posts) expect(file.data, path).not.toContain(p.pairingCode);
    }
  });
});
