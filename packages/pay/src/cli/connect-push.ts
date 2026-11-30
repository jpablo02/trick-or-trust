// Push step of `ttt-pay connect` (wallet-push design, section 4). Two helpers, both best effort:
//   preparePush  makes the VAPID keys, the Push_Secret and a third pairing code, and posts the third (push) offer.
//   receivePush  polls the push offer, decrypts the Wallet's box, validates the subscription and stores it.
// Neither helper ever throws or changes the binding or mandate outcome. The Push_Secret and the pairing code live in
// memory only. Nothing secret (secret, code, VAPID private key, subscription) is written to the output.
import { type VapidKeys } from '@trick-or-trust/guard';
import { decryptPushBox, parsePushSubscription } from '@trick-or-trust/guard/wire';
import { ensureVapidKeys, storePushSubscription } from '../push-store.js';
import type { CommandDeps } from './common.js';

const PUSH_BYTES = 32;

/** The two existing connect helpers, passed in so this module does not import `connect.ts` back. */
export interface ConnectPushIo {
  readonly postOffer: (deps: CommandDeps, relay: string, agentDid: string, pairingCode: string) => Promise<string | undefined>;
  readonly pollCredential: (
    deps: CommandDeps,
    relay: string,
    offerId: string,
    pairingCode: string,
    postedAt: number,
  ) => Promise<string | undefined>;
}

/** What `preparePush` keeps in memory for `receivePush`. `fields` goes into the Connect_Payload. */
export interface PreparedPush {
  readonly fields: { readonly pushId: string; readonly vapidKey: string; readonly pushSecret: string };
  readonly secret: Uint8Array;
  readonly pairingCode: string;
}

/** Returns `undefined` on any failure: the payload then has no push fields and alerts go to Telegram. */
export async function preparePush(
  deps: CommandDeps,
  io: ConnectPushIo,
  relay: string,
  storeDir: string,
  agentDid: string,
  generate: () => VapidKeys,
): Promise<PreparedPush | undefined> {
  try {
    const vapid = await ensureVapidKeys(deps.fs, storeDir, generate);
    if (!vapid.ok) return undefined;
    const secret = new Uint8Array(deps.random(PUSH_BYTES));
    const pairingCode = Buffer.from(deps.random(PUSH_BYTES)).toString('base64url');
    const pushId = await io.postOffer(deps, relay, agentDid, pairingCode);
    if (pushId === undefined) return undefined;
    return { fields: { pushId, vapidKey: vapid.publicKey, pushSecret: Buffer.from(secret).toString('base64url') }, secret, pairingCode };
  } catch {
    return undefined;
  }
}

/**
 * Polls the push offer up to the mandate deadline (`postedAt + CONNECT_TIMEOUT_MS`), decrypts and stores the subscription.
 * Returns true when a new subscription was stored. Every other outcome returns false and keeps any earlier subscription.
 */
export async function receivePush(
  deps: CommandDeps,
  io: ConnectPushIo,
  relay: string,
  storeDir: string,
  prepared: PreparedPush,
  postedAt: number,
): Promise<boolean> {
  try {
    const box = await io.pollCredential(deps, relay, prepared.fields.pushId, prepared.pairingCode, postedAt);
    if (box === undefined) return false;
    const plain = await decryptPushBox(prepared.secret, prepared.fields.pushId, box);
    if (!plain.ok) return false;
    const parsed = parsePushSubscription(plain.value);
    if (parsed === undefined || parsed === 'none') return false;
    return (await storePushSubscription(deps.fs, storeDir, parsed)).ok;
  } catch {
    return false;
  }
}
