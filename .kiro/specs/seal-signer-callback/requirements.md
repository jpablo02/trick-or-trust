# Requirements Document

## Introduction

The Seal (`packages/seal`) signs with a `PrivateJwk`: a JWK that contains the private scalar `d`. The Wallet (PWA) keeps the Owner key as a non-extractable WebCrypto `CryptoKey`, which cannot be exported to a JWK, so the Wallet cannot call the Seal's signing functions today.

This feature lets the Seal's signing functions accept a **Signer** instead of a `PrivateJwk`. A Signer is an object `{ publicJwk, sign(data) }`. The Seal builds the JWS or SD-JWT and hands the exact signing input to `sign`. The Signer returns an ES256 signature, and the Seal checks that signature against `publicJwk` before using it. The private key never enters the Seal.

Findings from reading `packages/seal/src` that shape these requirements:

- **No sync-to-async break.** `issueBinding`, `issueMandate`, `issuePersonCredential`, `signChallenge` and `createPresentation` are all exported through `guard(...)`, which always returns a `Promise<Result<T>>`. They are already async, so accepting a Signer needs no async variants and no change to the call style of existing `PrivateJwk` callers. `createChallenge` is synchronous but does not sign, so it is out of scope. The question "how is backward compatibility of sync callers preserved" therefore resolves to: nothing to preserve, no function changes its return type (Requirement 7).
- **Same field names.** The existing key arguments are `ownerKey` (binding, mandate, challenge), `registryKey` (person) and `holderKey` (presentation). They keep their names and accept `PrivateJwk | Signer`. Widening an argument type does not break existing callers.
- **Signing funnels through two internal points.** `jws.ts#signJws` (challenge) and `sdjwt.ts#makeSigner` (credentials and KB-JWT) both end in `platform.ts#signEs256(data, jwk)`. A Signer replaces only that last step.
- **`createPersonPresentation` does not sign** (it has no KB-JWT), so it needs no Signer.

Decisions taken here, to confirm at design time (marked Open design question):

- **ODQ-1, OID4VCI proof helper: include it in the Seal.** The Registry verifies a proof JWT with `typ: openid4vci-proof+jwt`, `alg: ES256`, `kid` equal to the holder `did:jwk`, `aud` equal to the issuer, `iat` and `nonce`, and forbids `jwk`, `x5c`, `jku` and `d` headers (`apps/registry/src/proof.ts`). `jose`'s `CompactSign` signs only with a key object, not with a callback, so without a Seal helper the Wallet would have to assemble the JWS signing input by hand. A pure helper `signProofJwt` reuses the same internal JWS path and Signer checks, keeps JWS assembly in one place, and gives the Registry's verifier a matching producer. It adds no network code.
- **ODQ-2, failure reason for a faulty Signer: `invalid_signature`.** A Signer that throws, rejects, returns a malformed or wrong-length signature, or returns a signature that does not verify against `publicJwk` yields `invalid_signature`, in all functions. This adds no new Failure_Reason. A `publicJwk` that is not a valid public key yields the same reason the function returns today for an unusable `PrivateJwk`.
- **ODQ-3, no timeout in the Seal.** A Signer may wait for a biometric prompt, so the Seal imposes no time limit on `sign`. The caller (Wallet) owns cancellation and timeouts, and a rejection from `sign` fails closed under ODQ-2.

## Glossary

- **Seal**: The `packages/seal` TypeScript library.
- **Wallet**: The PWA (`apps/wallet`) that holds the Owner key and calls the Seal's signing functions. It depends on this spec (Wallet Requirement 4).
- **Registry**: The OID4VCI issuer (`apps/registry`) that verifies proof JWTs and issues Person_Credentials.
- **PrivateJwk**: The existing type in `types.ts`: an ES256 P-256 JWK that includes the private member `d`.
- **Signer**: An object `{ publicJwk: PublicJwk; sign: (data: string) => Promise<string> }`. `publicJwk` identifies the signing key. `sign` receives the signing input and resolves to a base64url ES256 signature.
- **Signing_Key**: Either a PrivateJwk or a Signer. This is the accepted type of the `ownerKey`, `registryKey` and `holderKey` arguments of the Signing_Functions and of the `signer` argument of `signProofJwt`.
- **Signing_Input**: The string handed to `sign`: for a JWS the ASCII string `base64url(protected header) + "." + base64url(payload)`, exactly the bytes that ES256 signs. The Seal never sends the Signer anything else.
- **Signer_Signature**: The value resolved by `sign`. It is valid only if it is a string, is well-formed unpadded base64url, decodes to exactly 64 bytes (IEEE P1363 `r || s`, 32 bytes each), and verifies as ES256 over the Signing_Input against `publicJwk`.
- **Signing_Functions**: The five existing functions `issueBinding`, `issueMandate`, `issuePersonCredential`, `signChallenge` and `createPresentation`.
- **Proof_Helper**: The new function `signProofJwt` that builds an OID4VCI proof JWT (Requirement 6).
- **Proof_JWT**: A compact JWS with `typ` `openid4vci-proof+jwt`, as verified by the Registry's `verifyProofJwt`.
- **Failure_Reason**: A value from the existing closed set `FAILURE_REASONS` in `types.ts`. This feature adds none.
- **Result**: The existing discriminated union `{ ok: true, value } | { ok: false, reason }`.
- **Clock**: The existing injected function returning the current time in epoch milliseconds.

## Requirements

### Requirement 1: Signer type and public API

**User Story:** As a Wallet developer, I want a documented `Signer` type exported by the Seal, so that I can wrap a non-extractable WebCrypto key and pass it to the Seal.

#### Acceptance Criteria

1. THE Seal SHALL declare the `Signer` type in `packages/seal/src/types.ts` with members `publicJwk` of type `PublicJwk` and `sign` of type `(data: string) => Promise<string>`.
2. THE Seal SHALL declare the `Signer` type in no file of `packages/seal` other than `packages/seal/src/types.ts`.
3. THE Seal SHALL export the `Signer` type from `packages/seal/src/index.ts`.
4. THE Seal SHALL declare a `SigningKey` type in `packages/seal/src/types.ts` equal to `PrivateJwk | Signer`, and export it from `packages/seal/src/index.ts`.
5. THE Seal SHALL document the Signer contract in `packages/seal/README.md`, covering the Signing_Input, the Signer_Signature format, and each failure reason defined in Requirement 4.
6. THE Seal SHALL export from `packages/seal/src/index.ts`, with the same name, kind (type or value) and meaning, every name that `index.ts` exported before this feature.
7. WHEN `pnpm --filter @trick-or-trust/seal typecheck` and `pnpm --filter @trick-or-trust/seal test` are run after this feature is implemented, THE Seal SHALL complete both commands with exit code 0 and with every pre-existing test passing unmodified.

### Requirement 2: Signing functions accept a Signer

**User Story:** As a Wallet developer, I want to pass a Signer to every Seal function that signs, so that the Owner key never has to leave the Wallet's non-extractable key store.

#### Acceptance Criteria

1. WHEN `issueBinding` receives a Signer as `ownerKey` and all other validations pass, THE Seal SHALL return a Binding_Credential whose issuer (`iss`) is the `did:jwk` of `ownerKey.publicJwk` and whose issuer signature is the Signer_Signature.
2. WHEN `issueMandate` receives a Signer as `ownerKey` and all other validations pass, THE Seal SHALL return a Mandate_Credential whose issuer (`iss`) is the `did:jwk` of `ownerKey.publicJwk` and whose issuer signature is the Signer_Signature.
3. WHEN `issuePersonCredential` receives a Signer as `registryKey` and all other validations pass, THE Seal SHALL return a Person_Credential whose issuer signature is the Signer_Signature, and whose `iss` is `registryIssuer` when given and otherwise the `did:jwk` of `registryKey.publicJwk`.
4. WHEN `signChallenge` receives a Signer as `ownerKey` and all other validations pass, THE Seal SHALL return a Challenge_Response whose JWS signature is the Signer_Signature.
5. WHEN `createPresentation` receives a Signer as `holderKey` and all other validations pass, THE Seal SHALL return a presentation whose KB-JWT signature is the Signer_Signature.
6. WHEN a Signing_Function receives a Signer and all other validations pass, THE Seal SHALL call `sign` exactly once, because each Signing_Function produces exactly one signature (the issuer signature, the challenge JWS signature or the KB-JWT signature).
7. WHEN a Signing_Function calls `sign`, THE Seal SHALL pass the Signing_Input as the only argument.
8. IF a Signing_Function receives an argument that has both a string member `d` and a function member `sign`, THEN THE Seal SHALL treat the argument as invalid, return the failure reason that function returns today for an unusable `PrivateJwk`, and call `sign` zero times.
9. IF the `publicJwk` of a Signer is not a valid public JWK, THEN THE Seal SHALL return the failure reason that the function returns today for an unusable `PrivateJwk` and call `sign` zero times.
10. IF any validation of a Signing_Function other than the signature itself fails (expiry, limits, DID, input shape), THEN THE Seal SHALL return the same failure reason that the function returns today for the same failing validation with a `PrivateJwk`, and call `sign` zero times.

### Requirement 3: Equivalence with PrivateJwk signing

**User Story:** As a verifier, I want credentials signed through a Signer to be indistinguishable from PrivateJwk-signed ones, so that Gatekeeper and Registry need no changes.

#### Acceptance Criteria

1. WHEN a Binding_Credential, Mandate_Credential, Person_Credential, Challenge_Response or presentation is produced through a Signer whose `publicJwk` equals the public part of a PrivateJwk and whose `sign` signs with that same private key, THE Seal SHALL produce output with the same set of protected header members and values, the same claim names and values, and the same disclosure names and count as when the PrivateJwk is used with the same other arguments and the same Clock. The only permitted differences are the value of the random `jti`, the disclosure salts, and the signature bytes.
2. FOR ALL valid inputs, THE Seal SHALL accept a Binding_Credential, Mandate_Credential, Person_Credential, Challenge_Response or presentation signed through a Signer, using `verifyBinding`, `verifyMandate`, `verifyPersonPresentation`, `verifyChallengeResponse` or `verifyPresentation` respectively, if and only if the same inputs signed with the matching PrivateJwk are accepted (equivalence property).
3. FOR ALL invalid inputs, THE Seal SHALL reject a credential, Challenge_Response or presentation signed through a Signer, using the verify function for that type, if and only if the same inputs signed with the matching PrivateJwk are rejected, and the rejection SHALL carry the same `reason` in both cases (equivalence property).
4. FOR ALL valid inputs, a Signing_Function called with a Signer and the same Signing_Function called with the matching PrivateJwk SHALL return the same `ok` value and, when `ok` is `false`, the same `reason`.
5. WHEN a credential issued through a Signer is verified by `verifyChain`, THE Seal SHALL return the same `ok` value and, when `ok` is `false`, the same `reason` as for the equivalent credential issued with a PrivateJwk.
6. THE Seal SHALL set the protected header `alg` to `ES256` for every output signed through a Signer.

### Requirement 4: Fail closed on a faulty Signer

**User Story:** As the owner of an agent, I want the Seal to refuse to produce any credential when the Signer misbehaves, so that a broken or malicious Signer can never yield a credential that looks valid.

#### Acceptance Criteria

1. IF `sign` throws synchronously, THEN THE Seal SHALL return a failure value with `ok` equal to `false` and `reason` equal to `invalid_signature`, and SHALL NOT return a credential, response or presentation.
2. IF the promise returned by `sign` rejects, THEN THE Seal SHALL return a failure value with `ok` equal to `false` and `reason` equal to `invalid_signature`, and SHALL NOT return a credential, response or presentation.
3. IF `sign` resolves to a value that is not a string (including `undefined`, `null`, a number, an object or a byte array), THEN THE Seal SHALL return a failure value with `reason` equal to `invalid_signature` and SHALL NOT return a credential, response or presentation.
4. IF `sign` resolves to a string that is empty, contains any character outside the base64url alphabet (`A-Z`, `a-z`, `0-9`, `-`, `_`), or ends with `=` padding, THEN THE Seal SHALL return a failure value with `reason` equal to `invalid_signature` and SHALL NOT return a credential, response or presentation.
5. IF `sign` resolves to a well-formed unpadded base64url string that decodes to a length other than 64 bytes (including a DER-encoded ES256 signature), THEN THE Seal SHALL return a failure value with `reason` equal to `invalid_signature` and SHALL NOT return a credential, response or presentation.
6. IF `sign` resolves to a 64-byte signature that does not verify as ES256 over the Signing_Input against `publicJwk`, THEN THE Seal SHALL return a failure value with `reason` equal to `invalid_signature` and SHALL NOT return a credential, response or presentation.
7. IF the Signer signs with a key that differs from `publicJwk`, THEN THE Seal SHALL return a failure value with `reason` equal to `invalid_signature` and SHALL NOT return a credential, response or presentation.
8. WHEN `sign` resolves to a signature, THE Seal SHALL verify the Signer_Signature against `publicJwk` before including it in any returned value, and SHALL include it only if verification succeeds.
9. IF a Signing_Function returns a failure caused by a faulty Signer, THEN THE Seal SHALL return a value whose own enumerable members are exactly `ok` and `reason`, and the value SHALL NOT contain the thrown error, the error message, or any part of the Signer_Signature.
10. IF the Signer returns a promise that never settles, THEN THE Seal SHALL keep the Signing_Function's promise pending and SHALL NOT return a credential, response, presentation or failure value, because the Seal does not impose a time limit on `sign` (ODQ-3).
11. IF `sign` rejects, throws, or returns an invalid Signer_Signature, THEN THE Seal SHALL call `sign` no more than once for that Signing_Function call.

### Requirement 5: PrivateJwk support unchanged

**User Story:** As an existing caller (Registry, tests, Agent), I want the PrivateJwk path to behave exactly as before, so that nothing that works today breaks.

#### Acceptance Criteria

1. WHEN a Signing_Function receives a valid PrivateJwk, THE Seal SHALL return output with the same compact serialization format, the same header and payload members and the same member order as before this feature for the same inputs, apart from members that depend on the current time or on random values (such as `iat` and `jti`).
2. IF a Signing_Function receives a PrivateJwk that it rejected before this feature, THEN THE Seal SHALL reject it with the same member of `FAILURE_REASONS` as before this feature and SHALL NOT throw an exception that was not thrown before.
3. THE Seal SHALL keep the signature of every exported function accepting a PrivateJwk source-compatible: every call site in `packages/seal`, `apps/registry` and their tests that compiled under TypeScript strict mode before this feature SHALL compile unchanged, with zero new type errors reported by `pnpm --filter <pkg> typecheck`.
4. THE Seal SHALL keep the closed set `FAILURE_REASONS` unchanged, with the same 26 members in the same order.
5. THE Seal SHALL keep the failure precedence of every function unchanged: for any input that yields more than one applicable failure, the same single member of `FAILURE_REASONS` is returned as before this feature.
6. IF an unexpected error is thrown during a verification, THEN THE Seal SHALL return `verification_error` as before this feature and SHALL NOT propagate the exception to the caller.
7. WHEN the test suites of `packages/seal` and `apps/registry` run after this feature, all 244 tests that existed before this feature SHALL pass, and no test file or test case among them SHALL have been modified, renamed or deleted.
8. WHERE a Signing_Function receives a PrivateJwk, THE Seal SHALL sign with WebCrypto through `platform.ts` as before and SHALL NOT call any Signer code path, as verified by a test in which a Signer that fails the test when invoked is available and is never called.

### Requirement 6: OID4VCI proof JWT helper

**User Story:** As a Wallet developer, I want the Seal to build the OID4VCI `openid4vci-proof+jwt` with the same Signer, so that the Wallet does not assemble JWS bytes by hand and the Registry gets proofs in exactly the shape it verifies.

#### Acceptance Criteria

1. THE Seal SHALL export an async function `signProofJwt(args: { signer: SigningKey; audience: string; nonce: string }, ctx: { clock: Clock }): Promise<Result<{ jwt: string }>>` from `index.ts`, wrapped by the same error boundary (`guard`) as the Signing_Functions.
2. WHEN `signProofJwt` receives a valid Signing_Key, an `audience` of 1 to 256 characters and a `nonce` of 1 to 256 characters, THE Seal SHALL return a compact JWS with protected header members exactly `typ` equal to `openid4vci-proof+jwt`, `alg` equal to `ES256` and `kid` equal to the `did:jwk` of the signing key's public key, and no other protected header members.
3. WHEN `signProofJwt` builds the payload, THE Seal SHALL set `aud` to `audience`, `nonce` to `nonce` and `iat` to the Clock time in epoch seconds rounded down, and SHALL NOT include any other payload claims.
4. THE Seal SHALL omit the headers `jwk`, `x5c`, `jku` and `d` from the Proof_JWT.
5. FOR ALL valid arguments, a Proof_JWT produced through a Signer SHALL be accepted by the Registry's `verifyProofJwt` with `issuer` equal to `audience` and `now` equal to the Clock time (compatibility property).
6. IF `audience` or `nonce` is missing, not a string, empty or longer than 256 characters, THEN THE Seal SHALL return the failure reason `invalid_input`, SHALL NOT call `sign`, and SHALL return no JWT.
7. IF the Clock returns a value that is not a non-negative safe integer, THEN THE Seal SHALL return the failure reason `invalid_input`, SHALL NOT call `sign`, and SHALL return no JWT.
8. IF the signing key is a faulty Signer as described in Requirement 4, THEN THE Seal SHALL return the failure reason `invalid_signature` and no JWT.
9. WHERE the signing key is a PrivateJwk, THE Seal SHALL produce a Proof_JWT with the same header members and claims as for a Signer.
10. THE Seal SHALL contain no network code in the Proof_Helper and SHALL NOT import `apps/registry`.
11. IF `signProofJwt` throws or rejects internally for any reason not covered by criteria 6 to 8, THEN THE Seal SHALL return a failure Result instead of throwing, and SHALL return no JWT.

### Requirement 7: Backward compatibility of call style

**User Story:** As a developer with existing code, I want the call style of the Seal's signing functions to stay the same, so that I do not rewrite call sites.

#### Acceptance Criteria

1. THE Seal SHALL keep every Signing_Function returning `Promise<Result<T>>`, with the same `T` as before this feature, so that every call site that compiles before this feature compiles without source changes after it.
2. THE Seal SHALL add no new exported function for Signer variants of the five Signing_Functions: the same exported function SHALL accept both a PrivateJwk and a Signer.
3. THE Seal SHALL keep `createChallenge` synchronous, with an unchanged parameter list and an unchanged return type.
4. THE Seal SHALL keep `newCredentialId` synchronous, with an unchanged parameter list and an unchanged return type.
5. THE Seal SHALL keep the args objects of the Signing_Functions otherwise unchanged: the member names `ownerKey`, `registryKey` and `holderKey` SHALL stay, and only their accepted type SHALL widen to `SigningKey`.
6. IF a Signing_Function receives an argument that is neither a valid PrivateJwk nor a Signer, THEN THE Seal SHALL return a failure Result with the same failure reason as before this feature, SHALL NOT throw, and SHALL NOT produce a credential.
7. WHEN a Signing_Function receives a valid PrivateJwk, THE Seal SHALL return a Result whose success value is identical in shape to the value returned before this feature, and the credential SHALL verify successfully with the Seal's existing verification functions without any change to them.

### Requirement 8: Purity and browser compatibility

**User Story:** As a Wallet developer, I want the Seal to stay pure and browser-ready, so that the PWA bundles it without Node shims.

#### Acceptance Criteria

1. THE Seal SHALL contain zero `node:*` imports, zero `Buffer` references and zero network or UI code in every non-test file under `packages/seal/src`, as enforced by the existing `architecture.test.ts`.
2. THE Seal SHALL confine every use of `globalThis.crypto.subtle` to `platform.ts`.
3. WHEN the Seal verifies a Signer_Signature, THE Seal SHALL perform the verification by calling the existing `verifyEs256` from `platform.ts`.
4. THE Seal SHALL perform no custom cryptography: signing SHALL be done only by the Signer or by WebCrypto through `platform.ts`, and verification SHALL be done only by WebCrypto through `platform.ts` or by `jose`.
5. WHEN `packages/seal/src/index.ts` is bundled for the browser platform, THE Seal SHALL complete the bundle with zero errors and zero `node:*` imports in the output, as checked by the existing `browser-bundle.test.ts`.
6. WHEN a Signing_Function returns or throws, THE Seal SHALL retain no reference to the Signer, its `publicJwk` or any Signer_Signature, so that a second call with a different Signer uses only the second Signer's key and signature.
7. WHEN the Seal calls `sign`, THE Seal SHALL pass exactly one argument, the Signing_Input, and SHALL NOT pass the Clock, the NonceStore, the revocation list or any other value.
8. THE Seal SHALL keep the existing size limit of 64 KiB per input applied to the arguments of the Signing_Functions with the same failure reason as before this feature, and SHALL ignore the `sign` function member when measuring size.

### Requirement 9: Property-based tests for Signer security rules

**User Story:** As a security reviewer, I want the Signer rules expressed as fast-check properties, so that wrong keys and malformed outputs are rejected for every input, not for examples.

#### Acceptance Criteria

1. THE Seal SHALL include fast-check properties in `*.property.test.ts` files next to the code, each configured to run at least 100 iterations and tagged with the feature name `seal-signer-callback`, the property number and the requirement numbers it covers.
2. THE Seal SHALL include a property: FOR ALL valid inputs and all five Signing_Functions, the output signed through a Signer is accepted by the matching verifier exactly when the output signed with the matching PrivateJwk is accepted (Requirement 3.2).
3. THE Seal SHALL include a property: FOR ALL Signers whose signing key differs from `publicJwk`, every Signing_Function and `signProofJwt` returns `{ ok: false, reason: 'invalid_signature' }` and no credential (Requirement 4.7).
4. THE Seal SHALL include a property: FOR ALL malformed Signer outputs, every Signing_Function and `signProofJwt` returns `{ ok: false, reason: 'invalid_signature' }` and no credential (Requirements 4.3 to 4.6). The generated malformed outputs SHALL cover each of these classes: non-string values, strings that are not base64url, base64url strings with padding, byte strings whose length is any value other than 64 bytes (including 0 bytes), a random byte string of exactly 64 bytes, a valid signature over data different from the Signing_Input, and a valid signature with exactly one bit flipped.
5. THE Seal SHALL include a property: FOR ALL Signers that throw synchronously or return a rejected promise with any value (including `undefined`, `null`, primitives, `Error` instances and objects), every Signing_Function and `signProofJwt` returns exactly `{ ok: false, reason: 'invalid_signature' }` and does not propagate the thrown value (Requirements 4.1, 4.2, 4.9).
6. THE Seal SHALL include a property: FOR ALL Signing_Functions called with a Signer, `sign` is called exactly once with exactly one argument equal to the Signing_Input (Requirements 2.6, 2.7).
7. THE Seal SHALL include a property: IF another validation fails before signing, THEN FOR ALL Signing_Functions and `signProofJwt` THE Seal SHALL NOT call `sign` (Requirement 2.10).
8. THE Seal SHALL include a property: FOR ALL valid arguments of `signProofJwt`, the produced Proof_JWT has the header and payload defined in Requirement 6 and is accepted by the Registry's `verifyProofJwt` (Requirement 6.5). Because the Seal SHALL NOT depend on `apps/registry`, THE `apps/registry` test suite SHALL contain this compatibility property.
9. THE Seal SHALL include a round-trip property: FOR ALL valid `PublicJwk` values, the `didToJwk` result of the `kid` of a Proof_JWT produced by `signProofJwt` equals the signer's `publicJwk` (Requirement 6.2).
10. THE Seal SHALL provide a test helper under `packages/seal/src/testing` that builds a Signer from a PrivateJwk, from a non-extractable WebCrypto `CryptoKey`, and with injectable faults covering each malformed-output class in criterion 4 and each throw or rejection case in criterion 5.
11. WHEN the existing Seal tests run with the test helper present, THE Seal SHALL pass them without any modification to those test files.

### Requirement 10: Documentation and dependency tracking

**User Story:** As a contributor and as a judge reading the project, I want the Wallet's dependency on this change and the Kiro usage recorded, so that the build order and the spec-driven process are visible.

#### Acceptance Criteria

1. THE project SHALL contain, in `docs/kiro-usage.md`, one section titled with the spec name `seal-signer-callback` that includes all of the following: the spec listed as a Kiro feature, a purpose statement of 1 to 3 sentences, and a note stating that the Wallet spec (`.kiro/specs/wallet`, Requirement 4) depends on it.
2. WHEN the Wallet spec (`.kiro/specs/wallet/requirements.md`) is created, THE Wallet requirements SHALL contain at least one acceptance criterion that names `seal-signer-callback` as the mechanism for signing with non-extractable keys.
3. THE project SHALL contain, in `docs/kiro-usage.md`, a statement that property-based testing (fast-check) is used for the Signer rules listed in Requirement 9, and the statement SHALL appear within the `seal-signer-callback` section.
4. THE Seal SHALL list `Signer`, `SigningKey` and `signProofJwt` by exact name in the public API section of `packages/seal/README.md`, each with a one-line description.