import { describe, expect, it } from 'vitest';
import { PUSH_SUBSCRIPTION_FILE, readPushConfig, VAPID_FILE } from './push-config.js';
import { createMemoryFs } from './testing/fs.js';

const DIR = '/store';
const P256DH = 'B'.repeat(87);
const AUTH = 'a'.repeat(22);
const subscription = { endpoint: 'https://push.example.test/send/abc', keys: { p256dh: P256DH, auth: AUTH } };
const vapid = { v: 1, publicKey: 'pub-key', privateKey: 'priv-key' };

function setup(files: { vapid?: string; sub?: string }) {
  const fs = createMemoryFs();
  if (files.vapid !== undefined) fs.seedFile(`${DIR}/${VAPID_FILE}`, files.vapid, 0o600);
  if (files.sub !== undefined) fs.seedFile(`${DIR}/${PUSH_SUBSCRIPTION_FILE}`, files.sub, 0o600);
  return fs;
}

describe('readPushConfig', () => {
  it('uses the documented file names', () => {
    expect(VAPID_FILE).toBe('vapid-keys.json');
    expect(PUSH_SUBSCRIPTION_FILE).toBe('push-subscription.json');
  });

  it('returns the subscription and VAPID keys from valid files', async () => {
    const fs = setup({ vapid: JSON.stringify(vapid), sub: JSON.stringify({ v: 1, subscription }) });
    expect(await readPushConfig(fs, DIR)).toEqual({
      subscription,
      vapid: { publicKey: 'pub-key', privateKey: 'priv-key' },
    });
  });

  it('returns undefined when the subscription file is missing', async () => {
    expect(await readPushConfig(setup({ vapid: JSON.stringify(vapid) }), DIR)).toBeUndefined();
  });

  it('returns undefined when the VAPID file is missing', async () => {
    expect(await readPushConfig(setup({ sub: JSON.stringify({ v: 1, subscription }) }), DIR)).toBeUndefined();
  });

  it('returns undefined for corrupt JSON in either file', async () => {
    expect(await readPushConfig(setup({ vapid: '{nope', sub: JSON.stringify({ v: 1, subscription }) }), DIR)).toBeUndefined();
    expect(await readPushConfig(setup({ vapid: JSON.stringify(vapid), sub: '{nope' }), DIR)).toBeUndefined();
  });

  it('returns undefined for an invalid subscription or wrong version', async () => {
    const bad = { endpoint: 'http://push.example.test/x', keys: { p256dh: P256DH, auth: AUTH } };
    expect(await readPushConfig(setup({ vapid: JSON.stringify(vapid), sub: JSON.stringify({ v: 1, subscription: bad }) }), DIR)).toBeUndefined();
    expect(await readPushConfig(setup({ vapid: JSON.stringify(vapid), sub: JSON.stringify({ v: 2, subscription }) }), DIR)).toBeUndefined();
    expect(await readPushConfig(setup({ vapid: JSON.stringify({ ...vapid, v: 2 }), sub: JSON.stringify({ v: 1, subscription }) }), DIR)).toBeUndefined();
    expect(await readPushConfig(setup({ vapid: JSON.stringify({ v: 1, publicKey: 'x' }), sub: JSON.stringify({ v: 1, subscription }) }), DIR)).toBeUndefined();
  });
});
