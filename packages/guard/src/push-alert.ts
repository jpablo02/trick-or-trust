// Pure helpers for the Web Push approval alert (wallet-push design, section 5).
// No I/O here: the production sender lives behind the `PushSender` seam.
import type { PushConfig, VapidKeys } from './push-config.js';
import type { PushSubscriptionJson } from './wire/push-box.js';

/** The only visible text of the alert. No purpose, amount or counterparty ever goes into a push. */
export const ALERT_TEXT = 'Your agent is waiting for your signature';

/** Time limit for one push send, in milliseconds. A timeout counts as `failed`. */
export const PUSH_TIMEOUT_MS = 5000;

/** `gone` = the push service answered 404 or 410 only. `failed` = everything else, including a timeout. */
export type PushResult = 'sent' | 'gone' | 'failed';

export interface PushSendRequest {
  readonly subscription: PushSubscriptionJson;
  readonly vapid: VapidKeys;
  readonly payload: string;
  readonly ttlSeconds: number;
}

export interface PushSender {
  send(req: PushSendRequest): Promise<PushResult>;
}

export type { PushConfig };

/** Optional Web Push dependency of `askOwner`. Absent means the Telegram-only flow. */
export interface PushDeps {
  readonly sender: PushSender;
  /** The stored subscription and VAPID keys, or `undefined` when there is no usable subscription. */
  readonly config: () => Promise<PushConfig | undefined>;
  /** Deletes `push-subscription.json`. */
  readonly forget: () => Promise<void>;
}

/** Telegram line sent once when the push service says the subscription is gone. */
export const FALLBACK_NOTICE = 'Wallet alerts stopped. Run ttt-pay connect again to turn them back on.';

export interface TelegramChoice {
  /** Send the Telegram approval message. */
  readonly approval: boolean;
  /** Send the Fallback_Notice once. */
  readonly fallbackNotice: boolean;
  /** Delete push-subscription.json. */
  readonly deleteSubscription: boolean;
}

/** The push data: the approval link only, nothing else. */
export function buildPushPayload(link: string): string {
  return JSON.stringify({ url: link });
}

/** TTL in whole seconds: the approval window, never negative. */
export function pushTtl(windowSeconds: number): number {
  const floored = Math.floor(windowSeconds);
  return Number.isFinite(floored) ? Math.max(0, floored) : 0;
}

/** What to do on Telegram for each push outcome. */
export function chooseTelegram(push: PushResult | 'absent'): TelegramChoice {
  switch (push) {
    case 'sent':
      return { approval: false, fallbackNotice: false, deleteSubscription: false };
    case 'gone':
      return { approval: true, fallbackNotice: true, deleteSubscription: true };
    case 'failed':
    case 'absent':
      return { approval: true, fallbackNotice: false, deleteSubscription: false };
  }
}
