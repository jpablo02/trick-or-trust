// Production Web Push sender (wallet-push design, section 6). Edge code: the only place
// that talks to the `web-push` library. Tests inject a fake `PushSender` instead.
import webpush from 'web-push';
import type { VapidKeys } from './push-config.js';
import { PUSH_TIMEOUT_MS, type PushResult, type PushSender, type PushSendRequest } from './push-alert.js';

/** Fixed VAPID subject. The push service may use it to contact the sender; it holds no user data. */
export const VAPID_SUBJECT = 'mailto:alerts@trickortrust.invalid';

/** A fresh VAPID key pair (library function, no custom crypto). Used by `ttt-pay connect`. */
export function generateVapidKeys(): VapidKeys {
  const { publicKey, privateKey } = webpush.generateVAPIDKeys();
  return { publicKey, privateKey };
}

function statusOf(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const code = (value as { statusCode?: unknown }).statusCode;
  return typeof code === 'number' ? code : undefined;
}

/** 404 and 410 mean the subscription is gone for good, 2xx is sent, everything else failed. */
export function mapPushStatus(statusCode: number | undefined): PushResult {
  if (statusCode === 404 || statusCode === 410) return 'gone';
  if (statusCode !== undefined && statusCode >= 200 && statusCode < 300) return 'sent';
  return 'failed';
}

/**
 * Wraps `webpush.sendNotification`. Urgency is `high` and the call has a timeout.
 * The error object is dropped (it can echo the endpoint); only its status code is read.
 */
export function createWebPushSender(): PushSender {
  return {
    async send(req: PushSendRequest): Promise<PushResult> {
      try {
        const result = await webpush.sendNotification(
          { endpoint: req.subscription.endpoint, keys: { p256dh: req.subscription.keys.p256dh, auth: req.subscription.keys.auth } },
          req.payload,
          {
            vapidDetails: {
              subject: VAPID_SUBJECT,
              publicKey: req.vapid.publicKey,
              privateKey: req.vapid.privateKey,
            },
            TTL: req.ttlSeconds,
            urgency: 'high',
            timeout: PUSH_TIMEOUT_MS,
          },
        );
        return mapPushStatus(statusOf(result));
      } catch (error) {
        // web-push rejects non-2xx answers with a WebPushError that carries the status code.
        // Only 404 and 410 matter; any other throw is `failed`, even one that carries a 2xx code.
        const code = statusOf(error);
        return code === 404 || code === 410 ? 'gone' : 'failed';
      }
    },
  };
}
