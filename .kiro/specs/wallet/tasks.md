# Implementation Plan: Wallet

## Overview

Build `apps/wallet` bottom-up: package scaffold, configuration and the host allow-list, the Key_Store, key protection (PRF_Mode and Policy_Mode), the Unlock_Gate and grant ledger, the Seal-backed Signer, then the flows (setup, offer, issuance, binding, challenge, mandate, revocation), the end-to-end test against the real Registry, the React UI, the PWA shell, and documentation. Every task is required, including all tests.

Language: TypeScript (strict), React, Vite, Vitest, fast-check. Run tools with `pnpm --filter @trick-or-trust/wallet <script>`, never `npx`. Exact dependency versions only; verify each package name and version against the registry before adding it (see the table in `design.md`). Tests sit next to the code (`*.test.ts`, `*.property.test.ts`). Property tests run at least 100 cases and carry the tag `Feature: wallet, Property N: ...`. All code, comments and UI text are in English. No custom cryptography: WebCrypto and the Seal only. No source file may modify the Registry or the Seal.

## Tasks

- [ ] 1. Scaffold the `apps/wallet` package
  - [ ] 1.1 Create the package and build configuration
    - `apps/wallet/package.json` named `@trick-or-trust/wallet` with scripts `build`, `typecheck`, `test` (`vitest --run`), exact versions for every dependency, `@trick-or-trust/seal` as `workspace:*`, and `@trick-or-trust/registry` as a `workspace:*` devDependency
    - `tsconfig.json` extending `../../tsconfig.base.json` with `strict`, DOM libs and the React JSX setting; `index.html`; `vite.config.ts` with the React plugin; a placeholder `src/main.tsx` and `src/App.tsx`
    - Run `pnpm install` and confirm `pnpm --filter @trick-or-trust/wallet typecheck` and `build` pass
    - _Requirements: 18.1, 18.2, 18.3, 18.11_
  - [ ] 1.2 Configure Vitest and test support
    - `vitest.config.ts` with `jsdom` environment for `*.test.tsx`, node for others, `include` for `src/**/*.test.ts(x)` and `src/**/*.property.test.ts`, the alias `@registry-test` pointing at `../registry/src`, and a setup file that installs `fake-indexeddb`
    - `src/testing/` with shared generators (DIDs, offers, challenges, revocation ids), a fixed clock, and a WebCrypto key helper
    - A constant `RUNS = 100` used by every property test
    - _Requirements: 16.11, 16.12, 18.4, 18.6_
  - [ ] 1.3 Write the architecture test `src/architecture.test.ts`
    - Credential logic imported only from `@trick-or-trust/seal`; only `signer.ts` references `subtle.sign`; only `key-protection.ts` references `wrapKey`, `unwrapKey`, `generateKey`; only `hosts.ts` references `fetch`; only the Key_Store touches IndexedDB; no `PrivateJwk` construction; no `jose` signing APIs (`SignJWT`, `CompactSign`, `FlattenedSign`); no import from `apps/registry` outside tests; nothing in `packages/seal` imports the Wallet
    - _Requirements: 3.3, 4.3, 4.4, 18.5_

- [ ] 2. Configuration and host allow-list
  - [ ] 2.1 Implement `src/config.ts` with `loadWalletConfig`
    - Read `VITE_REGISTRY_ORIGIN` and `VITE_REGISTRY_DID`; validate the origin and the DID with the Seal `didToJwk`; return a `Result` with `registry_origin_missing`, `registry_origin_invalid`, `registry_did_missing`, `registry_did_invalid`
    - Write unit tests for each failure and for a valid config
    - _Requirements: 18.7, 18.8_
  - [ ] 2.2 Implement `src/hosts.ts`
    - `parseHostOrigin(input, dev)` accepts only an absolute `https` origin or `http` on `localhost` in development; rejects paths, queries, fragments, credentials, other schemes and input over 253 characters
    - `createHostGuardedFetch(getHosts, rawFetch, { timeoutMs })` rejects any origin outside the Configured_Hosts before calling `rawFetch`, never retries, and applies the timeout with `AbortController`
    - Write unit tests for accepted and rejected inputs and for the blocked-before-call behavior
    - _Requirements: 3.1, 3.2, 3.6, 3.7_
  - [ ] 2.3 Write property test for the host allow-list in `src/hosts.property.test.ts`
    - **Property 11: No request leaves the host allow-list**
    - **Validates: Requirements 3.1, 3.2, 3.6, 3.7**

- [ ] 3. Key_Store
  - [ ] 3.1 Define the `KeyStore` port and the data models in `src/store/types.ts`
    - `OwnerKeyRecord` (PRF and Policy variants), `PasskeyRecord`, `StoredPerson`, `StoredBinding`, `StoredMandate`, `ChallengeRecord`, `ActivityEntry`, `IssuanceRecord`, hosts and revocation list text
    - Add an in-memory implementation for unit tests of the flows
    - _Requirements: 1.4, 2.2, 3.8, 9.1, 10.9, 11.12, 12.6, 13.3_
  - [ ] 3.2 Implement the IndexedDB Key_Store in `src/store/idb-store.ts` using `idb`
    - One database `ttt-wallet` with the object stores from the design
    - `createOwnerIfAbsent` writes the owner key record and the Passkey record in one transaction and returns `exists` without writing when an owner is present
    - `replacePerson` is one transaction; challenge outcome plus activity log is one transaction; `deleteAll` clears every store in one transaction
    - Spent pre-authorized codes are stored as a digest, never as the code
    - _Requirements: 1.4, 1.8, 1.10, 3.8, 3.9, 8.8, 11.11, 7.14_
  - [ ] 3.3 Write unit tests for the Key_Store with `fake-indexeddb`
    - A failed transaction leaves no partial setup; existing owner is never overwritten; `replacePerson` leaves exactly one credential per issuer; `deleteAll` removes everything after confirm and nothing when the removal fails; read failures surface as errors, not as empty results
    - _Requirements: 1.8, 1.10, 3.8, 3.9, 8.8, 9.7, 9.8_

- [ ] 4. Key protection (`src/key-protection.ts`)
  - [ ] 4.1 Implement `checkPlatform`, `generateProtectedKey` and `unwrapOwnerKey`
    - PRF variant: HKDF-SHA-256 from the PRF output to a non-extractable AES-GCM key (`wrapKey`, `unwrapKey` usages); generate an ECDSA P-256 pair with `extractable: true`; `wrapKey('pkcs8', ...)` with a fresh 12-byte IV; return only `wrapped`, `iv` and the public JWK reduced to `kty, crv, x, y`; drop every reference to the private key and the AES key before returning
    - `unwrapOwnerKey` uses `unwrapKey('pkcs8', ..., { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])` and rejects on a wrong PRF output
    - Policy variant: `generateKey` with `extractable: false` and usages `['sign', 'verify']`; the stored private key has usages `['sign']` only
    - `checkPlatform` names the missing capability (ES256, AES-GCM, HKDF, IndexedDB, WebAuthn with a user-verifying platform authenticator), using `@simplewebauthn/browser` capability helpers
    - Derive the Owner_Did with the Seal `jwkToDid`
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.7, 1.9, 2.3_
  - [ ] 4.2 Write unit tests in `src/key-protection.test.ts`
    - Each missing capability gives a message naming it and creates nothing; the PRF record has no `CryptoKey`; the Policy key has `extractable` false and usages `['sign']`; `exportKey` rejects on both the stored key and the Unlocked_Key; the DID begins with `did:jwk:`
    - _Requirements: 1.5, 1.7, 1.9_
  - [ ] 4.3 Write property test for key extractability in `src/key-protection.extractable.property.test.ts`
    - **Property 1: The key available to the Signer is non-extractable**
    - **Validates: Requirements 1.4, 1.7, 2.3, 16.1**
  - [ ] 4.4 Write property test for wrapping in `src/key-protection.wrap.property.test.ts`
    - **Property 13: The wrapped key is bound to the PRF output and never stored in the clear**
    - **Validates: Requirements 1.2, 1.3, 2.3, 16.11**

- [ ] 5. Unlock_Gate
  - [ ] 5.1 Implement `assertionCheck` in `src/unlock/assertion-check.ts`
    - Pure function: credential id equality, `clientDataJSON.type === 'webauthn.get'`, challenge equality, origin equality, `authenticatorData` rp id hash equals `SHA-256(rpId)` (WebCrypto), user-verified flag `0x04`; never throws; rejects malformed bytes
    - _Requirements: 2.6_
  - [ ] 5.2 Write property test for the Assertion_Check in `src/unlock/assertion-check.property.test.ts`
    - **Property 14: The Assertion_Check accepts only a fully matching assertion**
    - **Validates: Requirements 2.5, 2.6**
  - [ ] 5.3 Implement `WebAuthnPort` and its adapters
    - The real adapter calls `navigator.credentials.create/get` with `userVerification: 'required'`, `authenticatorAttachment: 'platform'` and the PRF extension, and returns the raw PRF `ArrayBuffer` as `Uint8Array`
    - A test double in `src/testing/webauthn-double.ts` that can return a deterministic PRF output or none, deny, cancel, time out, and mutate credential id, challenge, origin, rp id hash or the user-verified flag
    - _Requirements: 2.1, 2.2, 2.4, 16.10, 17.7_
  - [ ] 5.4 Implement `GrantLedger` in `src/unlock/grant-ledger.ts`
    - `mint(steps)` for one purpose or exactly `['challenge', 'mandate']`; `take(grant, step, now)` returns `ok` only for the next named step and advances a cursor, `wrong_step` for a repeat, skip or other order, `consumed` after the last step, `expired` after 60 s from `issuedAt` (the limit covers all steps), `unknown` for grants it did not mint; frozen `Grant` objects; the Unlocked_Key is attached to the entry and deleted after the last step, on any failed step, on expiry and on `release`
    - _Requirements: 2.7, 4.5, 4.6, 4.9_
  - [ ] 5.5 Implement `UnlockGate` in `src/unlock/gate.ts`
    - `request(steps)`: one Passkey prompt per grant; fresh challenge of at least 32 bytes that differs from every earlier one, `port.get`, `assertionCheck`; in PRF_Mode for signing purposes require the PRF output and unwrap; `['revoke']` mints a grant without a key; any step combination other than one purpose or `['challenge', 'mandate']` is rejected with `invalid_steps`; 60 s timeout; any failure returns a typed denial and changes nothing in the Key_Store
    - `mode()` reads the Passkey record; no Passkey gives `no_passkey` and disables signing
    - _Requirements: 2.3, 2.4, 2.5, 2.7, 2.8, 2.9, 2.10, 13.2_
  - [ ] 5.6 Write unit tests for the gate in `src/unlock/gate.test.ts`
    - A two-step grant needs one prompt only; an invalid combination is rejected; mode selection: PRF output present gives PRF_Mode, absent gives Policy_Mode (Requirement 16.10); cancel, verification failure, check failure, missing PRF output, failed unwrap and 60 s timeout all deny and leave the Key_Store unchanged; challenges are unique and at least 32 bytes
    - _Requirements: 2.2, 2.5, 2.7, 2.8, 16.10_

- [ ] 6. Seal Signer backed by the Owner key
  - [ ] 6.1 Implement `src/signer.ts` with `createOwnerSigner` and `SignerError`
    - Take `{ grant, step, ledger, store, clock }`; read the Owner record once (`key_missing` if absent); return a frozen `{ publicJwk, sign }`
    - `sign(data)`: `ledger.take(grant, step, now)` first (consumes that step), choose the Unlocked_Key (PRF_Mode) or the stored key (Policy_Mode), `subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, TextEncoder(data))`, require 64 bytes, return `jose` `base64url.encode`; map every failure to a `SignerError` code; after the last step, or after any failed step, call `ledger.release`
    - Never create or substitute a key; no partial signature
    - _Requirements: 4.1, 4.2, 4.4, 4.5, 4.6, 4.7, 4.9_
  - [ ] 6.2 Write unit tests in `src/signer.test.ts`
    - Each `SignerError` code including `wrong_step`; a two-step grant signs the challenge then the mandate with the same unlocked key and then drops it; a signature that verifies under the stored public JWK; unpadded base64url of 64 bytes; `subtle.sign` that throws, returns the wrong length or never settles; the Unlocked_Key is dropped after success and after failure
    - _Requirements: 4.1, 4.6, 4.7, 4.9_
  - [ ] 6.3 Write property test for grant use in `src/signer.grants.property.test.ts`
    - **Property 4: Signing needs exactly one fresh grant**
    - **Validates: Requirements 2.7, 4.5, 4.6, 4.9, 16.6**
  - [ ] 6.4 Write property test for fail-closed signing through the Seal in `src/signer.seal.property.test.ts`
    - **Property 5: Signer failure is fail-closed through the Seal**
    - **Validates: Requirements 4.6, 4.7, 4.8**
  - [ ] 6.5 Write property test for the Proof JWT in `src/signer.proof.property.test.ts`
    - **Property 2: Proof JWT built with the Owner Signer verifies and has the right shape**
    - **Property 3: A Proof JWT never verifies under another key**
    - **Validates: Requirements 4.1, 4.2, 7.3, 7.6, 16.2, 16.3**

- [ ] 7. Setup flow
  - [ ] 7.1 Implement `src/flows/setup.ts`
    - Order: `checkPlatform`, register the Passkey with a fresh challenge and the PRF extension, run an assertion with a PRF evaluation on a random 32-byte salt, choose PRF_Mode only if an output is returned, generate the protected key, derive the DID, store key and Passkey record with `createOwnerIfAbsent` in one transaction
    - Existing owner: return it unchanged; any failure: no partial setup, typed error, retry allowed
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.8, 1.10, 2.1, 2.2, 2.12, 2.13_
  - [ ] 7.2 Write unit tests in `src/flows/setup.test.ts`
    - PRF and Policy setups with the double; Passkey cancel creates no key; key generation or store failure leaves nothing behind and allows retry; second setup keeps the first key and shows its DID; the mode and the PRF salt are recorded before success
    - _Requirements: 1.8, 1.10, 2.2, 2.12, 2.13_

- [ ] 8. Checkpoint - Ensure all tests pass
  - Run `pnpm --filter @trick-or-trust/wallet typecheck` and `test`; fix root causes; ask the user if questions arise.

- [ ] 9. Credential offers
  - [ ] 9.1 Implement `src/flows/offer.ts` with `parseOffer` and `printOffer`
    - Reject input over 8,192 characters before parsing; accept `openid-credential-offer://?credential_offer=<url-encoded JSON>` and the pre-authorized code grant; require `PersonCredential` and a `pre-authorized_code`; never throw; `printOffer` produces the same link form
    - Reject an offer whose `credential_issuer` is outside the Configured_Hosts before any request
    - _Requirements: 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9_
  - [ ] 9.2 Write property test in `src/flows/offer.property.test.ts`
    - **Property 7: Offer parse and print round-trip, and malformed input never throws**
    - **Validates: Requirements 5.5, 5.6, 5.7, 5.8, 16.5**
  - [ ] 9.3 Write unit tests in `src/flows/offer.test.ts`
    - Valid offer; missing code; wrong configuration id; oversize input; foreign issuer rejected with the issuer origin in the message and no request made
    - _Requirements: 5.7, 5.8, 5.9_

- [ ] 10. OID4VCI issuance
  - [ ] 10.1 Implement metadata, token, nonce and credential steps in `src/flows/issuance.ts`
    - Fetch issuer and authorization server metadata (10 s each); check issuer equality and that every endpoint origin is allowed; token request with the pre-authorized code (spent immediately, success or error); nonce request; `gate.request('proof')`; `createOwnerSigner`; `signProofJwt({ signer, audience: credential_issuer, nonce })`; credential request with the bearer token and the JWT unchanged; 30 s timeouts on token, nonce and credential calls
    - No credential request and no stored credential on any failure; typed `IssuanceResult` with stage and code; at most 3 retries per offer, never reusing a spent code
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.9, 7.10, 7.14_
  - [ ] 10.2 Implement the nonce retry
    - On `invalid_nonce` or `use_fresh_nonce`, use the `c_nonce` from the error body or fetch a new one, request a new grant, build a new proof and repeat the credential request once; a second error aborts; each nonce appears in at most one proof
    - _Requirements: 7.11, 7.12, 7.13_
  - [ ] 10.3 Implement verification and storage of the Person_Credential
    - Fetch `/registry-key` (10 s), require its `did` to equal the pinned DID and the JWK to derive it; `verifyPersonPresentation` with the registry key, the pinned issuer and the clock; require `claims.sub` to equal the Owner_Did; discard and name the Seal reason on any failure; replacement needs `confirmReplace()` within 60 s; `replacePerson` in one transaction
    - _Requirements: 7.8, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8_
  - [ ] 10.4 Write unit tests in `src/flows/issuance.test.ts` with a stub `fetch`
    - Nominal run in both modes; metadata mismatch; endpoint outside the allow-list; metadata timeout and invalid JSON with retry; token and credential error codes; unlock denied (no credential request); `invalid_nonce` retry once then abort; invalid credential signature; registry key mismatch; replace confirmed, declined and timed out
    - _Requirements: 6.4, 6.5, 6.6, 6.7, 7.5, 7.9, 7.10, 7.11, 7.12, 8.4, 8.5, 8.6, 8.7_
  - [ ] 10.5 Write property test in `src/flows/issuance.property.test.ts`
    - **Property 12: A pre-authorized code and a nonce are used at most once**
    - **Validates: Requirements 7.13, 7.14**

- [ ] 11. Agent binding
  - [ ] 11.1 Implement `src/flows/binding.ts`
    - `prepareBinding` validates the Agent_Did with the Seal, rejects the Owner_Did, and returns the preview with the Owner name or "unknown"
    - `issueOwnerBinding` computes `expiresAt` from 1, 7 or 30 days, rejects anything above `MAX_BINDING_MS` before asking for a grant, requests `'binding'`, calls `issueBinding` with the Signer, stores the credential, and reports success only after the store write
    - _Requirements: 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 10.10, 10.11, 10.12, 10.13, 10.14_
  - [ ] 11.2 Write property tests in `src/flows/binding.property.test.ts`
    - **Property 9: Binding expiry never exceeds 30 days**
    - **Validates: Requirements 10.7, 10.8, 16.8, 16.9**
  - [ ] 11.3 Write unit tests in `src/flows/binding.test.ts`
    - Malformed and non-P-256 DIDs; own key; no Person_Credential gives "unknown"; Passkey failure issues nothing; store failure is not shown as bound; cancel stores nothing
    - _Requirements: 10.6, 10.10, 10.11, 10.12, 10.13, 10.14_

- [ ] 12. Owner challenges
  - [ ] 12.1 Implement `src/flows/challenge.ts`
    - `receiveChallenge` validates shape and rejects expired or already-decided nonces; `approveChallenge` re-checks expiry and the used-nonce set before it calls the gate, signs with `signChallenge`, then records the outcome and activity entry in one transaction and releases the response only if that write succeeds; `denyChallenge` records the denial; expiry marks the challenge expired
    - _Requirements: 11.1, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.10, 11.11, 11.12_
  - [ ] 12.2 Write property test in `src/flows/challenge.property.test.ts`
    - **Property 8: Expired or used challenges are never signed**
    - **Validates: Requirements 11.8, 11.9, 16.7**
  - [ ] 12.3 Write unit tests in `src/flows/challenge.test.ts`
    - Approve, deny, expire while pending, Passkey cancel keeps it pending, malformed challenge, store failure withholds the response, activity log entries
    - _Requirements: 11.2, 11.4, 11.6, 11.7, 11.10, 11.11, 11.12_

- [ ] 13. Mandates
  - [ ] 13.1 Implement `src/flows/mandate.ts` (built on the helpers of `src/flows/challenge.ts`)
    - `validateMandateForm`: duration an integer from 1 to 1440, `notAfter > notBefore`, `notAfter > now`, each failing field named; `approveChallengeWithMandate` requires all five confirmations plus the extra confirmation for an unbound agent (otherwise `not_confirmed`, no gate call), makes one `gate.request(['challenge', 'mandate'])`, signs the challenge with `signChallenge` and then calls `issueMandate` with `expiresAt = notAfter` on the same grant, and releases the response, stores the mandate, records the nonce and the activity entry in one transaction only if both signatures succeeded; on any failure nothing is released or stored, the grant is released, the challenge stays pending and the entered values are kept
    - _Requirements: 11.3, 11.5, 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 12.9, 12.10, 12.11_
  - [ ] 13.2 Write property test in `src/flows/mandate.property.test.ts`
    - **Property 10: Mandate never outlives its not-after date**
    - **Validates: Requirements 12.4, 12.5, 12.7, 12.11**
  - [ ] 13.3 Write unit tests in `src/flows/mandate.test.ts`
    - One Passkey prompt for approve plus mandate; either signature failing releases and stores nothing; prefilled and empty fields; control disabled until confirmed; unbound-agent warning needs a second confirmation; Seal rejection stores nothing and shows the reason; gate failure keeps the form values
    - _Requirements: 12.1, 12.2, 12.3, 12.8, 12.9, 12.10, 12.11_

- [ ] 14. Revocation
  - [ ] 14.1 Implement `src/flows/revocation.ts`
    - `revokeId` wraps the Seal `revoke`; `revokeCredential` asks the gate for `'revoke'`, produces the list with the Seal, stores it with `serializeRevocationList`, optionally adds the mandates of the same Agent_Did after the Owner accepts, and sends the list to no host; derive status (active, expired, revoked) without storing it; a list that fails `parseRevocationList` puts revocation in a `damaged` state until the Owner confirms a reset
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8, 13.9, 13.10, 13.11, 13.12, 13.13_
  - [ ] 14.2 Write property test in `src/flows/revocation.property.test.ts`
    - **Property 6: Revocation list round-trip, idempotence and monotonicity**
    - **Validates: Requirements 13.9, 13.10, 13.11, 16.4**
  - [ ] 14.3 Write unit tests in `src/flows/revocation.test.ts`
    - Dismissed dialog requests no Passkey check; failed check leaves the list unchanged; the list is displayed after a change; no network call is made; damaged list disables revocation until reset; offered mandate revocation only after acceptance
    - _Requirements: 13.2, 13.4, 13.7, 13.8, 13.12, 13.13_

- [ ] 15. Checkpoint - Ensure all tests pass
  - Run `pnpm --filter @trick-or-trust/wallet typecheck` and `test`; fix root causes; ask the user if questions arise.

- [ ] 16. End-to-end test against the real Registry
  - [ ] 16.1 Build the harness in `src/e2e/harness.ts`
    - Start `createApp` from `@registry-test/app` with `InMemoryStore`, a stubbed GitHub client, a fixed clock and a rate limiter, as `apps/registry/src/e2e.test.ts` does; bridge the Wallet's `fetch` to `app.request` so every call goes through HTTP routes; fail the test if any call targets a host outside the test process
    - _Requirements: 17.1, 17.2, 17.9_
  - [ ] 16.2 Write the nominal flow in `src/e2e/issuance.e2e.test.ts`
    - Run once in PRF_Mode and once in Policy_Mode: metadata, token, nonce, proof signed through the Signer, credential received; verify it with the Seal, check holder equals the Owner_Did and name equals the stubbed GitHub name
    - _Requirements: 17.2, 17.3, 17.7_
  - [ ] 16.3 Write the failure cases in `src/e2e/issuance.failures.e2e.test.ts`
    - Second redemption of the same code rejected and no extra credential; reused nonce rejected and nothing stored; a Registry whose key differs from the pinned DID returns a credential that the Wallet rejects with an issuance failure; the double denies the gate so no proof is built, no credential request is sent and nothing is stored
    - _Requirements: 17.4, 17.5, 17.6, 17.8_
  - [ ] 16.4 Write the log hygiene test in `src/e2e/hygiene.e2e.test.ts`
    - After the nominal runs in both modes, grep all captured log lines, URLs and non-Key_Store storage for the private key `d`, access tokens and the PRF output; none may appear
    - _Requirements: 3.3_

- [ ] 17. UI foundation
  - [ ] 17.1 Create `src/ui/messages.ts` and its tests
    - All user-facing strings in one module in English; tests check each element has at most 20 words (30 for errors and explanations), no banned word (`pact`, `possession`, `summoning`, `witchcraft`, `ritual`, `curse`, `spell`), and that every message about the agent step uses the word "binding"
    - _Requirements: 14.4, 14.5, 14.6_
  - [ ] 17.2 Create the theme, illustrations and shared components
    - One CSS file with Halloween tokens (contrast of at least 4.5 to 1 for body text, 3 to 1 for large text, touch targets of at least 48 by 48 px), `Illustration` (ghost, pumpkin, mask; decorative ones hidden from assistive technology), `PolicyNotice`, `PrfLossNotice`, `ProgressButton`, `OfflineBanner`
    - Unit tests compute the contrast ratios of the tokens and check target sizes
    - _Requirements: 2.11, 14.1, 14.2, 14.3, 14.7, 14.8_
  - [ ] 17.3 Create the app shell, routing and `useFlow`
    - `useFlow` runs a flow, shows progress, disables the starting button while it runs and re-enables it within 500 ms on failure or cancel, keeping entered data and showing the failure reason; wire the config check so a bad config disables only issuance and names the bad value; connectivity state disables issuance offline and re-enables within 2 seconds
    - _Requirements: 14.9, 14.11, 15.4, 15.5, 18.8_

- [ ] 18. Screens
  - [ ] 18.1 Onboarding, Identity and Settings screens
    - Setup shows the Policy_Mode notice or, in PRF_Mode, the `PrfLossNotice` (losing PRF support means resetting the Wallet) before the Owner continues; settings shows the `PrfLossNotice` in PRF_Mode and offers the reset behind the delete-all confirmation when an unlock fails because PRF is missing or the unwrap fails; identity shows the full Owner_Did within 1 second; settings shows the active mode, Counterparty_Host management with validation errors, and delete-all with confirmation
    - _Requirements: 1.6, 1.9, 2.10, 2.11, 2.14, 2.15, 3.6, 3.7, 3.8, 3.9, 14.3_
  - [ ] 18.2 Scan, Offer review and Credentials screens
    - Camera QR decoding with `jsqr` and a paste field that stays usable when the camera is denied; the `openid-credential-offer://` link handler; offer review; credentials list from the Key_Store with no network request, an "expired" label, delete with confirmation, empty state with a scan button, load error without the empty state
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.10, 8.3, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8_
  - [ ] 18.3 Binding screen
    - Camera or pasted Agent_Did, confirmation "Bind this agent?" with the shortened DID, owner name, validity choices of 1, 7 and 30 days with 30 preselected, Bind and Cancel buttons, Copy and Share actions after issuing, the Policy_Mode notice when applicable
    - _Requirements: 10.1, 10.2, 10.4, 10.8, 10.9, 10.13, 14.3, 14.10_
  - [ ] 18.4 Challenges and Mandate form screens
    - Pending list with audience, purpose, action and a countdown updated at least once per second; Approve and Deny with distinct labels; Approve disabled at expiry within 1 second; for a challenge that requests a mandate, the mandate form on the same decision screen with five fields, per-field confirmation and the unbound-agent warning, and one Approve that triggers a single Passkey prompt
    - _Requirements: 11.1, 11.2, 11.3, 11.7, 12.1, 12.2, 12.9, 14.3, 14.10_
  - [ ] 18.5 Agents and Revocation screens
    - List with id, kind, Agent_Did, expiry and status; Revoke dialog naming the credential; displayed serialized list with copy and export; damaged-list state with reset confirmation
    - _Requirements: 13.1, 13.2, 13.5, 13.8, 13.12, 13.13, 14.3, 14.10_
  - [ ] 18.6 Write UI tests
    - `PrfLossNotice` appears only in PRF_Mode (setup and settings) and states the reset remedy in at most 30 words; a failed PRF unlock shows the reset offer and deletes nothing before confirmation; every button, meaningful image and form field has a non-empty accessible name; progress indicator and disabled button during a flow and re-enabled within 500 ms after failure; the Policy_Mode notice appears on identity, approval, binding, mandate and revocation screens only in Policy_Mode; no horizontal overflow classes at 360 px; primary and secondary buttons carry different labels
    - _Requirements: 2.11, 2.14, 2.15, 14.1, 14.8, 14.9, 14.10, 14.11_

- [ ] 19. PWA shell and Content-Security-Policy
  - [ ] 19.1 Configure `vite-plugin-pwa`
    - Manifest (name 1 to 45 characters, short name 1 to 12, `display: standalone`, theme color, 192 and 512 icons with a maskable one, `protocol_handlers` for `openid-credential-offer`); Workbox precache of the shell with no runtime caching of Registry or counterparty responses; update mode `prompt` (apply only after the Owner accepts, dismissal keeps the current version and shows the notice again on next load); install button hidden in standalone display mode
    - _Requirements: 5.3, 15.1, 15.2, 15.3, 15.6, 15.7, 15.8, 15.9, 15.10_
  - [ ] 19.2 Emit the Content-Security-Policy
    - A small Vite plugin writes the CSP `<meta>` tag: `script-src 'self'`, `connect-src` with the Wallet origin, the Registry origin and the configured demo hosts, all assets from the Wallet origin only
    - _Requirements: 3.4, 3.5_
  - [ ] 19.3 Write tests for the PWA output
    - Manifest fields and icon sizes; CSP contents; the built output references no foreign origin; no runtime cache rule for foreign hosts
    - _Requirements: 3.4, 3.5, 15.1, 15.6_

- [ ] 20. Documentation
  - [ ] 20.1 Write `apps/wallet/README.md`
    - Three topics: run locally, install on a phone, configure the Registry origin and pinned Registry identifier; describe PRF_Mode and Policy_Mode in plain words
    - _Requirements: 18.9_
  - [ ] 20.2 Update `docs/kiro-usage.md` and the threat model
    - One line per Kiro feature used for the Wallet (spec, steering, hooks, property tests); update the `seal-signer-callback` row to say the Wallet uses it; record in `docs/` that Policy_Mode is a local policy gate and that PRF_Mode protects the key with the authenticator
    - _Requirements: 18.10, 2.11_

- [ ] 21. Final checkpoint - Full Wallet, Seal and Registry suites
  - Run `pnpm --filter @trick-or-trust/wallet typecheck`, `build` and `test`, then the Seal and Registry `typecheck` and `test`; confirm no existing test file changed; ask the user if questions arise.
## Notes

- Every task is required; none is optional. Each property test is a separate task and a separate file so tasks can run in parallel without file conflicts.
- Decisions recorded in the spec: approving a challenge that requests a mandate is one Owner decision with one passkey prompt, and the grant allows exactly two signatures, challenge then mandate, in that order; the Wallet publishes nothing (the future Gatekeeper spec owns revocation publishing); PRF_Mode wraps the key and never stores it unwrapped; Policy_Mode is shown to the Owner as a weaker device check; assertion signatures are not verified (no `@simplewebauthn/server`); the e2e test reaches the Registry through the `@registry-test` Vitest alias.
- Property numbers refer to `design.md`. Properties 1 to 14 each have exactly one test task, except Properties 2 and 3, which share task 6.5.
- The Registry and the Seal are not modified by this plan. A change needed there is reported, not made.

## Task Dependency Graph
```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3", "2.1", "2.2", "3.1", "4.1", "5.1", "5.3", "5.4", "17.1"] },
    { "id": 3, "tasks": ["2.3", "3.2", "4.2", "4.3", "4.4", "5.2", "5.5", "17.2"] },
    { "id": 4, "tasks": ["3.3", "5.6", "6.1"] },
    { "id": 5, "tasks": ["6.2", "6.3", "6.4", "6.5", "7.1"] },
    { "id": 6, "tasks": ["7.2"] },
    { "id": 7, "tasks": ["8"] },
    { "id": 8, "tasks": ["9.1", "11.1", "12.1", "14.1"] },
    { "id": 9, "tasks": ["9.2", "9.3", "10.1", "11.2", "11.3", "12.2", "12.3", "13.1", "14.2", "14.3"] },
    { "id": 10, "tasks": ["10.2", "13.2", "13.3"] },
    { "id": 11, "tasks": ["10.3"] },
    { "id": 12, "tasks": ["10.4", "10.5"] },
    { "id": 13, "tasks": ["15"] },
    { "id": 14, "tasks": ["16.1", "17.3"] },
    { "id": 15, "tasks": ["16.2", "16.3", "16.4", "18.1", "18.2", "18.3", "18.4", "18.5"] },
    { "id": 16, "tasks": ["18.6", "19.1"] },
    { "id": 17, "tasks": ["19.2"] },
    { "id": 18, "tasks": ["19.3", "20.1", "20.2"] },
    { "id": 19, "tasks": ["21"] }
  ]
}
```