// Test support only. The Wallet side of the flows, reproduced with the real Seal and the wire module.
// No UI and no passkey: the test picks the signing key, so it can play the Owner or an impostor.
import { issueBinding, signChallenge, type Challenge } from '@trick-or-trust/seal';
import type { Clock, Network } from '../deps.js';
import type { TestKey } from '../testing/keys.js';
import { decodeBindPayload, isChallengeId, parseApprovalLink } from '../wire/index.js';

const TIMEOUT_MS = 5000;

export type WalletFailure =
  | { readonly ok: false; readonly stage: 'link' | 'fetch' | 'sign' | 'post' | 'issue' | 'payload'; readonly detail: string };
export type WalletResult<T> = { readonly ok: true; readonly value: T } | WalletFailure;

export interface WalletDouble {
  /** Parse the Approval_Link, fetch the Challenge, sign it with `key`, post the response. */
  approve(link: string, key: TestKey): Promise<WalletResult<{ challenge: Challenge; jws: string }>>;
  /** Fetch the Challenge only (the Relay serves it until a response arrives). */
  fetchChallenge(relay: string, id: string): Promise<WalletResult<Challenge>>;
  /** Post an already signed response. */
  postResponse(relay: string, id: string, jws: string): Promise<WalletResult<number>>;
  /** Issue a Binding_Credential for `agentDid`, signed by `ownerKey`, valid for `ttlMs` from now. */
  issueBinding(ownerKey: TestKey, agentDid: string, ttlMs: number): Promise<WalletResult<string>>;
  /** Deliver a credential to a Binding_Offer on the Relay. Returns the HTTP status. */
  deliverCredential(relay: string, offerId: string, credential: string): Promise<WalletResult<number>>;
  /** Decode a scanned QR payload, issue a binding for its agent DID and deliver it. */
  bindFromPayload(payload: string, ownerKey: TestKey, ttlMs: number): Promise<WalletResult<string>>;
}

const fail = (stage: WalletFailure['stage'], detail: string): WalletFailure => ({ ok: false, stage, detail });
const base = (origin: string): string => origin.replace(/\/+$/, '');

export function createWalletDouble(deps: { net: Network; clock: Clock }): WalletDouble {
  const { net, clock } = deps;

  async function fetchChallenge(relay: string, id: string): Promise<WalletResult<Challenge>> {
    if (!isChallengeId(id)) return fail('fetch', 'bad_id');
    try {
      const res = await net.request({ method: 'GET', url: `${base(relay)}/v1/challenges/${id}`, timeoutMs: TIMEOUT_MS });
      if (res.status !== 200) return fail('fetch', `http_${res.status}`);
      const parsed = (JSON.parse(res.body) as { challenge?: Challenge }).challenge;
      if (parsed === undefined) return fail('fetch', 'no_challenge');
      return { ok: true, value: parsed };
    } catch {
      return fail('fetch', 'transport');
    }
  }

  async function postResponse(relay: string, id: string, jws: string): Promise<WalletResult<number>> {
    try {
      const res = await net.request({
        method: 'POST',
        url: `${base(relay)}/v1/challenges/${id}/response`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jws }),
        timeoutMs: TIMEOUT_MS,
      });
      return res.status === 202 ? { ok: true, value: res.status } : fail('post', `http_${res.status}`);
    } catch {
      return fail('post', 'transport');
    }
  }

  async function issue(ownerKey: TestKey, agentDid: string, ttlMs: number): Promise<WalletResult<string>> {
    const now = clock.now();
    const issued = await issueBinding({ ownerKey: ownerKey.signer, agentDid, expiresAt: now + ttlMs }, { clock: () => now });
    return issued.ok ? { ok: true, value: issued.value.credential } : fail('issue', issued.reason);
  }

  async function deliverCredential(relay: string, offerId: string, credential: string): Promise<WalletResult<number>> {
    try {
      const res = await net.request({
        method: 'POST',
        url: `${base(relay)}/v1/bindings/${offerId}/credential`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ credential }),
        timeoutMs: TIMEOUT_MS,
      });
      return res.status === 202 ? { ok: true, value: res.status } : fail('post', `http_${res.status}`);
    } catch {
      return fail('post', 'transport');
    }
  }

  return {
    fetchChallenge,
    postResponse,
    issueBinding: issue,
    deliverCredential,
    async approve(link, key) {
      const target = parseApprovalLink(link);
      if (!target.ok) return fail('link', target.error);
      const challenge = await fetchChallenge(target.value.relay, target.value.id);
      if (!challenge.ok) return challenge;
      const signed = await signChallenge({ ownerKey: key.signer, challenge: challenge.value });
      if (!signed.ok) return fail('sign', signed.reason);
      const posted = await postResponse(target.value.relay, target.value.id, signed.value.jws);
      if (!posted.ok) return posted;
      return { ok: true, value: { challenge: challenge.value, jws: signed.value.jws } };
    },
    async bindFromPayload(payload, ownerKey, ttlMs) {
      const decoded = decodeBindPayload(payload);
      if (!decoded.ok) return fail('payload', decoded.error);
      const credential = await issue(ownerKey, decoded.value.did, ttlMs);
      if (!credential.ok) return credential;
      const delivered = await deliverCredential(decoded.value.relay, decoded.value.id, credential.value);
      return delivered.ok ? credential : delivered;
    },
  };
}
