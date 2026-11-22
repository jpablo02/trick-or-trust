// Test support only. The Wallet side of the flows, reproduced with the real Seal and the wire module.
// No UI and no passkey: the test picks the signing key, so it can play the Owner or an impostor.
import { issueBinding, signChallenge, type Challenge } from '@trick-or-trust/seal';
import { CompactSign, importJWK } from 'jose';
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
  /**
   * Parse the Approval_Link, fetch the Challenge, build a decline JWS and post it. `variant` builds the
   * invalid declines: `wrong_nonce`, `wrong_audience`, `unsigned` (alg none, empty signature) and
   * `malformed` (decline header, payload not JSON). `key` is the signer, so passing the attacker key gives a wrong-key decline.
   */
  decline(link: string, key: TestKey, variant?: DeclineVariant): Promise<WalletResult<{ challenge: Challenge; jws: string }>>;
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

export type DeclineVariant = 'valid' | 'wrong_nonce' | 'wrong_audience' | 'unsigned' | 'malformed' | 'truncated';

/** Decline type and payload as designed. The Seal has no decline signer yet, so jose signs it here. */
export const DECLINE_JWS_TYP = 'ttt-challenge-decline+jws';

async function buildDecline(challenge: Challenge, key: TestKey, variant: DeclineVariant): Promise<string> {
  // A decline header (so the Guard routes it to the decline verifier) with a payload that is not JSON.
  if (variant === 'malformed') {
    const header = Buffer.from(JSON.stringify({ alg: 'ES256', typ: DECLINE_JWS_TYP })).toString('base64url');
    return `${header}.bm90LWpzb24.c2ln`;
  }
  const payload = {
    nonce: variant === 'wrong_nonce' ? `${challenge.nonce}x` : challenge.nonce,
    aud: variant === 'wrong_audience' ? `${challenge.audience}x` : challenge.audience,
    purpose: challenge.purpose,
    decision: 'decline',
  };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  if (variant === 'unsigned') {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: DECLINE_JWS_TYP })).toString('base64url');
    return `${header}.${Buffer.from(bytes).toString('base64url')}.`;
  }
  const cryptoKey = await importJWK(key.privateJwk, 'ES256');
  const signed = await new CompactSign(bytes).setProtectedHeader({ alg: 'ES256', typ: DECLINE_JWS_TYP }).sign(cryptoKey);
  // truncated is a genuine decline with the end of the signature cut off.
  return variant === 'truncated' ? signed.slice(0, -12) : signed;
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
    async decline(link, key, variant = 'valid') {
      const target = parseApprovalLink(link);
      if (!target.ok) return fail('link', target.error);
      const challenge = await fetchChallenge(target.value.relay, target.value.id);
      if (!challenge.ok) return challenge;
      let jws: string;
      try {
        jws = await buildDecline(challenge.value, key, variant);
      } catch {
        return fail('sign', 'decline_failed');
      }
      const posted = await postResponse(target.value.relay, target.value.id, jws);
      if (!posted.ok) return posted;
      return { ok: true, value: { challenge: challenge.value, jws } };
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
