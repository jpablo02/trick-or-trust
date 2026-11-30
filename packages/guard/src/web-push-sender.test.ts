import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('web-push', () => ({ default: { sendNotification: vi.fn() } }));

import webpush from 'web-push';
import { PUSH_TIMEOUT_MS, type PushSendRequest } from './push-alert.js';
import { createWebPushSender, VAPID_SUBJECT } from './web-push-sender.js';

const ENDPOINT = 'https://push.example.test/send/SECRET-ENDPOINT-TOKEN';
const P256DH = 'P'.repeat(87);
const AUTH = 'A'.repeat(22);
const PRIVATE = 'PRIVATE-VAPID-KEY';

const req: PushSendRequest = {
  subscription: { endpoint: ENDPOINT, keys: { p256dh: P256DH, auth: AUTH } },
  vapid: { publicKey: 'PUBLIC-VAPID-KEY', privateKey: PRIVATE },
  payload: '{"url":"https://wallet.example.test/a"}',
  ttlSeconds: 90,
};

const send = vi.mocked(webpush.sendNotification);

function leaks(text: string): boolean {
  return [ENDPOINT, 'SECRET-ENDPOINT-TOKEN', P256DH, AUTH, PRIVATE].some((s) => text.includes(s));
}

beforeEach(() => {
  send.mockReset();
});

describe('createWebPushSender', () => {
  it('passes TTL, urgency high, timeout and VAPID details', async () => {
    send.mockResolvedValue({ statusCode: 201, body: '', headers: {} });
    await createWebPushSender().send(req);
    const [sub, payload, options] = send.mock.calls[0]!;
    expect(sub).toEqual(req.subscription);
    expect(payload).toBe(req.payload);
    expect(options).toEqual({
      vapidDetails: { subject: VAPID_SUBJECT, publicKey: 'PUBLIC-VAPID-KEY', privateKey: PRIVATE },
      TTL: 90,
      urgency: 'high',
      timeout: PUSH_TIMEOUT_MS,
    });
  });

  it.each([200, 201, 202, 299])('maps %i to sent', async (statusCode) => {
    send.mockResolvedValue({ statusCode, body: '', headers: {} });
    expect(await createWebPushSender().send(req)).toBe('sent');
  });

  it.each([404, 410])('maps a rejection with status %i to gone', async (statusCode) => {
    send.mockRejectedValue(Object.assign(new Error(`failed at ${ENDPOINT}`), { statusCode, endpoint: ENDPOINT }));
    expect(await createWebPushSender().send(req)).toBe('gone');
  });

  it.each([300, 400, 401, 403, 413, 429, 500, 503])('maps status %i to failed', async (statusCode) => {
    send.mockRejectedValue(Object.assign(new Error('x'), { statusCode }));
    expect(await createWebPushSender().send(req)).toBe('failed');
  });

  it('maps a resolved non-2xx status to failed', async () => {
    send.mockResolvedValue({ statusCode: 500, body: '', headers: {} });
    expect(await createWebPushSender().send(req)).toBe('failed');
  });

  it('maps a throw without a status (network error, timeout) to failed', async () => {
    send.mockRejectedValue(new Error(`socket hang up ${ENDPOINT}`));
    expect(await createWebPushSender().send(req)).toBe('failed');
  });

  it('maps a non-object throw to failed', async () => {
    send.mockRejectedValue('boom');
    expect(await createWebPushSender().send(req)).toBe('failed');
  });

  it('writes no endpoint or key to the console or to the result', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      send.mockRejectedValueOnce(Object.assign(new Error(ENDPOINT + PRIVATE), { statusCode: 410 }));
      send.mockRejectedValueOnce(new Error(ENDPOINT + AUTH));
      send.mockResolvedValueOnce({ statusCode: 201, body: ENDPOINT, headers: {} });
      const results = [
        await createWebPushSender().send(req),
        await createWebPushSender().send(req),
        await createWebPushSender().send(req),
      ];
      const written = [...spies, stdout, stderr].flatMap((s) => s.mock.calls.map((c) => c.map(String).join(' ')));
      expect(results).toEqual(['gone', 'failed', 'sent']);
      expect(leaks(results.join(' '))).toBe(false);
      expect(written.filter(leaks)).toEqual([]);
    } finally {
      for (const s of [...spies, stdout, stderr]) s.mockRestore();
    }
  });
});
