/**
 * OID4VCI pre-authorized code issuance (Requirements 6.1 to 6.8, 7.1 to 7.7, 7.9, 7.10, 7.14).
 *
 * Steps 1 to 6 of the design: metadata, token, nonce, unlock, proof, credential request.
 * Task 10.2 wraps `obtainCredential` in the nonce retry; task 10.3 replaces `verifyAndStorePerson`.
 * All network access goes through the injected host-guarded `deps.fetch`.
 */
import {
  emptyRevocationList,
  isPublicJwk,
  jwkToDid,
  signProofJwt,
  verifyPersonPresentation,
} from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import type { WalletConfig } from '../config.js';
import { createOwnerSigner } from '../signer.js';
import type { KeyStore } from '../store/types.js';
import type { UnlockGate } from '../unlock/gate.js';
import type { GrantLedger } from '../unlock/grant-ledger.js';
import { PRE_AUTHORIZED_GRANT, checkOfferIssuer } from './offer.js';
import type { CredentialOffer } from './offer.js';

export const METADATA_TIMEOUT_MS = 10_000;
export const REQUEST_TIMEOUT_MS = 30_000;
export const MAX_RETRIES_PER_OFFER = 3;

export interface IssuanceDeps {
  config: WalletConfig;
  fetch: typeof fetch;
  gate: UnlockGate;
  ledger: GrantLedger;
  store: KeyStore;
  clock: () => number;
}

export interface IssuanceHooks {
  confirmReplace(): Promise<boolean>;
}

export type IssuanceStage =
  | 'offer'
  | 'metadata'
  | 'token'
  | 'nonce'
  | 'unlock'
  | 'sign'
  | 'credential'
  | 'verify'
  | 'store';

export type IssuanceResult =
  | { ok: true; credentialId: string }
  | { ok: false; stage: IssuanceStage; code: string; retryable: boolean };

type Failure = Extract<IssuanceResult, { ok: false }>;
type Step<T> = { ok: true; value: T } | Failure;

const failure = (stage: IssuanceStage, code: string, retryable = false): Failure => ({
  ok: false,
  stage,
  code,
  retryable,
});

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Attempts per offer object; the first run is attempt 1, then at most 3 retries. */
const attempts = new WeakMap<CredentialOffer, number>();

type HttpOutcome =
  | { kind: 'response'; status: number; body: unknown; jsonOk: boolean }
  | { kind: 'failed'; code: 'timeout' | 'network' | 'host_not_allowed' };

/** One request with a hard timeout. Never throws. The body is parsed as JSON when possible. */
async function http(
  deps: IssuanceDeps,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<HttpOutcome> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort(new Error('timeout'));
      resolve('timeout');
    }, timeoutMs);
  });
  const work = (async (): Promise<HttpOutcome> => {
    const res = await deps.fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    try {
      return { kind: 'response', status: res.status, body: JSON.parse(text) as unknown, jsonOk: true };
    } catch {
      return { kind: 'response', status: res.status, body: undefined, jsonOk: false };
    }
  })();
  // A late rejection after the timeout won must not become unhandled.
  work.catch(() => undefined);
  try {
    const winner = await Promise.race([work, timeout]);
    if (winner === 'timeout') return { kind: 'failed', code: 'timeout' };
    return winner;
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    return { kind: 'failed', code: name === 'HostNotAllowedError' ? 'host_not_allowed' : 'network' };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const errorCode = (outcome: Extract<HttpOutcome, { kind: 'response' }>): string => {
  const { body } = outcome;
  if (isRecord(body) && typeof body['error'] === 'string' && body['error'] !== '') {
    return body['error'].slice(0, 64);
  }
  return `http_${outcome.status}`;
};

const originOf = (value: string): string | undefined => {
  try {
    const origin = new URL(value).origin;
    return origin === 'null' ? undefined : origin;
  } catch {
    return undefined;
  }
};

const trimSlash = (s: string): string => s.replace(/\/+$/, '');

interface Endpoints {
  credentialEndpoint: string;
  nonceEndpoint: string;
  tokenEndpoint: string;
}

/** GET a metadata document: 10 s, JSON object required. Failures are retryable (Requirement 6.6). */
async function getMetadata(deps: IssuanceDeps, url: string): Promise<Step<Record<string, unknown>>> {
  const out = await http(deps, url, { method: 'GET', headers: { accept: 'application/json' } }, METADATA_TIMEOUT_MS);
  if (out.kind === 'failed') return failure('metadata', out.code, out.code !== 'host_not_allowed');
  if (out.status < 200 || out.status > 299) return failure('metadata', errorCode(out), true);
  if (!out.jsonOk || !isRecord(out.body)) return failure('metadata', 'invalid_json', true);
  return { ok: true, value: out.body };
}

const asString = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** Step 1: allow-list check, issuer metadata, auth-server metadata, equality and origin checks. */
async function discoverEndpoints(
  offer: CredentialOffer,
  deps: IssuanceDeps,
  hosts: ReadonlySet<string>,
): Promise<Step<Endpoints>> {
  const allowed = checkOfferIssuer(offer, hosts);
  if (!allowed.ok) return failure('offer', 'issuer_not_allowed');
  const issuer = offer.credential_issuer;
  const isAllowed = (url: string): boolean => {
    const origin = originOf(url);
    return origin !== undefined && hosts.has(origin);
  };

  const issuerMeta = await getMetadata(deps, `${trimSlash(issuer)}/.well-known/openid-credential-issuer`);
  if (!issuerMeta.ok) return issuerMeta;
  const meta = issuerMeta.value;
  // Equality first: nothing else is requested from a mismatched issuer (Requirement 6.4).
  if (meta['credential_issuer'] !== issuer) return failure('metadata', 'issuer_mismatch');

  const credentialEndpoint = asString(meta['credential_endpoint']);
  if (credentialEndpoint === undefined) return failure('metadata', 'missing_credential_endpoint');
  const nonceEndpoint = asString(meta['nonce_endpoint']);
  if (nonceEndpoint === undefined) return failure('metadata', 'missing_nonce_endpoint');
  const servers = meta['authorization_servers'];
  const authServer = Array.isArray(servers) ? asString(servers[0]) : servers === undefined ? issuer : undefined;
  if (authServer === undefined) return failure('metadata', 'missing_authorization_server');

  if (!isAllowed(credentialEndpoint) || !isAllowed(nonceEndpoint) || !isAllowed(authServer)) {
    return failure('metadata', 'endpoint_not_allowed');
  }

  const authMeta = await getMetadata(deps, `${trimSlash(authServer)}/.well-known/oauth-authorization-server`);
  if (!authMeta.ok) return authMeta;
  const tokenEndpoint = asString(authMeta.value['token_endpoint']);
  if (tokenEndpoint === undefined) return failure('metadata', 'missing_token_endpoint');
  if (!isAllowed(tokenEndpoint)) return failure('metadata', 'endpoint_not_allowed');

  return { ok: true, value: { credentialEndpoint, nonceEndpoint, tokenEndpoint } };
}

/** Maps a failed 30 s call to a stage failure (Requirements 7.9, 7.10). */
const requestFailure = (stage: IssuanceStage, out: HttpOutcome): Failure | undefined => {
  if (out.kind === 'failed') return failure(stage, out.code === 'host_not_allowed' ? out.code : 'unreachable');
  if (out.status < 200 || out.status > 299) return failure(stage, errorCode(out));
  if (!out.jsonOk || !isRecord(out.body)) return failure(stage, 'invalid_response');
  return undefined;
};

/** Step 2: token request. The code is marked spent before the request leaves (Requirement 7.14). */
async function requestToken(
  offer: CredentialOffer,
  endpoints: Endpoints,
  deps: IssuanceDeps,
): Promise<Step<string>> {
  const code = offer.grants[PRE_AUTHORIZED_GRANT]['pre-authorized_code'];
  try {
    if ((await deps.store.markCodeSpent(code, deps.clock())) === 'spent') {
      return failure('token', 'code_spent');
    }
  } catch {
    return failure('token', 'store_error');
  }
  const body = new URLSearchParams({ grant_type: PRE_AUTHORIZED_GRANT, 'pre-authorized_code': code });
  const out = await http(
    deps,
    endpoints.tokenEndpoint,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: body.toString(),
    },
    REQUEST_TIMEOUT_MS,
  );
  const bad = requestFailure('token', out);
  if (bad) return bad;
  const parsed = (out as Extract<HttpOutcome, { kind: 'response' }>).body as Record<string, unknown>;
  const token = asString(parsed['access_token']);
  return token === undefined ? failure('token', 'invalid_response') : { ok: true, value: token };
}

/** Step 3: fresh nonce (POST). */
async function requestNonce(endpoints: Endpoints, deps: IssuanceDeps): Promise<Step<string>> {
  const out = await http(
    deps,
    endpoints.nonceEndpoint,
    { method: 'POST', headers: { accept: 'application/json' } },
    REQUEST_TIMEOUT_MS,
  );
  const bad = requestFailure('nonce', out);
  if (bad) return bad;
  const parsed = (out as Extract<HttpOutcome, { kind: 'response' }>).body as Record<string, unknown>;
  const nonce = asString(parsed['c_nonce']);
  return nonce === undefined ? failure('nonce', 'invalid_response') : { ok: true, value: nonce };
}

interface Session {
  offer: CredentialOffer;
  deps: IssuanceDeps;
  endpoints: Endpoints;
  accessToken: string;
  /** Nonces already placed in a proof during this run (Requirement 7.13). */
  usedNonces: Set<string>;
}

/** A credential-stage failure that may carry the `c_nonce` of the error body (Requirement 7.11). */
type CredentialFailure = Failure & { freshNonce?: string };
type CredentialStep = { ok: true; value: string } | CredentialFailure;

const NONCE_ERRORS: ReadonlySet<string> = new Set(['invalid_nonce', 'use_fresh_nonce']);

/**
 * Steps 4 to 6 for one nonce: unlock, sign the proof, send the credential request.
 * Returns the credential string. Each call needs its own Passkey grant and records the nonce.
 */
async function obtainCredential(session: Session, nonce: string): Promise<CredentialStep> {
  const { offer, deps, endpoints, accessToken } = session;
  if (session.usedNonces.has(nonce)) return failure('credential', 'nonce_reused');
  session.usedNonces.add(nonce);
  const unlocked = await deps.gate.request(['proof']);
  if (!unlocked.ok) return failure('unlock', unlocked.reason);
  const grant = unlocked.grant;
  let jwt: string;
  try {
    let signer;
    try {
      signer = await createOwnerSigner({
        grant,
        step: 'proof',
        ledger: deps.ledger,
        store: deps.store,
        clock: deps.clock,
      });
    } catch {
      return failure('sign', 'sign_failed');
    }
    const proof = await signProofJwt(
      { signer, audience: offer.credential_issuer, nonce },
      { clock: deps.clock },
    );
    if (!proof.ok) return failure('sign', proof.reason);
    jwt = proof.value.jwt;
  } finally {
    deps.ledger.release(grant);
  }

  const out = await http(
    deps,
    endpoints.credentialEndpoint,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        credential_configuration_id: 'PersonCredential',
        proof: { proof_type: 'jwt', jwt },
      }),
    },
    REQUEST_TIMEOUT_MS,
  );
  const bad = requestFailure('credential', out);
  if (bad) {
    if (out.kind === 'response' && NONCE_ERRORS.has(bad.code) && isRecord(out.body)) {
      const fresh = asString(out.body['c_nonce']);
      if (fresh !== undefined) return { ...bad, freshNonce: fresh };
    }
    return bad;
  }
  const parsed = (out as Extract<HttpOutcome, { kind: 'response' }>).body as Record<string, unknown>;
  const credential = asString(parsed['credential']);
  return credential === undefined ? failure('credential', 'invalid_response') : { ok: true, value: credential };
}

/**
 * Requirements 7.11 to 7.13. On `invalid_nonce` or `use_fresh_nonce`, takes the `c_nonce` of the
 * error body (or fetches one), then repeats the request once with a new grant and proof.
 * A second error aborts with its own code. A nonce never appears in two proofs.
 */
async function obtainCredentialWithRetry(session: Session, nonce: string): Promise<Step<string>> {
  const first = await obtainCredential(session, nonce);
  if (first.ok || !NONCE_ERRORS.has(first.code)) return stripNonce(first);
  let fresh = first.freshNonce;
  if (fresh === undefined) {
    const fetched = await requestNonce(session.endpoints, session.deps);
    if (!fetched.ok) return fetched;
    fresh = fetched.value;
  }
  return stripNonce(await obtainCredential(session, fresh));
}

const stripNonce = (step: CredentialStep): Step<string> => {
  if (step.ok) return step;
  const { freshNonce: _omit, ...rest } = step;
  return rest;
};

export const CONFIRM_REPLACE_TIMEOUT_MS = 60_000;

/** Step 8a: fetch the Registry key document and pin it to the configured Registry identifier (Requirement 8.2, 8.5). */
async function fetchRegistryKey(deps: IssuanceDeps): Promise<Step<PublicJwk>> {
  const out = await http(
    deps,
    `${trimSlash(deps.config.registryOrigin)}/registry-key`,
    { method: 'GET', headers: { accept: 'application/json' } },
    METADATA_TIMEOUT_MS,
  );
  if (out.kind === 'failed') {
    const code = out.code === 'network' ? 'unreachable' : out.code;
    return failure('verify', code, code !== 'host_not_allowed');
  }
  if (out.status < 200 || out.status > 299) return failure('verify', 'unreachable', true);
  if (!out.jsonOk || !isRecord(out.body)) return failure('verify', 'invalid_response', true);
  const { did, jwk } = out.body;
  if (did !== deps.config.registryDid || !isPublicJwk(jwk)) {
    return failure('verify', 'identifier_mismatch', true);
  }
  const derived = jwkToDid(jwk);
  if (!derived.ok || derived.value !== deps.config.registryDid) {
    return failure('verify', 'identifier_mismatch', true);
  }
  return { ok: true, value: jwk };
}

/** Resolves true only when the Owner confirms within 60 s. Decline, timeout or error is false. */
async function askReplace(hooks: IssuanceHooks): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), CONFIRM_REPLACE_TIMEOUT_MS);
  });
  const ask = hooks.confirmReplace().then(
    (v) => v === true,
    () => false,
  );
  try {
    return await Promise.race([ask, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Step 8 and 9 (Requirements 7.8, 8.1 to 8.8): verify the credential with the Seal against the pinned
 * Registry key and the Owner_Did, then store it, asking for confirmation before replacing.
 * The Wallet holds no Registry revocation list, so an empty list is passed: the Seal treats an
 * undefined list as `revocation_unavailable` and would reject every credential.
 */
async function verifyAndStorePerson(
  credential: string,
  session: Session,
  hooks: IssuanceHooks,
): Promise<IssuanceResult> {
  const { deps } = session;
  const key = await fetchRegistryKey(deps);
  if (!key.ok) return key;

  const owner = await deps.store.getOwner();
  if (owner === undefined) return failure('verify', 'no_owner');

  const verified = await verifyPersonPresentation(
    {
      presentation: credential,
      registryKey: key.value,
      registryIssuer: deps.config.registryDid,
      revocations: emptyRevocationList(),
    },
    { clock: deps.clock },
  );
  if (!verified.ok) return failure('verify', verified.reason);
  const { claims, disclosed } = verified.value;
  if (claims.sub !== owner.did) return failure('verify', 'wrong_holder');
  const name = disclosed['name'];
  if (typeof name !== 'string' || name === '') return failure('verify', 'invalid_input');

  const issuer = claims.iss;
  const existing = await deps.store.getPerson(issuer);
  if (existing !== undefined && !(await askReplace(hooks))) {
    return failure('store', 'replace_declined');
  }
  // `claims.exp` is epoch seconds; the Key_Store keeps milliseconds.
  await deps.store.replacePerson(issuer, {
    id: claims.id,
    issuer,
    name,
    expiresAt: claims.exp * 1000,
    token: credential,
  });
  return { ok: true, credentialId: claims.id };
}

/** Runs one issuance attempt for `offer`. Never throws. Fails closed. */
export async function runIssuance(
  offer: CredentialOffer,
  deps: IssuanceDeps,
  hooks: IssuanceHooks,
): Promise<IssuanceResult> {
  try {
    const used = attempts.get(offer) ?? 0;
    if (used > MAX_RETRIES_PER_OFFER) return failure('offer', 'retry_limit');
    attempts.set(offer, used + 1);

    const hosts = new Set<string>([deps.config.registryOrigin, ...(await deps.store.getHosts())]);
    const endpoints = await discoverEndpoints(offer, deps, hosts);
    if (!endpoints.ok) return endpoints;

    const token = await requestToken(offer, endpoints.value, deps);
    if (!token.ok) return token;

    const nonce = await requestNonce(endpoints.value, deps);
    if (!nonce.ok) return nonce;

    const session: Session = { offer, deps, endpoints: endpoints.value, accessToken: token.value, usedNonces: new Set() };
    const credential = await obtainCredentialWithRetry(session, nonce.value);
    if (!credential.ok) return credential;

    return await verifyAndStorePerson(credential.value, session, hooks);
  } catch {
    return failure('store', 'unexpected_error');
  }
}
