# Design Document: Wallet

## Overview

The Wallet (`apps/wallet`) is a React + Vite + TypeScript (strict) PWA. It keeps the Owner's ES256 key in IndexedDB, protects every use of that key with a user-verified Passkey check, and does all credential work through `@trick-or-trust/seal`. It contains no custom cryptography: key generation, HKDF, AES-GCM and ECDSA all come from WebCrypto.

The `seal-signer-callback` spec is merged. The Seal accepts a `SigningKey` (a `PrivateJwk` or a `Signer` of the form `{ publicJwk, sign }`) in `issueBinding`, `issueMandate`, `issuePersonCredential`, `signChallenge` and `createPresentation`, and exports `signProofJwt`. The Wallet therefore:

- creates one `Signer` per signing operation, backed by a non-extractable `CryptoKey`, and passes it to the Seal for every signature (binding, mandate, challenge response, OID4VCI proof);
- builds the OID4VCI proof with `signProofJwt`, so it writes no JWS code;
- has no "signing features disabled" mode. A signing feature is disabled only when no Passkey is registered (Requirement 2.9) or, for issuance, when there is no network (Requirement 15.4).

### Two key-protection modes

The mode is chosen once at setup, from what the Passkey can do, and is fixed afterwards (Requirement 2.12).

| | PRF_Mode | Policy_Mode |
|---|---|---|
| Needs | Passkey with the WebAuthn PRF extension | Any user-verifying platform Passkey |
| What is stored | Wrapped_Key (AES-GCM, PKCS#8) + IV + public JWK. No unwrapped private key anywhere | Non-extractable private `CryptoKey` + public JWK |
| Per operation | Passkey assertion with PRF, HKDF to an AES-GCM key, `unwrapKey` to a non-extractable Unlocked_Key, sign, discard | Passkey assertion with `userVerification: 'required'`, then sign with the stored key |
| Protection | A script in the Wallet origin cannot sign without a fresh PRF output from the authenticator | Local policy only: a script in the Wallet origin could use the stored key. The UI says so (Requirement 2.11) |

The Wallet does not verify assertion signatures. In PRF_Mode a wrong or missing PRF output makes the AES-GCM unwrap fail, which is a stronger check than a signature check. In Policy_Mode the gate is a local policy by design, and the Assertion_Check (credential id, challenge, origin, rp id hash, user-verified flag) is the whole check.
### Facts from the current code that shape the design

- `Signer.sign(data: string): Promise<string>` receives the JWS signing input (`base64url(header).base64url(payload)`) and must resolve to an unpadded canonical base64url ES256 signature of exactly 64 bytes (P1363 `r||s`). The Seal calls `sign` at most once per signing function call, with exactly one argument, and verifies the result against `publicJwk` before accepting it. A throw, rejection, malformed value or wrong-key signature becomes `{ ok: false, reason: 'invalid_signature' }`. The Seal imposes no timeout on `sign`.
- `signProofJwt({ signer, audience, nonce }, { clock })` returns `{ ok: true, value: { jwt } }` with header `{ typ: 'openid4vci-proof+jwt', kid: <did:jwk>, alg: 'ES256' }` and payload `{ aud, nonce, iat }`. `audience` and `nonce` are 1 to 256 characters. The Registry's `verifyProofJwt` accepts it (property 10 of `seal-signer-callback`).
- Registry HTTP surface (from `apps/registry/src/app.ts`, `metadata.ts`, `test-wallet.ts`): `GET /.well-known/openid-credential-issuer`, `GET /.well-known/oauth-authorization-server`, `GET /registry-key` (`{ did, jwk }`), `POST /token` (form-encoded, returns `access_token` and `c_nonce`), `POST /nonce` (returns `c_nonce`), `POST /credential` (JSON `{ credential_configuration_id: 'PersonCredential', proof: { proof_type: 'jwt', jwt } }` with `Authorization: Bearer`, returns `{ credential }`). Errors are `{ error }` with codes such as `invalid_grant`, `invalid_token`, `invalid_proof` and `invalid_nonce` (the last also carries a fresh `c_nonce`). The Registry's own metadata has no `use_fresh_nonce` code. The Wallet handles both `invalid_nonce` and `use_fresh_nonce` as in Requirement 7.11.
- The Seal revocation list is immutable, sorted and unique: `emptyRevocationList`, `revoke(list, id)` (returns `Result`), `isRevoked`, `serializeRevocationList`, `parseRevocationList`. The Wallet produces and stores the list locally and sends it nowhere. Publishing belongs to the future Gatekeeper spec (Requirements 13.6, 13.7).
- WebAuthn PRF: the PRF extension takes a salt and returns a 32-byte secret that is stable for one credential and salt. Support is reported at registration (`prf.enabled`) but some authenticators return results only at assertion time, so the Wallet always confirms PRF with a user-verified assertion (Requirement 2.2). The raw `ArrayBuffer` result is needed unchanged, so the Wallet calls `navigator.credentials` directly through its `WebAuthnPort`.
- The Seal's verification of a Person_Credential: `verifyPersonPresentation({ presentation, registryKey, registryIssuer, revocations }, ctx)` returns claims and disclosed values. The holder check is done by the caller by comparing `claims.sub` with the Owner_Did, as the Registry's end-to-end test does.
- Registry test helpers (`createApp`, `loadConfig`, `InMemoryStore`, `createRateLimiter`, `test-wallet.ts`) are not exported by the Registry package. See "End-to-end test access" below.

### Research summary

Library versions checked against the npm registry on the day of writing (Requirement 18.11 requires exact pinning; re-check at install time):

| Package | Version | Use |
|---|---|---|
| `react`, `react-dom` | 19.3.1 | UI |
| `vite` | 8.3.8 | Build and dev server (already in the lockfile through vitest) |
| `@vitejs/plugin-react` | 6.3.0 | React transform |
| `vite-plugin-pwa` | 2.0.0 | Manifest and Workbox service worker. Peer range includes Vite 8 and needs `workbox-build` and `workbox-window` 7.4.1 or later |
| `@simplewebauthn/browser` | 14.0.0 | Capability checks only (`browserSupportsWebAuthn`, `platformAuthenticatorIsAvailable`). Registration and assertion use `navigator.credentials` directly because the PRF result must stay a raw `ArrayBuffer` |
| `idb` | 8.0.4 | Typed IndexedDB wrapper |
| `jsqr` | 1.4.0 | QR decoding from camera frames |
| `jose` | 6.2.18 | Same version as the Seal. Used only for `base64url` |
| `fake-indexeddb` | 6.2.8 | Test double for IndexedDB |
| `jsdom` | 31.0.1 | Test DOM |
| `@testing-library/react` | 16.3.3 | Component tests |
| `fast-check`, `vitest`, `typescript`, `@types/node` | 4.10.3, 5.1.1, 7.0.2, 22.20.5 | Same versions as the other packages |

The Seal already bundles for the browser (`seal-browser-compat`), so the Wallet imports `@trick-or-trust/seal` directly.

## Architecture

The Wallet is split into a pure core, a set of adapters that touch the platform, and a thin React layer. Dependencies point inward: React depends on the flows, flows depend on ports, adapters implement ports. The core never imports React, `window`, IndexedDB or `fetch`.

```mermaid
flowchart LR
  UI[React screens] --> Flows[Flows: issuance, binding, challenge, mandate, revocation]
  Flows --> Gate[UnlockGate]
  Flows --> OwnerSigner[createOwnerSigner]
  Flows --> Seal[(@trick-or-trust/seal)]
  Flows --> Http[HostGuardedFetch]
  Flows --> Store[KeyStore ports]
  Gate --> WebAuthn[WebAuthn port]
  OwnerSigner --> Subtle[crypto.subtle.sign]
  Store --> IDB[(IndexedDB)]
  Http --> Net[(Registry / Counterparty hosts)]
```

### Signing sequence (all four signing operations)

```mermaid
sequenceDiagram
  participant UI
  participant Flow
  participant Gate as UnlockGate
  participant S as Owner Signer
  participant Seal
  UI->>Flow: Approve / Bind / Issue / Confirm offer
  Flow->>Gate: request(steps)  (one prompt)
  Gate-->>Flow: Grant (named steps, single use, 60 s)
  Flow->>S: createOwnerSigner(grant, step)
  Flow->>Seal: issueBinding / issueMandate / signChallenge / signProofJwt (signer)
  Seal->>S: sign(signingInput)
  S->>S: consume next step, crypto.subtle.sign
  S-->>Seal: base64url(64-byte signature)
  Seal-->>Flow: Result
```

### Design decisions

**One Signer per signing step, bound to one grant.** `createOwnerSigner({ grant, step, ... })` returns a Seal `Signer`. Its `sign` consumes that step of the grant before calling `crypto.subtle.sign`, so a second call for the same step rejects (Requirements 2.7, 4.5, 4.6). A new operation, including the nonce retry in Requirement 7.11, needs a new grant and therefore a new Passkey prompt. This matches the Seal contract of one `sign` call per signing function call. If the Seal ever calls `sign` twice, the second call is rejected by the Signer and the Seal reports `invalid_signature`, which fails closed.

**The Signer rejects instead of returning garbage.** `sign` throws a `SignerError` (`no_grant`, `grant_consumed`, `grant_expired`, `wrong_step`, `key_missing`, `sign_failed`) and never returns a partial value. The Seal turns any throw into `invalid_signature`. The Wallet keeps the thrown cause for its own message (Requirement 4.8 shows "signing failed"). Signature bytes are encoded with `jose` `base64url.encode`, which gives the unpadded form the Seal requires.

**Grant age uses an injected clock.** The grant stores `issuedAt` from the Wallet clock. 60 seconds is the limit in Requirement 4.6. Tests inject the clock.

**Key protection.** In PRF_Mode the key pair is generated with `extractable: true` only because wrapping requires it. `generateProtectedKey` generates, wraps and returns the Wrapped_Key in one function, and the generated private key and the derived AES-GCM key go out of scope when it returns. Nothing writes the unwrapped key anywhere. At each operation, `unwrapOwnerKey` derives the AES-GCM key from the fresh PRF output (HKDF-SHA-256, a fixed `info` string, a per-credential random salt kept in the Passkey record) and calls `crypto.subtle.unwrapKey('pkcs8', ..., { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])`. The result is a non-extractable key. The grant ledger holds it until the Signer takes it, then drops it. In Policy_Mode the key is generated non-extractable and stored as a `CryptoKey`.

**Setup order.** Passkey registration comes first, because the Wallet must know whether PRF works before it creates a key (Requirements 1.1, 2.2). Setup runs register, then an assertion with a PRF evaluation on a random salt, then key generation and storage. If any step fails, nothing from setup remains (Requirement 1.10).

**Unlock_Gate.** Both modes run the same `WebAuthnPort.get` with a fresh challenge and run the Assertion_Check on the result. PRF_Mode additionally reads the PRF output and unwraps. One prompt serves every step of the grant. Any failure denies the grant (Requirement 2.8). The Policy_Mode notice is rendered by one `PolicyNotice` component that every approval, binding, mandate and revocation screen includes, so a test can assert its presence (Requirement 2.11). In PRF_Mode, `PrfLossNotice` is shown at setup and on the settings screen (Requirement 2.14).
**Host allow-list at one choke point.** All network access goes through `HostGuardedFetch`, which rejects any URL whose origin is not in the Configured_Hosts before calling `fetch` (Requirements 3.1, 3.2, 5.9, 6.5). The CSP `connect-src` is a second layer. No other module calls `fetch`.

**Config.** `loadWalletConfig(env)` reads `VITE_REGISTRY_ORIGIN` and `VITE_REGISTRY_DID` at build time, validates them, and returns a `Result`. A failure disables only the issuance flow and shows which value is bad (Requirement 18.8). Counterparty_Hosts live in the Key_Store.

**End-to-end test access.** The Registry is not exported as a library. The Wallet test suite reaches it through a Vitest alias `@registry-test` pointing at `apps/registry/src`, declared in `apps/wallet/vitest.config.ts`, and the Wallet package lists `@trick-or-trust/registry` as a `workspace:*` devDependency so the Registry's own dependencies resolve. The alias is test-only; production code never imports the Registry. The Registry's `createApp(...).request(url, init)` is wired into the issuance flow as the `fetch` implementation, so every call is a real HTTP-level call through the Hono app with no direct calls into Registry internals (Requirement 17.2). The e2e test builds a `Deps` object with `InMemoryStore`, a stubbed GitHub client and a fixed clock, as `apps/registry/src/e2e.test.ts` does.

## Components and Interfaces

All paths are under `apps/wallet/src`. Tests sit next to the code.

### `config.ts`
```ts
export interface WalletConfig { registryOrigin: string; registryDid: Did; }
export function loadWalletConfig(env: Record<string, unknown>): Result<WalletConfig, 'registry_origin_missing' | 'registry_origin_invalid' | 'registry_did_missing' | 'registry_did_invalid'>;
```
`registry_did` must pass the Seal's `didToJwk`. The origin is an absolute `https` origin, or `http` on `localhost` in development.

### `hosts.ts`
```ts
export function parseHostOrigin(input: string, dev: boolean): Result<string, HostError>; // Requirement 3.6, 3.7
export function createHostGuardedFetch(getHosts: () => ReadonlySet<string>, rawFetch: typeof fetch, opts: { timeoutMs: number }): typeof fetch;
```
Rejects with `HostNotAllowedError` before `rawFetch`. Applies the per-call timeout with `AbortController`.

### `store/` (Key_Store)
A `KeyStore` port with an `idb` implementation and an in-memory implementation for unit tests. One database `ttt-wallet`, object stores: `owner` (key record), `passkey`, `credentials`, `bindings`, `mandates`, `revocations`, `challenges`, `activity`, `hosts`, `issuance`.
```ts
export interface KeyStore {
  getOwner(): Promise<OwnerKeyRecord | undefined>;
  createOwnerIfAbsent(rec: OwnerKeyRecord, passkey: PasskeyRecord): Promise<'created' | 'exists'>; // one transaction
  // credentials, bindings, mandates, revocation list, challenge outcomes, activity log, hosts
}
```
`createOwnerIfAbsent` writes the key and the passkey record in one IndexedDB transaction, so there is never a partially stored key (Requirements 1.2, 1.6, 1.8). `replacePerson(issuer, cred)` is one transaction (Requirement 8.8). Delete-all clears every store in one transaction (Requirement 3.8, 3.9).

### `key-protection.ts`
```ts
export type ProtectedKey =
  | { mode: 'prf'; wrapped: Uint8Array; iv: Uint8Array; publicJwk: PublicJwk }
  | { mode: 'policy'; privateKey: CryptoKey; publicJwk: PublicJwk };
export function generateProtectedKey(mode: 'prf', prfOutput: Uint8Array, hkdfSalt: Uint8Array): Promise<ProtectedKey>;
export function generateProtectedKey(mode: 'policy'): Promise<ProtectedKey>;
export function unwrapOwnerKey(rec: Extract<ProtectedKey, { mode: 'prf' }>, prfOutput: Uint8Array, hkdfSalt: Uint8Array): Promise<CryptoKey>; // rejects on a wrong PRF output
export function checkPlatform(): Promise<Result<void, MissingCapability>>;
```
`deriveWrapKey(prfOutput, hkdfSalt)` is internal: `importKey('raw', prfOutput, 'HKDF', false, ['deriveKey'])`, then `deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info }, ..., { name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey'])`. In PRF_Mode `generateProtectedKey` calls `generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])`, `wrapKey('pkcs8', privateKey, wrapKey, { name: 'AES-GCM', iv })` with a fresh 12-byte IV, and exports the public key as a JWK reduced to `kty, crv, x, y`. In Policy_Mode it calls `generateKey(..., false, ['sign', 'verify'])`. The DID comes from the Seal `jwkToDid`. `checkPlatform()` names the missing capability (Requirement 1.9).

### `unlock/`
```ts
export type UnlockMode = 'prf' | 'policy';
export type GrantPurpose = 'proof' | 'binding' | 'challenge' | 'mandate' | 'revoke';
/** The steps a grant allows, in order. One purpose, or exactly the pair that approves a challenge and issues its mandate. */
export type GrantSteps = readonly [GrantPurpose] | readonly ['challenge', 'mandate'];
export interface Grant { readonly id: string; readonly steps: GrantSteps; readonly issuedAt: number; }
export type UnlockResult =
  | { ok: true; grant: Grant }
  | { ok: false; reason: 'cancelled' | 'verification_failed' | 'timeout' | 'no_passkey' | 'prf_missing' | 'unwrap_failed' };
export interface UnlockGate {
  mode(): Promise<UnlockMode | undefined>;
  request(steps: GrantSteps): Promise<UnlockResult>; // one Passkey prompt, 60 s timeout, fresh >= 32-byte challenge each call
}
export interface WebAuthnPort {
  create(opts: { challenge: Uint8Array; rpId: string; userId: Uint8Array }): Promise<{ credentialId: Uint8Array; prfEnabled: boolean }>;
  get(opts: { challenge: Uint8Array; credentialId: Uint8Array; prfSalt?: Uint8Array }): Promise<{ credentialId: Uint8Array; clientDataJSON: Uint8Array; authenticatorData: Uint8Array; prfOutput?: Uint8Array }>;
}
```
The real `WebAuthnPort` calls `navigator.credentials.create/get` with `userVerification: 'required'`, `authenticatorAttachment: 'platform'` and `extensions: { prf: { eval: { first: salt } } }`. The test double is the seam for Requirements 16.10 and 17.7.

`assertionCheck(result, expected)` is a pure function: credential id equality, `clientDataJSON.type === 'webauthn.get'`, challenge equality, origin equality, `authenticatorData[0..32]` equals `SHA-256(rpId)`, and flag bit `0x04` (user verified) set. It never throws.

`request(steps)`: one Passkey prompt for the whole grant. Fresh challenge (kept in a used-challenge set), `port.get`, `assertionCheck`. For a signing purpose in PRF_Mode it then requires `prfOutput` and calls `unwrapOwnerKey`. It mints the grant in the `GrantLedger`, with the Unlocked_Key attached for PRF_Mode. The `['revoke']` grant runs the same check and mints a grant without a key, because revocation signs nothing. The only multi-step grant is `['challenge', 'mandate']`, used when the Owner approves a challenge that requests a mandate. `request` rejects any other combination with `invalid_steps`.

`GrantLedger` (internal to `unlock/`) holds the authoritative grant state: the steps, a cursor into them and the Unlocked_Key. `take(grant, step, now)` returns `{ ok: true, key?: CryptoKey }` only when `step` equals the step at the cursor, then advances the cursor. It returns `wrong_step` for any other step (including a repeat or a skip), `consumed` after the last step, `expired` after 60 s from `issuedAt` (the limit covers all steps), and `unknown` for any `Grant` the ledger did not mint. `Grant` objects are frozen. An entry, with its `CryptoKey`, is deleted when its last step is taken, on any failed step, on expiry and on `release(grant)`, so no Unlocked_Key outlives its grant (Requirement 4.9).

### `signer.ts` (the Seal Signer backed by the Owner key)
```ts
import type { Signer } from '@trick-or-trust/seal';
export class SignerError extends Error { readonly code: 'no_grant' | 'grant_consumed' | 'grant_expired' | 'wrong_step' | 'key_missing' | 'sign_failed'; }
export function createOwnerSigner(args: {
  grant: Grant | undefined;
  step: GrantPurpose;                    // which step of the grant this Signer serves
  ledger: GrantLedger;
  store: Pick<KeyStore, 'getOwner'>;
  clock: () => number;
  subtle?: Pick<SubtleCrypto, 'sign'>;   // default crypto.subtle; replaced in tests
}): Promise<Signer>;
```
Behavior:
1. Reads the Owner record once. If missing, throws `SignerError('key_missing')`. This provides `publicJwk`, which a Seal `Signer` needs at construction.
2. Returns a frozen `{ publicJwk, sign }`. `publicJwk` is the stored `{ kty, crv, x, y }` copy.
3. `sign(data)`: `ledger.take(grant, step, clock())`. Anything other than `ok` throws the matching `SignerError` without touching a key. On `ok` the grant is already consumed. The signing key is the Unlocked_Key from the ledger (PRF_Mode) or `record.privateKey` (Policy_Mode). If none is available it throws `key_missing`. It calls `subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(data))`, checks the result is 64 bytes, and returns `base64url.encode(new Uint8Array(sig))` (jose). Any failure throws `SignerError('sign_failed')`. It never creates or substitutes a key.
4. When the step was the last one, or when any step fails, it calls `ledger.release(grant)` so the Unlocked_Key is dropped. After a successful first step of a two-step grant the key stays in the ledger for the second step only.

The step is consumed before signing so a crash or a thrown `subtle.sign` can never leave a reusable step. A retry costs a new Passkey prompt, which is the intended behavior. Approving a challenge that requests a mandate is one Owner decision with one Passkey prompt: the grant `['challenge', 'mandate']` allows exactly those two signatures in that order, and a third signature, a repeat or the reverse order is rejected.
### `flows/issuance.ts`
```ts
export interface IssuanceDeps { config: WalletConfig; fetch: typeof fetch; gate: UnlockGate; ledger: GrantLedger; store: KeyStore; clock: () => number; }
export type IssuanceResult = { ok: true; credentialId: string } | { ok: false; stage: IssuanceStage; code: string; retryable: boolean };
export function runIssuance(offer: CredentialOffer, deps: IssuanceDeps, hooks: { confirmReplace(): Promise<boolean> }): Promise<IssuanceResult>;
```
Steps, matching Requirements 6 to 8:
1. Check `offer.credential_issuer` is in the Configured_Hosts, then fetch issuer metadata and auth-server metadata (10 s timeout each), check `credential_issuer` equality and that `credential_endpoint`, `nonce_endpoint`, auth server and `token_endpoint` are allowed origins.
2. `POST token_endpoint` with the pre-authorized code. Mark the code as spent in the `issuance` store as soon as the request is sent, success or error (Requirement 7.14).
3. `POST nonce_endpoint` for a fresh nonce.
4. `gate.request(['proof'])`. On failure return `{ stage: 'unlock' }` and make no credential request.
5. `const signer = await createOwnerSigner({ grant, ... })`, then `signProofJwt({ signer, audience: offer.credential_issuer, nonce }, { clock })`. On `{ ok: false }` return `{ stage: 'sign', code: reason }` (Requirement 4.8).
6. `POST credential_endpoint` with the bearer token and the JWT exactly as returned (Requirement 7.6).
7. On `invalid_nonce` or `use_fresh_nonce`: take the `c_nonce` in the error body if present, otherwise `POST nonce_endpoint`. Repeat steps 4 to 6 once. A second error aborts. Each nonce goes into at most one proof (`usedNonces` set per run).
8. Fetch `GET <registry>/registry-key` (10 s), check `did` equals `config.registryDid` and that the JWK derives that DID. Call `verifyPersonPresentation` with `registryKey`, `registryIssuer: config.registryDid` and `revocations: emptyRevocationList` (an empty list, because the Seal returns `revocation_unavailable` when `revocations` is `undefined`). Then check `claims.sub === ownerDid`. Any failure discards the credential and names the Seal reason (Requirement 8.4, 8.5).
9. If a Person_Credential for that issuer exists, call `hooks.confirmReplace()` (60 s). Then `store.replacePerson` in one transaction.

The `fetch` in `IssuanceDeps` is always the host-guarded one. The 30 s request timeout applies to token, nonce and credential calls.

### `flows/offer.ts`
```ts
export interface CredentialOffer { credential_issuer: string; credential_configuration_ids: ['PersonCredential']; grants: { 'urn:ietf:params:oauth:grant-type:pre-authorized_code': { 'pre-authorized_code': string } } }
export function parseOffer(input: string): Result<CredentialOffer, OfferError>;
export function printOffer(offer: CredentialOffer): string;
```
`parseOffer` rejects input over 8,192 characters before parsing, never throws, and accepts only `openid-credential-offer://?credential_offer=<url-encoded JSON>` (a raw JSON offer pasted by the Owner is also accepted). `printOffer` produces the same form, so `parse(print(parse(x)))` equals `parse(x)` (Requirement 5.6).

### `flows/binding.ts`
```ts
export function prepareBinding(input: string, ownerDid: Did, person: PersonSummary | undefined): Result<BindingPreview, BindingError>;
export function issueOwnerBinding(args: { agentDid: string; validityDays: 1 | 7 | 30 }, deps: SigningDeps): Promise<Result<StoredBinding, BindingFlowError>>;
```
`prepareBinding` validates the DID with the Seal `didToJwk`, rejects the Owner_Did, and shows the owner name or "unknown". `issueOwnerBinding` computes `expiresAt = clock() + days * 86_400_000`, rejects any value above `MAX_BINDING_MS` before asking for a grant (Requirement 16.9), asks the gate for `['binding']`, builds the Signer and calls `issueBinding({ ownerKey: signer, agentDid, expiresAt }, { clock })`. It stores `{ id, agentDid, expiresAt, credential }` and only then reports success (Requirement 10.10).

`SigningDeps` is `{ gate, ledger, store, clock }`, shared by every flow that signs.

### `flows/challenge.ts`
```ts
export function receiveChallenge(raw: unknown, deps: { clock; store }): Promise<Result<PendingChallenge, ChallengeError>>;
export function approveChallenge(c: PendingChallenge, deps: SigningDeps): Promise<Result<{ response: ChallengeResponse }, ChallengeError>>;
export function denyChallenge(c: PendingChallenge, deps): Promise<void>;
```
`receiveChallenge` validates shape (nonce, audience, purpose, expiresAt), rejects an expired or already-used nonce, and lists the challenge. `approveChallenge` re-checks expiry and the used-nonce set before it calls `gate.request`. An expired or used challenge never reaches the gate (Requirement 16.7). For a plain challenge it requests `['challenge']`, builds the Signer and calls `signChallenge({ ownerKey: signer, challenge })`. The nonce is recorded as approved and the activity log updated in one transaction before the response is released. If that write fails the response is withheld (Requirement 11.11).

`approveChallengeWithMandate(c, mandate, deps)` (in `flows/mandate.ts`) is the one Owner decision for a challenge that requests a mandate. It validates the mandate form first, checks expiry and the used-nonce set, then makes one `gate.request(['challenge', 'mandate'])` and runs two steps on that grant: a Signer for step `challenge` calls `signChallenge`, then a Signer for step `mandate` calls `issueMandate` for the requesting Agent_Did. The response is released, the mandate stored, the nonce recorded as approved and the activity log updated in one Key_Store transaction, and only if both signatures succeeded. If either fails, nothing is released or stored, the grant is released, and the challenge stays pending if it has not expired (Requirements 12.3, 12.11).

### `flows/mandate.ts`
```ts
export function validateMandateForm(form: MandateForm, now: number): Result<MandateLimits, MandateFormError>;
export function approveChallengeWithMandate(args: { challenge: PendingChallenge; agentDid: string; limits: MandateLimits; confirmations: Confirmations }, deps: SigningDeps): Promise<Result<{ response: ChallengeResponse; mandate: StoredMandate }, MandateFlowError>>;
```
The mandate is issued by `approveChallengeWithMandate` (in `flows/mandate.ts`, built on the helpers of `flows/challenge.ts`), so the Owner sees one Passkey prompt for the decision. `validateMandateForm` enforces duration 1 to 1440 minutes (integer), `notAfter > notBefore` and `notAfter > now`. `expiresAt` is `limits.notAfter`, so the mandate never outlives its not-after date (Requirement 12.5). The Approve control stays disabled until all five fields and, for an unbound agent, the extra confirmation are set. This is enforced in the flow as well as the UI: `approveChallengeWithMandate` returns `not_confirmed` otherwise and does not call the gate.

### `flows/revocation.ts`
```ts
export function revokeId(list: RevocationList, id: string): Result<RevocationList, 'invalid_input'>; // wraps Seal revoke, adds no new logic
export function revokeCredential(args: { id: string; alsoMandatesFor?: Did }, deps: { gate; store; clock }): Promise<Result<RevocationList, RevocationFlowError>>;
```
Revocation changes only the local list. The gate is asked for a Passkey check with the grant `['revoke']`, which creates no `Signer` and unwraps no key. The updated list is produced with the Seal `revoke`, written with `serializeRevocationList` to the Key_Store and displayed for copy or export (Requirement 13.5). The Wallet does not send it anywhere (Requirement 13.7). A list that fails `parseRevocationList` on load puts revocation in the `damaged` state until the Owner confirms a reset (Requirement 13.13).
### `qr/`
`scanQr(video): AsyncIterable<string>` draws frames to a canvas and decodes with `jsqr`. A paste field is always present. Camera denial only hides the video element.

### UI (`ui/`)
React screens: `Onboarding`, `Identity`, `Credentials`, `Scan`, `OfferReview`, `Bind`, `Challenges`, `MandateForm`, `Agents`, `Settings`. A `useFlow` hook runs a flow, shows the progress indicator, disables the starting button and restores it within 500 ms on failure (Requirement 14.9, 14.11). One `Illustration` component renders ghost, pumpkin and mask SVGs. A single `messages.ts` holds all user-facing strings so word limits (20 and 30 words) and the banned-words list (Requirement 14.4) are testable in one place. Theme tokens live in one CSS file and are checked for contrast in a unit test.

### PWA (`vite.config.ts`, `sw`)
`vite-plugin-pwa` generates the manifest and a Workbox precache of the app shell. Runtime caching is empty, so Registry and counterparty responses are never cached (Requirement 15.6). Update mode is `prompt`: a banner offers the update and `registerSW`'s `updateServiceWorker(true)` runs only after acceptance. The `openid-credential-offer` protocol handler is declared in the manifest `protocol_handlers`. The CSP is emitted as a `<meta>` tag by a small Vite plugin and as a header in the hosting config, with `connect-src 'self'` plus the Registry origin (build time) and the Counterparty_Hosts. Because Counterparty_Hosts are chosen at run time, the static CSP for the demo lists the demo hosts at build time. The run-time `HostGuardedFetch` allow-list remains authoritative.

## Data Models

```ts
interface PasskeyRecord { credentialId: Uint8Array; rpId: string; mode: UnlockMode; prfSupported: boolean; prfSalt?: Uint8Array /* 32 random bytes, the PRF eval input */; hkdfSalt?: Uint8Array /* 32 random bytes, HKDF salt, PRF_Mode only */; }
type OwnerKeyRecord =
  | { mode: 'prf'; wrapped: Uint8Array; iv: Uint8Array; publicJwk: PublicJwk; did: Did; createdAt: number }
  | { mode: 'policy'; privateKey: CryptoKey; publicJwk: PublicJwk; did: Did; createdAt: number };
interface StoredPerson { id: string; issuer: string; name: string; expiresAt: number; token: string; }
interface StoredBinding { id: string; agentDid: Did; expiresAt: number; credential: string; createdAt: number; }
interface StoredMandate { id: string; agentDid: Did; limits: MandateLimits; expiresAt: number; credential: string; createdAt: number; }
interface ChallengeRecord { nonce: string; audience: string; purpose: string; expiresAt: number; state: 'pending' | 'approved' | 'denied' | 'expired'; decidedAt?: number; }
interface ActivityEntry { at: number; kind: 'approved' | 'denied' | 'expired'; audience: string; purpose: string; }
interface IssuanceRecord { code: string; spentAt: number; }   // spent pre-authorized codes (Requirement 7.14); stored as a digest, not the code
```
Credential status on the agents screen is derived, never stored: `revoked` if `isRevoked(list, id)`, else `expired` if `expiresAt <= now`, else `active`. Only the Key_Store holds secrets; the private key is stored as a `CryptoKey` object, not as bytes.

## Correctness Properties

*A property is a statement that must hold for all inputs in its domain. Each one is tested with fast-check at 100 cases or more, in `*.property.test.ts` files next to the code.*

### Property 1: The key available to the Signer is non-extractable
For every generated Owner key in either mode, the private `CryptoKey` that the Signer can use (the stored key in Policy_Mode, the Unlocked_Key from `unwrapOwnerKey` in PRF_Mode) has `extractable === false`, `usages` equal to `['sign']`, and `crypto.subtle.exportKey` on it rejects. **Validates: Requirements 1.4, 1.7, 2.3, 16.1.**
### Property 2: Proof JWT built with the Owner Signer verifies and has the right shape
For every audience, nonce and issue time, `signProofJwt` called with the owner Signer (granted) returns a JWT whose signature verifies under the stored public key, whose `aud` and `nonce` equal the inputs, whose `iat` equals `floor(time / 1000)`, and whose `kid` equals the Owner_Did. It has no `jwk`, `x5c`, `jku` or `d` header. **Validates: Requirements 4.1, 4.2, 7.3, 7.6, 16.2.**

### Property 3: A Proof JWT never verifies under another key
For every public key different from the stored one, verifying a Wallet-built Proof JWT fails. **Validates: Requirements 16.3.**

### Property 4: Signing needs exactly one fresh grant
For every sequence of 0 to 50 Signer calls, each preceded by a granted result, a denied result or nothing, a signature is produced only after a granted result, each grant yields at most one signature per step it names, a repeated step is rejected, a grant for `['challenge', 'mandate']` allows exactly those two signatures in that order and rejects a third signature and the reverse order, a reused grant is rejected, a grant older than 60 s is rejected, and a forged `Grant` object is rejected. `crypto.subtle.sign` is never called for a rejected call. After the last step, or after any failed step, the ledger holds no Unlocked_Key. **Validates: Requirements 2.7, 4.5, 4.6, 4.9, 16.6.**

### Property 5: Signer failure is fail-closed through the Seal
For every Seal signing function (`issueBinding`, `issueMandate`, `signChallenge`, `signProofJwt`) and every Signer failure (`no_grant`, `grant_consumed`, `grant_expired`, `wrong_step`, `key_missing`, `sign_failed`, a PRF-mode grant with no Unlocked_Key, a `subtle.sign` that returns a non-64-byte value), the Seal returns `{ ok: false, reason: 'invalid_signature' }` and the Wallet stores nothing and returns no credential. **Validates: Requirements 4.6, 4.7, 4.8, 12.11.**
### Property 6: Revocation list round-trip, idempotence and monotonicity
For every list of 0 to 100 ids and every id, serialize then parse then serialize gives an equal list. Revoking an id twice equals revoking it once. Revoking never removes an existing id. **Validates: Requirements 13.9, 13.10, 13.11, 16.4.**

### Property 7: Offer parse and print round-trip, and malformed input never throws
For every valid offer, parse then print then parse yields an equal offer. For every string up to 10,000 characters that is not a valid offer, `parseOffer` returns a rejection and does not throw. **Validates: Requirements 5.5, 5.6, 5.7, 5.8, 16.5.**

### Property 8: Expired or used challenges are never signed
For every generated challenge that is expired (`now >= expiresAt`) or whose nonce was already decided, `approveChallenge` returns a rejection, produces no response, and never calls `gate.request`. **Validates: Requirements 11.8, 11.9, 16.7.**

### Property 9: Binding expiry never exceeds 30 days
For every agent DID and validity from 1 second to 30 days, the issued Binding_Credential passes Seal `verifyBinding`, names the agent DID, and expires no later than `issuedAt + 30 days`. For every validity above 30 days, the Wallet returns a rejection and does not call the gate. **Validates: Requirements 10.7, 10.8, 16.8, 16.9.**

### Property 10: Mandate never outlives its not-after date
For every valid mandate form, the issued Mandate_Credential's expiry is at most `notAfter`, and `authorize` from the Seal denies any action outside its limits. For every invalid form (duration outside 1 to 1440, `notAfter <= notBefore`, `notAfter <= now`), no credential is issued. For every failure of either signature in `approveChallengeWithMandate`, no Challenge_Response is released and no Mandate_Credential is stored. **Validates: Requirements 12.4, 12.5, 12.7, 12.11.**

### Property 11: No request leaves the host allow-list
For every URL whose origin is not in the Configured_Hosts, `HostGuardedFetch` rejects before calling the underlying `fetch`. For every string that is not an absolute `https` origin (or `http` on localhost in dev), `parseHostOrigin` rejects and the stored hosts are unchanged. **Validates: Requirements 3.1, 3.2, 3.6, 3.7.**

### Property 13: The wrapped key is bound to the PRF output and never stored in the clear
For every PRF output, a key wrapped under the AES-GCM key derived from it unwraps under the same output into a key whose signatures verify under the stored public JWK, and unwrapping under any different output rejects. The Key_Store record written in PRF_Mode holds no `CryptoKey` of type `private`, and its bytes do not import as `pkcs8` or as a JWK with `d`. Two wraps of the same key differ (fresh IV). **Validates: Requirements 1.2, 1.3, 2.3, 16.11.**

### Property 14: The Assertion_Check accepts only a fully matching assertion
For every generated assertion, `assertionCheck` accepts it only if the credential id, client data type, challenge, origin and rp id hash all match and the user-verified flag is set. Changing any one of them, or malformed bytes of any length, gives a rejection and never throws. **Validates: Requirements 2.5, 2.6.**

### Property 12: A pre-authorized code and a nonce are used at most once
For every issuance run, each pre-authorized code is sent to the token endpoint at most once across runs, and each nonce appears in at most one Proof JWT. **Validates: Requirements 7.13, 7.14.**

Unit tests (not properties): the Unlock_Gate selects PRF_Mode when the double returns a PRF output and Policy_Mode otherwise, and the Policy_Mode notice appears only in Policy_Mode (Requirement 16.10); the failure messages and the banned-words list (Requirement 14); manifest fields (Requirement 15.1); missing capability messages (Requirement 1.7).

## Error Handling

- **Flows return `Result`**, never throw to the UI. Exceptions are caught at the flow boundary and mapped to a typed code.
- **User messages come from `messages.ts`.** Seal failures show the Seal reason (Requirements 8.4, 12.8). Signer failures show "signing failed".
- **Fail closed.** A Seal failure, a Passkey failure, a network failure or a Key_Store failure leaves the Key_Store unchanged and produces no credential, response or revocation record.
- **Atomic writes.** Every multi-record change is one IndexedDB transaction: key plus passkey, replace person, challenge outcome plus activity log, revocation list.
- **Network.** 10 s for metadata and the registry key, 30 s for token, nonce and credential. A timeout is an abort with a retry option where the requirements allow it (at most 3 retries per offer). A spent pre-authorized code is never retried.
- **Logging.** The logger accepts only an allow-list of fields (event name, stage, code). It has no parameter that could carry a key, PRF output or token (Requirement 3.3). A test greps the log output of the e2e run, in both modes, for the private key `d`, access tokens and the PRF output.

## Testing Strategy

- **Runner.** Vitest, `jsdom` for UI tests, `fake-indexeddb` for the store. Native WebCrypto from Node 22 for real non-extractable keys in tests. `pnpm --filter @trick-or-trust/wallet test` runs everything once and exits non-zero on any failure.
- **Property tests.** The fourteen properties above, 100 or more runs each, using the Seal's own arbitraries only where they are exported. Otherwise the Wallet defines its own generators in `src/testing/`.
- **Signer tests.** Run against a real `crypto.subtle` key and against an injected `subtle` that throws, returns the wrong length, or never settles. They also run through the real Seal functions, so the Seal's own Signer checks are exercised from the Wallet side.
- **WebAuthn.** A test double implements `WebAuthnPort`. It can return a deterministic PRF output or none, deny, cancel, time out, and return assertions that differ in credential id, challenge, origin, rp id hash or user-verified flag. Key-protection tests use real WebCrypto from Node 22.
- **End-to-end (Requirement 17).** The real Registry `createApp` with `InMemoryStore`, a stubbed GitHub client, a fixed clock and the host-guarded `fetch` pointed at `app.request`. Cases: nominal issuance, second redemption rejected, reused nonce rejected, invalid credential signature rejected (a Registry whose signing key differs from the pinned DID), gate denied (no proof, no credential request). The test fails if `fetch` is called for any host outside the test process.
- **Accessibility and look.** Unit tests for contrast of the theme tokens, touch target size tokens, accessible names for every control in the rendered screens, and the banned-word and word-limit checks over `messages.ts`.
- **Architecture test.** `architecture.test.ts` asserts that Wallet sources import credential logic only from `@trick-or-trust/seal`, that only `signer.ts` references `subtle.sign`, that only `key-protection.ts` references `wrapKey`, `unwrapKey` and `generateKey`, that nothing but the Key_Store writes to IndexedDB, that only `hosts.ts` references `fetch`, that no source constructs a `PrivateJwk` or imports `jose` signing APIs (`SignJWT`, `CompactSign`, `FlattenedSign`), and that no source in `packages/seal` imports from `apps/wallet`.
- **Docs.** Add the Wallet to `docs/kiro-usage.md` (spec, property tests, steering, hooks used). Update the existing `seal-signer-callback` row to say the Wallet consumes it.

## Risks and open points

- **Losing PRF means a reset.** In PRF_Mode the Wallet shows a clear notice at setup and on the settings screen that losing PRF support (new device, lost or removed passkey, an authenticator that stops returning the PRF output) makes the key impossible to unlock, and that the remedy is to reset the Wallet and bind the agents again. When an unlock fails for that reason the Wallet says so and offers the reset behind the delete-all confirmation, deleting nothing before the Owner confirms (Requirements 2.14, 2.15). The `PrfLossNotice` component is separate from `PolicyNotice` and a test asserts it appears only in PRF_Mode.
- **PRF availability.** Platform authenticators differ, and some report PRF support at registration but return no output at assertion. The Wallet decides by the assertion, not by the registration flag (Requirement 2.2). Both modes are specified and tested through the double. There is no key recovery, which is a stated non-goal.
- **Policy_Mode is weaker.** A script running in the Wallet origin could sign with the stored key. The design reduces that risk with a strict CSP and same-origin assets, and says it to the Owner in the UI (Requirement 2.11). The threat model in `docs/` records it.
- **No assertion signature verification.** The Wallet checks the assertion fields but not its signature. In PRF_Mode the AES-GCM unwrap is the real check. In Policy_Mode the gate is a local policy, so the signature would add no protection against code in the same origin.
- **Unwrapped key lifetime in memory.** The Unlocked_Key is a non-extractable handle, so script cannot read its bytes, but it can use the handle until the Wallet drops it. The ledger drops it at the first `take` and at `release`. During the setup step the generated private key is extractable for the length of one function call, and the code that wraps it is the only reference holder.
- **Counterparty-host CSP.** A static CSP cannot list hosts chosen at run time. The design lists the demo hosts at build time and keeps `HostGuardedFetch` as the runtime allow-list.
- **Registry as a test dependency.** The e2e test reaches the Registry through a Vitest alias `@registry-test` to `apps/registry/src`, with a `workspace:*` devDependency on `@trick-or-trust/registry`. This couples the two test setups and is accepted for this spec. Production code never imports the Registry.