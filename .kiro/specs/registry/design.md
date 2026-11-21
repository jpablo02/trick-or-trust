# Design Document: Registry

## Overview

The Registry (`apps/registry`) is a Hono service on Node.js 22, written in strict TypeScript. It signs in an owner with GitHub, then issues a Person_Credential over OID4VCI 1.0 using the pre-authorized code flow. It depends on `@trick-or-trust/seal` (public entry point only) for `issuePersonCredential`, `didToJwk`, `jwkToDid`, `PERSON_VCT` and the `PrivateJwk`/`PublicJwk`/`Result` types. It contains no cryptographic algorithm of its own. Signature checks on the Proof_JWT use `jose`; random values use `node:crypto`.

Design decisions:

| Decision | Rationale |
|---|---|
| All decision logic is in pure functions that take an injected `Clock`, `Random`, `IssuanceStore` and `GitHubClient`. | Deterministic, property-testable, no network in tests (R10.6, R13.4, R13.5). |
| `createApp(deps)` returns a Hono app. `server.ts` is the only file that reads `process.env`, builds real dependencies and calls `serve`. | Side effects stay at the edge. Tests call `app.request(...)` with no sockets. |
| Server-rendered HTML with one static CSS file, no client JavaScript, QR code rendered as inline SVG on the server. | Satisfies R11.5 and allows a strict CSP with `style-src 'self'`. |
| Proof_JWT is checked in two stages: structure and signature first, then C_Nonce consumption. | A forged or malformed proof never burns the owner's nonce. |
| Access_Token and C_Nonce are consumed atomically just before the Seal is called. | Prevents double issuance under concurrent requests. A Seal failure after consumption burns the session, which fails closed. |
| The Registry public key endpoint path is fixed as `GET /registry-key` (requirement 4.3 did not name a path). | Simple, stable, and not mistaken for an OAuth/OID4VCI well-known document. |
| C_Nonces have two sources, `POST /nonce` and the token response, and live in one nonce table keyed by value. A C_Nonce is not bound to an Access_Token. | Requirement 7.3 accepts a nonce from either source exactly once. One table gives one consume rule. |
| The Nonce_Endpoint is unauthenticated, so it has a per-client fixed-window rate limit (default 30 requests per client address per minute) and its own store maximum (default 1000 live nonces, separate from the 10000 general entries). | Requirements 6.8 and 6.9. A separate cap stops nonce spam from starving codes and tokens. |
| Token and credential responses follow the pre-authorized code draft shape. The token response keeps `c_nonce` and `c_nonce_expires_in` for wallets that skip the Nonce_Endpoint. The credential response returns both `credential` and `credentials: [{ credential }]`. | Works with the project Wallet and stays tolerant for other OID4VC wallets. |
| QR codes use the `qrcode` npm package (SVG output). Verify the current version before installing. | No custom encoding. |

Research notes: OID4VCI 1.0 defines the credential offer object (`credential_issuer`, `credential_configuration_ids`, `grants`), the pre-authorized grant type `urn:ietf:params:oauth:grant-type:pre-authorized_code`, issuer metadata at `/.well-known/openid-credential-issuer`, and the `openid4vci-proof+jwt` proof type with `kid`, `aud`, `iat` and `nonce`. The `dc+sd-jwt` format identifier matches the Seal SD-JWT VC output. In the final 1.0 text the nonce comes from a separate Nonce Endpoint, advertised as `nonce_endpoint` in the issuer metadata, that answers an unauthenticated POST with `c_nonce` and `Cache-Control: no-store`. This design implements that endpoint and also keeps `c_nonce` in the token response, as the requirements specify.

## Architecture

```mermaid
flowchart LR
  Owner((Owner browser)) -->|GET /, /auth/github, /auth/github/callback, /offer| Pages[Pages + Auth routes]
  Wallet((Wallet)) -->|POST /token| Token[Token route]
  Wallet -->|POST /nonce| Nonce[Nonce route]
  Wallet -->|POST /credential| Cred[Credential route]
  Wallet -->|GET metadata, /registry-key| Meta[Metadata routes]
  Pages --> Store[(IssuanceStore)]
  Token --> Store
  Nonce --> Limiter[RateLimiter]
  Nonce --> Store
  Cred --> Store
  Pages --> GH[GitHubClient]
  Cred --> Proof[verifyProofJwt: jose + Seal didToJwk]
  Cred --> Seal[Seal issuePersonCredential]
```

```mermaid
sequenceDiagram
  participant O as Owner
  participant R as Registry
  participant G as GitHub
  participant W as Wallet
  O->>R: GET /auth/github
  R-->>O: 302 GitHub (state), Set-Cookie sid
  O->>G: authorize
  G-->>O: 302 /auth/github/callback?code&state
  O->>R: callback (cookie sid)
  R->>G: exchange code, read profile (token discarded)
  R-->>O: 200 offer page (QR + openid-credential-offer:// link)
  W->>R: POST /token (pre-authorized_code)
  R-->>W: access_token, c_nonce (compatibility)
  W->>R: POST /nonce (no auth)
  R->>R: rate limit check, store nonce
  R-->>W: c_nonce (Cache-Control: no-store)
  W->>R: POST /credential (Bearer, proof JWT)
  R->>R: verify proof, consume nonce, consume token
  R->>R: Seal.issuePersonCredential
  R-->>W: credential
  Note over W,R: On invalid_nonce the error body carries a fresh c_nonce for one retry
```

### Source layout (`apps/registry/src`)

```
config.ts          loadConfig(env): Result<Config> (pure, takes a plain record)
server.ts          edge: reads process.env, wires real deps, calls serve()
app.ts             createApp(deps): Hono, middleware, error and 404/405 handlers
deps.ts            Deps, Clock, Random types
store.ts           IssuanceStore interface
memory-store.ts    InMemoryStore
rate-limit.ts      RateLimiter (fixed window per client address, injected clock)
github.ts          GitHubClient interface + fetch-based implementation
auth.ts            /auth/github and callback handlers
offer.ts           buildOffer, offerLink, parseOfferLink (pure)
token.ts           POST /token handler and pure grant validation
nonce.ts           POST /nonce handler
proof.ts           verifyProofJwt (pure given key and expectations)
credential.ts      POST /credential handler
metadata.ts        issuer metadata, authorization server metadata, /registry-key
pages.ts           escapeHtml, renderSignIn, renderOffer, renderError (pure strings)
errors.ts          OAuthError type, error body builders, status mapping
static/theme.css   Halloween theme, mobile first
test-wallet.ts     Test_Wallet helper (test only)
```

`apps/registry` depends on `@trick-or-trust/seal`, `hono`, `@hono/node-server`, `jose`, `qrcode`. The Seal never depends on the Registry.

## Components and Interfaces

### Dependencies (`deps.ts`)

```ts
export type Clock = () => number;                 // epoch ms, injected
export type Random = (bytes: number) => Uint8Array; // CSPRNG, node:crypto randomBytes in production

export interface Deps {
  config: Config;
  clock: Clock;
  random: Random;
  store: IssuanceStore;
  github: GitHubClient;
  rateLimiter: RateLimiter;
  clientAddress: (c: Context) => string;  // remote address of the connection; tests inject a fixed or generated value
}
```

### Config (`config.ts`)

Required environment variables: `REGISTRY_KEY` (private JWK as JSON), `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `PUBLIC_BASE_URL`. Optional: `PORT` (default 3000), `NONCE_RATE_LIMIT` (Nonce_Rate_Limit, requests per client address per minute, default 30), `NONCE_MAX_ENTRIES` (default 1000), `STORE_MAX_ENTRIES` (default 10000). Optional numeric variables must be positive integers; an invalid value fails startup naming the variable.

```ts
export interface Config {
  registryKey: PrivateJwk;
  registryDid: Did;         // jwkToDid(public part of registryKey)
  registryPublicJwk: PublicJwk;
  githubClientId: string;
  githubClientSecret: string;
  baseUrl: string;          // no trailing slash
  port: number;
  secureCookies: boolean;   // baseUrl starts with https://
  nonceRateLimit: number;   // Nonce_Rate_Limit, default 30 per client address per minute
  nonceMaxEntries: number;  // default 1000
  storeMaxEntries: number;  // default 10000
}
export type ConfigError = { variable: string };   // never contains a value
export function loadConfig(
  env: Record<string, string | undefined>,
): { ok: true; value: Config } | { ok: false; error: ConfigError };
```

`loadConfig` parses `REGISTRY_KEY` as JSON, requires a `d` member, derives the public part and calls `jwkToDid`. If the Seal rejects the public part, startup fails naming `REGISTRY_KEY` only. `server.ts` prints the variable name and exits with code 1. The Seal validates the full private key on every issuance and fails closed with `invalid_input`, so no dry-run issuance is needed at startup.

### IssuanceStore (`store.ts`)

All time-dependent behavior uses an injected clock inside the store. Every `consume*` operation is atomic and succeeds at most once per value.

```ts
export interface BrowserSession { sid: string; name?: string; currentCode?: string; expiresAt: number }
export interface OAuthState { state: string; sid: string; expiresAt: number }
export interface PreAuthCode { code: string; sid: string; name: string; expiresAt: number }
export interface AccessGrant { token: string; name: string; expiresAt: number }
export interface NonceEntry { nonce: string; expiresAt: number }   // from POST /nonce, the token response or an invalid_nonce retry

export interface IssuanceStore {
  putSession(s: BrowserSession): Promise<void>;           // throws StoreFullError at capacity
  getSession(sid: string): Promise<BrowserSession | undefined>;
  putOAuthState(s: OAuthState): Promise<void>;
  consumeOAuthState(state: string, sid: string): Promise<boolean>;   // true once, only if sid matches and not expired
  putPreAuthCode(c: PreAuthCode): Promise<void>;           // invalidates the session's previous unredeemed code
  consumePreAuthCode(code: string): Promise<PreAuthCode | undefined>;
  putAccessGrant(g: AccessGrant): Promise<void>;
  getAccessGrant(token: string): Promise<AccessGrant | undefined>;   // undefined if absent/expired/consumed
  consumeAccessGrant(token: string): Promise<boolean>;
  putNonce(n: NonceEntry): Promise<void>;                  // throws StoreFullError when the nonce maximum is reached
  consumeNonce(nonce: string): Promise<boolean>;           // true once, only if issued by the Registry and not expired
}
```

`InMemoryStore(clock, { maxEntries, maxNonces })` keeps `Map`s, treats an entry as absent when `clock() >= expiresAt`, sweeps expired entries on every write, and throws `StoreFullError` when the live count reaches its maximum. Nonces count against `maxNonces` only, all other entries against `maxEntries`. Node is single-threaded and each consume does its check and delete in one synchronous block, which makes it atomic. A nonce is no longer tied to an Access_Token, so `consumeNonce` takes only the nonce value.

### RateLimiter (`rate-limit.ts`)

```ts
export interface RateLimiter {
  // true when the request is allowed and counted, false when the client address exceeded its limit in the current window.
  allow(clientAddress: string): boolean;
}
export function createRateLimiter(clock: Clock, opts: { limit: number; windowMs: number; maxClients: number }): RateLimiter;
```

Fixed window per client address. The window starts at the first request of an address and lasts `windowMs` (60 000 ms). Request number `limit + 1` and later in the same window return `false`; the first request after the window ends starts a new window. The limiter sweeps expired windows on every call and tracks at most `maxClients` addresses (10000). When the table is full of live windows and a new address arrives, `allow` returns `false` (fail closed). The limiter holds counters only and never stores request content.

### GitHubClient (`github.ts`)

```ts
export interface GitHubProfile { login: string; name: string | null }
export interface GitHubClient {
  authorizeUrl(state: string, redirectUri: string): string;
  // Exchanges the code, reads the profile and drops the access token before returning.
  fetchProfile(code: string, redirectUri: string): Promise<GitHubProfile>;  // throws GitHubError
}
```

The real implementation uses `fetch` against `github.com/login/oauth/access_token` and `api.github.com/user`, with a 5 second timeout. The GitHub access token lives only in a local variable of `fetchProfile`. Tests inject a stub.

`deriveVerifiedName(profile)`: trimmed `name` if non-empty, else trimmed `login`, else failure. Names longer than 256 characters are rejected, matching the Seal limit.

### Routes

| Method and path | Purpose | Requirements |
|---|---|---|
| `GET /` | Sign-in page | 2.1, 11 |
| `GET /auth/github` | Create session cookie and `state`, redirect to GitHub | 2.2 |
| `GET /auth/github/callback` | Validate `state`, fetch profile, create offer, render offer page | 2.3 to 2.7, 3 |
| `POST /offer/refresh` | New Pre_Authorized_Code for the same session, previous one invalidated | 3.7 |
| `GET /static/theme.css` | Theme stylesheet | 11 |
| `GET /.well-known/openid-credential-issuer` | Issuer_Metadata, including `nonce_endpoint` | 4.1 |
| `GET /.well-known/oauth-authorization-server` | Authorization server metadata | 4.2 |
| `GET /registry-key` | `{ did, jwk }` of the Registry_Key (public only) | 4.3, 4.5 |
| `POST /token` | Pre-authorized code grant | 5 |
| `POST /nonce` | Fresh C_Nonce, no authentication, rate limited | 6 |
| `POST /credential` | Credential issuance | 7 |

Every known path answers other methods with 405 and a JSON error. Unknown paths answer 404 with a JSON error. The offer page returns HTML in the Halloween theme. `POST /offer/refresh` returns HTML as well. Cookie `tot_sid`: random 128 bit value, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` when `secureCookies`. `SameSite=Lax` keeps the cookie off cross-site POSTs, which protects `/offer/refresh` from cross-site requests.

### Offer (`offer.ts`, pure)

```ts
export interface CredentialOffer {
  credential_issuer: string;
  credential_configuration_ids: ['PersonCredential'];
  grants: { 'urn:ietf:params:oauth:grant-type:pre-authorized_code': { 'pre-authorized_code': string } };
}
export function buildOffer(baseUrl: string, code: string): CredentialOffer;
export function offerLink(offer: CredentialOffer): string;   // openid-credential-offer://?credential_offer=<encodeURIComponent(JSON)>
export function parseOfferLink(link: string): Result<CredentialOffer>;
```

The QR code encodes the identical link string. The offer page shows the remaining validity as whole minutes and seconds computed from `expiresAt - clock()` at render time.

### Metadata (`metadata.ts`, pure)

`issuerMetadata(baseUrl)` returns `credential_issuer`, `credential_endpoint` (`<base>/credential`), `nonce_endpoint` (`<base>/nonce`) and `credential_configurations_supported.PersonCredential = { format: 'dc+sd-jwt', vct: PERSON_VCT, proof_types_supported: { jwt: { proof_signing_alg_values_supported: ['ES256'] } } }`. `authServerMetadata(baseUrl)` returns `issuer`, `token_endpoint` (`<base>/token`) and `'pre-authorized_grant_anonymous_access_supported': true`. `registryKeyDoc(config)` returns `{ did, jwk }` where `jwk` is built from `kty, crv, x, y` only, so no private member can leak.

### Token endpoint (`token.ts`)

Accepts `application/x-www-form-urlencoded` (and JSON for convenience). Steps, in order:

1. Parse the body. Failure yields `invalid_request`.
2. `pre-authorized_code` missing yields `invalid_request`. `grant_type` missing or not the pre-authorized value yields `unsupported_grant_type`.
3. `store.consumePreAuthCode(code)`. Absent, used or expired yields `invalid_grant`.
4. Generate `access_token` (128 bit, base64url) and `c_nonce` (128 bit, base64url). Store an `AccessGrant` and a `NonceEntry`, each with lifetime 300 s. Respond `{ access_token, token_type: 'Bearer', expires_in: 300, c_nonce, c_nonce_expires_in: 300 }` with `Cache-Control: no-store` and `Pragma: no-cache`. The nonce is the same kind of entry as one from `POST /nonce`, so it is accepted at the Credential_Endpoint exactly once.

### Nonce endpoint (`nonce.ts`)

`POST /nonce` needs no Access_Token and no other authentication (6.6). Body content is ignored; the global `bodyLimit` (16 KiB) runs first and answers 413 (6.7). Steps, in order:

1. `rateLimiter.allow(clientAddress(c))`. When `false`, respond 429 `too_many_requests` with `Retry-After: 60` and no nonce (6.8).
2. Generate a nonce with `random(16)`, base64url encoded (128 bits, 6.3).
3. `store.putNonce({ nonce, expiresAt: clock() + NONCE_TTL_MS })`. `StoreFullError` or any store failure yields 503 `temporarily_unavailable` and no nonce (6.9). The expiry is 5 minutes (6.4).
4. Respond 200 `{ c_nonce }` with `Cache-Control: no-store` (6.1, 6.2).

The rate check runs before the store write, so a rejected request writes nothing. Other methods on `/nonce` get 405 with `Allow: POST` (6.10). Every error on this route uses the OAuth error body (9.2).

### Proof verification (`proof.ts`)

```ts
export interface ProofOk { subject: Did; nonce: string }
export function verifyProofJwt(
  proof: unknown,
  expect: { issuer: string; now: number },
): Promise<{ ok: true; value: ProofOk } | { ok: false; error: 'invalid_proof' }>;
```

Algorithm:

1. `proof` must be a string of at most 4 KiB with three dot-separated segments.
2. `jose.decodeProtectedHeader`: require `typ === 'openid4vci-proof+jwt'`, `alg === 'ES256'`, `kid` a string, and no `jwk`, `x5c`, `jku` or `d` members. Any private member in the header yields `invalid_proof`.
3. `didToJwk(kid)`: failure (malformed, wrong curve, private material) yields `invalid_proof`.
4. `jose.importJWK(publicJwk, 'ES256')` then `jose.jwtVerify(proof, key, { algorithms: ['ES256'], audience: issuer, typ: 'openid4vci-proof+jwt', currentDate: new Date(now) })`. Any throw yields `invalid_proof`. `jwtVerify` rejects a signature made by another key and an `aud` mismatch.
5. Require numeric `iat` with `iat * 1000 <= now + 60_000`. Require string `nonce`.
6. Return `{ subject: kid, nonce }`.

`proof.ts` never throws. It maps every exception to `invalid_proof`. The nonce is compared by the credential handler, not here.

### Credential endpoint (`credential.ts`)

1. Read `Authorization: Bearer <token>`. Missing or malformed yields 401 `invalid_token`.
2. Body limit already enforced. Parse JSON; failure yields 400 `invalid_request`.
3. `getAccessGrant(token)`. Absent yields 401 `invalid_token`.
4. Credential configuration: `credential_configuration_id === 'PersonCredential'`, or (`format === 'dc+sd-jwt'` and `vct === PERSON_VCT`). Otherwise 400 `unsupported_credential_type`.
5. Proof taken from `proof.jwt` (with `proof_type: 'jwt'`) or `proofs.jwt[0]`. Missing yields 400 `invalid_proof`.
6. `verifyProofJwt`. Failure yields 400 `invalid_proof`.
7. `consumeNonce(proof.nonce)`. The nonce may come from the Nonce_Endpoint or the token response. If false (missing, never issued, expired or used), generate a fresh nonce, `putNonce` it and return 400 `invalid_nonce` with `c_nonce` and `c_nonce_expires_in` in the body (7.11). If `putNonce` fails, return 503 `temporarily_unavailable` with no nonce.
8. `consumeAccessGrant(token)`. If false, 401 `invalid_token`.
9. `issuePersonCredential({ registryKey, ownerDid: subject, claims: { name }, expiresAt: now + 365 days })`, called with the Seal context `{ clock, nonceStore }`. `registryIssuer` is left unset so `iss` equals the Registry_DID, which is what verifiers get from `/registry-key`. Seal failures: `invalid_input` or `invalid_expiry` map to 400 `invalid_request`; every other reason maps to 500 `server_error`. The body `error_description` names the Seal reason.
10. Success: 200 `{ credential, credentials: [{ credential }] }` with `Cache-Control: no-store`.

The Seal context needs a `nonceStore`. The Registry passes a `NonceStore` adapter that is never used for issuance; it throws if called, which fails closed.

### Pages (`pages.ts`, pure)

`escapeHtml(s)` replaces `& < > " '` and `` ` ``. Every dynamic value goes through it, including the Verified_Name, the Offer_Link in `href` and text, and error text. Pages share a layout function with the viewport meta tag, a link to `/static/theme.css`, and short English copy with ghost, pumpkin and mask motifs as inline SVG or emoji. No script tags. Copy avoids occult wording. Responses carry `Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` and the offer page adds `Cache-Control: no-store`. The sign-in action is a link to `/auth/github` on the Registry origin, so GitHub is reached only through a redirect.

### Errors (`errors.ts`)

```ts
export type ErrorCode = 'invalid_request' | 'invalid_grant' | 'unsupported_grant_type' | 'invalid_token'
  | 'invalid_proof' | 'invalid_nonce' | 'unsupported_credential_type' | 'server_error'
  | 'payload_too_large' | 'not_found' | 'method_not_allowed' | 'access_denied' | 'invalid_state'
  | 'temporarily_unavailable' | 'too_many_requests';
export function errorBody(code: ErrorCode, description: string, extra?: Record<string, unknown>): { error: ErrorCode; error_description: string };
```

`app.onError` returns 500 `server_error` with a fixed generic description. `StoreFullError` and other store failures map to 503 `temporarily_unavailable` for the sign-in flow and the Nonce_Endpoint, and 500 `server_error` on the token and credential routes. Hono `bodyLimit({ maxSize: 16 * 1024 })` runs first and returns 413 `payload_too_large` JSON. A logger wrapper logs only method, path and status; it never logs headers, bodies, client addresses or secrets.

## Data Models

| Entity | Fields | Lifetime |
|---|---|---|
| BrowserSession | `sid`, `name?`, `currentCode?`, `expiresAt` | 15 minutes |
| OAuthState | `state`, `sid`, `expiresAt` | 10 minutes, single use |
| PreAuthCode | `code` (128 bit), `sid`, `name`, `expiresAt` | 5 minutes, single use |
| AccessGrant | `token` (128 bit), `name`, `expiresAt` | 5 minutes, single use |
| NonceEntry | `nonce` (128 bit), `expiresAt` | 5 minutes, single use, any source |
| RateWindow (in `RateLimiter`) | client address, `windowStart`, `count` | 60 seconds |
| Person_Credential | SD-JWT VC from the Seal, `iss` = Registry_DID, `sub` = owner `did:jwk`, `name` disclosable, `exp` = issue time + 365 days | n/a |

Constants: `PRE_AUTH_TTL_MS = 300_000`, `ACCESS_TTL_MS = 300_000`, `NONCE_TTL_MS = 300_000`, `STATE_TTL_MS = 600_000`, `SESSION_TTL_MS = 900_000`, `CREDENTIAL_TTL_MS = 365 * 86_400_000`, `IAT_TOLERANCE_MS = 60_000`, `MAX_BODY = 16384`, `DEFAULT_NONCE_RATE_LIMIT = 30`, `RATE_WINDOW_MS = 60_000`, `DEFAULT_MAX_NONCES = 1000`, `DEFAULT_MAX_ENTRIES = 10000`, `MAX_TRACKED_CLIENTS = 10000`. Random values are 16 bytes from `Random`, base64url encoded.

## Correctness Properties

_A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees._

Reflection note: the per-code expiry rules (3.3, 5.3, 10.4) collapse into one expiry property. The token-error rules (5.3 to 5.5) collapse into one error-shape property. Proof rules 7.3 to 7.6 are split into three: foreign signer, malformed header or key, and claim checks. All failure shapes (9.1, 9.2) are covered by one property. Nonce acceptance (6.5, 7.3, 12.5) and nonce rejection (7.7, 12.4) are two properties because one is a success round trip and the other a rejection. Nonce endpoint output (6.1 to 6.4, 12.6) and its limits (6.8, 6.9) are separate properties.

### Property 1: Configuration failures name only the variable

For any environment record where a required variable is missing or `REGISTRY_KEY` is not a valid private JWK, `loadConfig` fails and the failure names the offending variable and contains no value from the environment record. For any valid environment, `loadConfig` succeeds and `registryDid` equals `jwkToDid` of the public part of the key.

**Validates: Requirements 1.1, 1.2, 1.3**

### Property 2: Verified name derivation

For any GitHub profile, `deriveVerifiedName` returns the trimmed display name when it is non-empty, otherwise the trimmed login, and fails when both are empty or the result exceeds 256 characters.

**Validates: Requirements 2.3, 2.6**

### Property 3: OAuth state is single-use, session-bound and time-limited

For any generated `state`, session id, elapsed time and number of attempts, `consumeOAuthState` succeeds only for the first attempt, only with the session id it was created for, and only before 10 minutes have elapsed. A rejected callback creates no session name and no Pre_Authorized_Code.

**Validates: Requirements 2.2, 2.4**

### Property 4: Offer link round trip

For any valid base URL and Pre_Authorized_Code, `parseOfferLink(offerLink(buildOffer(baseUrl, code)))` returns an offer equal to the original, and the offer link starts with `openid-credential-offer://`.

**Validates: Requirements 3.1, 3.5, 12.11**

### Property 5: Reissued offers invalidate the previous code

For any sequence of offer creations within one browser session, only the most recent Pre_Authorized_Code can be redeemed, and each earlier code is rejected with `invalid_grant`.

**Validates: Requirements 3.7**

### Property 6: Metadata derives from the base URL and never leaks private keys

For any valid base URL and any Registry_Key, every URL in the issuer metadata (including `credential_endpoint` and `nonce_endpoint`), the authorization server metadata and the `/registry-key` document starts with the base URL, and the serialized documents contain no `d` member and no private key material.

**Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5**

### Property 7: Pre_Authorized_Code is accepted at most once

For any set of codes, any number of redemption attempts and any interleaving, including concurrent `Promise.all` attempts, each code yields exactly one Access_Token on the first successful attempt and `invalid_grant` on every other attempt.

**Validates: Requirements 5.2, 10.2, 12.1**

### Property 8: Entries expire exactly at their lifetime

For any Pre_Authorized_Code, Access_Token, C_Nonce (from either source) or OAuth state and any elapsed time `t` since creation, the entry is usable when `t` is below its lifetime (5 minutes, 5 minutes, 5 minutes, 10 minutes) and is absent or rejected when `t` is at or above it.

**Validates: Requirements 3.3, 5.3, 5.6, 6.4, 10.4, 12.2**

### Property 9: Token endpoint rejects malformed requests with the right OAuth error

For any request body that lacks `pre-authorized_code`, carries a missing or unsupported `grant_type`, or is not parseable, the Token_Endpoint returns HTTP 400, a body with `error` and `error_description`, and the codes `invalid_request` or `unsupported_grant_type` as specified. No grant is created.

**Validates: Requirements 5.4, 5.5, 9.1, 9.2**

### Property 10: A proof signed by a foreign key is rejected

For any owner key pair A and any different key pair B, a Proof_JWT whose `kid` is the `did:jwk` of A but which is signed with B always fails with `invalid_proof`, and no credential is issued.

**Validates: Requirements 7.4, 7.5, 12.3**

### Property 11: Malformed proof headers and keys are rejected

For any Proof_JWT whose `alg` is not `ES256`, whose `typ` is not `openid4vci-proof+jwt`, whose `kid` is missing, not a `did:jwk`, on another curve, malformed, or carries private key material, or whose header embeds a key or private member, the Registry returns `invalid_proof` and issues no credential.

**Validates: Requirements 7.3, 7.4, 7.6, 12.7**

### Property 12: Proof claims are checked

For any otherwise valid Proof_JWT, a wrong `aud`, or an `iat` more than 60 seconds in the future, yields `invalid_proof`. An `iat` at most 60 seconds in the future with correct `aud` is accepted.

**Validates: Requirements 7.3, 7.6**

### Property 13: Reused, expired and unissued nonces are rejected

For any valid proof carrying a nonce that is reused, expired, or was never issued by the Registry (neither by `POST /nonce` nor by the token response), the Credential_Endpoint returns `invalid_nonce` and issues no credential. Each such rejection leaves the Access_Token usable.

**Validates: Requirements 7.3, 7.7, 12.4**

### Property 14: A fresh nonce from either source is accepted exactly once

For any owner key, any Verified_Name and any nonce source (the Nonce_Endpoint or the token response), a valid Proof_JWT that carries that nonce yields a credential on the first use. Every `invalid_nonce` response carries a `c_nonce` different from the rejected one and a `c_nonce_expires_in`, and a retry with a valid proof using that fresh nonce succeeds exactly once while the Access_Token is alive.

**Validates: Requirements 5.1, 6.5, 7.3, 7.11, 12.5**

### Property 15: Nonce endpoint responses are fresh, unauthenticated and uncacheable

For any sequence of `POST /nonce` requests within the rate limit, with any body up to 16 KiB and with or without an Authorization header, every response is HTTP 200 with a `c_nonce` of at least 128 bits that is distinct from all earlier nonces, carries `Cache-Control: no-store`, and is accepted by the store exactly once before its 5 minute expiry.

**Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.6, 12.6**

### Property 16: Nonce endpoint limits fail closed

For any sequence of `POST /nonce` requests from generated client addresses at generated times, a fixed-window limit of `L` per address per minute allows at most `L` requests per address in any window and answers the rest with HTTP 429 `too_many_requests` and no nonce; requests from other addresses are unaffected; and a request after the window ends is allowed again. For any store whose nonce maximum is reached or whose write fails, the endpoint answers HTTP 503 `temporarily_unavailable` and returns no `c_nonce`.

**Validates: Requirements 6.8, 6.9, 12.6**

### Property 17: Credential subject, name and expiry

For any owner key and any Verified_Name, a successful issuance returns a credential that the Seal verifies against the Registry_DID, whose subject equals the `did:jwk` of the Proof_JWT signing key, whose `name` claim equals the Verified_Name, and whose expiry is exactly 365 days after the injected issuance time.

**Validates: Requirements 7.1, 7.12, 12.8, 13.2**

### Property 18: Invalid or consumed Access_Tokens are rejected

For any missing, unknown, expired or already consumed Access_Token, the Credential_Endpoint returns HTTP 401 with `invalid_token` and issues no credential. After a successful issuance the same token fails.

**Validates: Requirements 7.2, 7.8**

### Property 19: Every failure is a JSON error with no credential

For any generated failing request (invalid input, failing GitHub client, failing store, failing Seal, wrong method on any path including `/nonce`, unknown path, oversized body, rate-limited nonce request), the response is JSON with `error` and `error_description`, contains no `credential` member, exposes no stack trace, and has status 413 for bodies above 16 KiB, 404 or 405 for unknown paths or methods, 429 for rate-limited requests, and 4xx or 5xx otherwise.

**Validates: Requirements 6.7, 6.8, 6.10, 9.1, 9.2, 9.3, 9.4, 9.5, 12.9**

### Property 20: Store capacity is bounded

For any sequence of writes against an `InMemoryStore` with maximum `n` live general entries and maximum `m` live nonces, the number of live entries never exceeds `n`, the number of live nonces never exceeds `m`, and a write at capacity throws `StoreFullError` and leaves existing entries unchanged. Entries that expired are removed first, so capacity frees up with time. A full nonce table does not block writes of other entry kinds.

**Validates: Requirements 6.9, 10.5**

### Property 21: HTML output is escaped

For any generated Verified_Name, error text and offer link, the rendered sign-in, offer and error pages contain no unescaped `<`, `>` or quote from the dynamic value, no `<script` tag and no unescaped injected markup.

**Validates: Requirements 11.7, 12.10**

### Property 22: Secrets never appear in responses or logs

For any generated Registry_Key, client secret, Access_Token and Pre_Authorized_Code, no response body, response header (other than the intended token response) or captured log line from any success or failure flow contains the Registry private key `d`, the client secret, or a token or code value outside its intended response.

**Validates: Requirements 1.5, 5.7**

## Error Handling

| Condition | Status | `error` | Notes |
|---|---|---|---|
| Missing or invalid configuration | process exit 1 | n/a | Message names the variable only |
| OAuth `state` missing, mismatched, reused, older than 10 min | 400 | `invalid_state` | Friendly HTML error page for browser routes |
| GitHub denies, errors or is unreachable | 502 | `access_denied` | No offer created |
| Empty Verified_Name | 400 | `access_denied` | |
| Store full or unavailable (sign-in) | 503 | `temporarily_unavailable` | |
| Body over 16 KiB (any route, including `/nonce`) | 413 | `payload_too_large` | |
| Unknown path or wrong method | 404 or 405 | `not_found`, `method_not_allowed` | `Allow` header on 405, `Allow: POST` on `/nonce` |
| Token: bad body, bad grant | 400 | `invalid_request`, `unsupported_grant_type` | |
| Token: unknown, used, expired code | 400 | `invalid_grant` | |
| Nonce: client address over Nonce_Rate_Limit (default 30 per minute) | 429 | `too_many_requests` | `Retry-After: 60`, no nonce, nothing stored |
| Nonce: store at nonce maximum or failing | 503 | `temporarily_unavailable` | No nonce issued |
| Credential: bad token | 401 | `invalid_token` | |
| Credential: unsupported configuration | 400 | `unsupported_credential_type` | |
| Credential: bad proof | 400 | `invalid_proof` | |
| Credential: bad nonce (missing, unissued, expired, used) | 400 | `invalid_nonce` | Includes fresh `c_nonce` and `c_nonce_expires_in`; if the fresh nonce cannot be stored, 503 `temporarily_unavailable` with no nonce |
| Seal failure | 400 or 500 | `invalid_request`, `server_error` | Description names the Seal reason |
| Unexpected exception | 500 | `server_error` | Generic text, no stack |

Browser routes (`/`, `/auth/*`, `/offer/*`) render the friendly HTML error page with a link back to `/`. API routes (`/token`, `/nonce`, `/credential`, metadata) always return JSON. The default is deny: any unhandled branch ends in `onError`. Token, nonce and credential responses always carry `Cache-Control: no-store`.

## Testing Strategy

PBT applies to the Registry's decision logic (config, name derivation, offer round trip, store semantics, rate limiting, proof checks, token, nonce and credential handlers, page escaping). It does not apply to the network GitHub client, the static CSS, the server entry point or visual layout; those use example tests.

Tooling: Vitest and fast-check. Property tests live in `*.property.test.ts` next to the code. Unit and example tests live in `*.test.ts`.

Property test rules:
- Each correctness property is implemented by a single fast-check property with at least 100 runs (`numRuns: 100` or more).
- Each test carries a comment with the tag `Feature: registry, Property N: <title>`.
- Handlers are driven through `app.request(...)` with injected fake `Clock`, deterministic `Random`, `InMemoryStore`, `RateLimiter`, a generated `clientAddress` and a stub `GitHubClient`. Failure injection wraps the store, GitHub client and Seal call.
- Keys are generated with `jose.generateKeyPair('ES256')` and exported as JWK. The `Test_Wallet` helper creates owner keys, `did:jwk` identifiers and Proof_JWTs (valid and mutated), and can obtain nonces from either `POST /nonce` or the token response.

Example and integration tests (1 to 3 examples each):
- Sign-in page, redirect to GitHub with `state` and cookie attributes (2.1, 2.2).
- GitHub error and unreachable cases create no offer (2.5). GitHub token is not retained (2.7).
- Offer page shows the link, the QR SVG for the same link, remaining time, CSP and `no-store` (3.4, 3.6, 11.8).
- Token success shape and lifetimes, including `c_nonce` and `c_nonce_expires_in` (5.1, 5.6, 5.7).
- Nonce endpoint: `POST /nonce` without credentials returns 200 with `c_nonce` and `Cache-Control: no-store` (6.1, 6.2, 6.6). `GET /nonce` returns 405 (6.10). A body over 16 KiB returns 413 (6.7). The default limit of 30 requests per minute allows the 30th and rejects the 31st from one address with 429 (6.8). A store at its nonce maximum returns 503 (6.9). Issuer metadata advertises `nonce_endpoint` (4.1).
- Unsupported credential configuration (7.9). Seal failure mapping (7.10). Unexpected exception gives generic 500 (9.3).
- Page scan: no `<script`, no third-party hosts except GitHub, no occult wording (11.2, 11.5).
- Architecture test: the Registry imports the Seal only through the package entry point and imports no `crypto` primitives beyond `randomBytes` (8.2, 8.3).
- End-to-end test (13.1 to 13.3): stub GitHub, sign in, read the offer link from the page, parse it, redeem at `/token`, obtain a C_Nonce from `POST /nonce`, call `/credential` with a Test_Wallet proof carrying that nonce, verify the credential with the Seal using the Registry_DID, check subject and `name`, and confirm a second redemption of the same code fails. A second end-to-end variant uses the `c_nonce` from the token response. The suite runs offline with no GitHub credentials (13.4).

Out of scope for tests: live GitHub, real deployment, and any LLM (the Registry never calls one, R8.4).
