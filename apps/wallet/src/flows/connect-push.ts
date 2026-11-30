import { encryptPushBox } from '@trick-or-trust/guard/wire';
import { postCredential } from './connect.js';
import type { ConnectOffer } from './connect.js';

export type AlertPermission = 'granted' | 'denied' | 'default';

/** The browser notification permission, injected so the flow runs without a browser. */
export interface NotificationPort {
  request(): Promise<AlertPermission>;
  current(): AlertPermission;
}

/** The browser push subscription, injected. `vapidKey` is the 65-byte public key as bytes. */
export interface PushPort {
  subscribe(vapidKey: Uint8Array): Promise<unknown>;
}

export interface SubscribeAndSendDeps {
  notification: NotificationPort;
  push: PushPort;
  /** The host-guarded fetch from the app context (the one `postCredential` uses). */
  fetch: typeof fetch;
  timeoutMs?: number;
}

export type AlertOutcome = 'sent' | 'none_sent' | 'post_failed';

function decodeBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** The real browser notification permission. Unsupported browsers read as `denied`. */
export function browserNotificationPort(): NotificationPort {
  const supported = (): boolean => typeof Notification !== 'undefined';
  return {
    current: () => (supported() ? (Notification.permission as AlertPermission) : 'denied'),
    request: async () => (supported() ? ((await Notification.requestPermission()) as AlertPermission) : 'denied'),
  };
}

/** The real browser push subscription through the ready service worker. */
export function browserPushPort(): PushPort {
  return {
    subscribe: async (vapidKey) => {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: vapidKey as BufferSource,
      });
      return subscription.toJSON();
    },
  };
}

/** Asks for the notification permission (the "Turn on alerts" tap). Never throws. */
export async function turnOnAlerts(deps: Pick<SubscribeAndSendDeps, 'notification'>): Promise<AlertPermission> {
  try {
    return await deps.notification.request();
  } catch {
    return 'denied';
  }
}

/**
 * Subscribes with the payload's VAPID key, encrypts the subscription (or `none`) with the Push_Secret
 * and posts it to the Push_Offer. Never throws and never changes the connect outcome (Requirements 3.3 to 3.7).
 * The secret is used only as the encryption key: it is in no URL, header or body.
 */
export async function subscribeAndSend(offer: ConnectOffer, deps: SubscribeAndSendDeps): Promise<AlertOutcome> {
  const push = offer.push;
  if (push === undefined) return 'post_failed';
  try {
    const secret = decodeBase64Url(push.secret);
    let plaintext = 'none';
    try {
      if (deps.notification.current() === 'granted') {
        const subscription = await deps.push.subscribe(decodeBase64Url(push.vapidKey));
        plaintext = JSON.stringify(subscription);
      }
    } catch {
      plaintext = 'none';
    }
    const box = await encryptPushBox(secret, push.id, plaintext);
    const posted = await postCredential(offer.relayOrigin, push.id, box, deps);
    if (!posted.ok) return 'post_failed';
    return plaintext === 'none' ? 'none_sent' : 'sent';
  } catch {
    return 'post_failed';
  }
}
