# Implementation Plan: seal-signer-callback

## Overview

The Seal's signing functions accept a `Signer` (`{ publicJwk, sign(data) }`) in place of a `PrivateJwk`. Implementation order: public types, an internal `signer.ts` module and test helper, then wiring into `jws.ts`, `sdjwt.ts` and the five signing functions, then the new `signProofJwt`. Property-based, unit and Registry compatibility tests, documentation and a final full-suite checkpoint follow.

Language: TypeScript (strict), Vitest, fast-check. Run tools with `pnpm --filter <pkg> test|typecheck`, never `npx`. No existing test file may be modified, renamed or deleted.

## Tasks

- [ ] 1. Declare and export the public types
  - [ ] 1.1 Add `Signer` and `SigningKey` to `packages/seal/src/types.ts`
    - `Signer` is `{ readonly publicJwk: PublicJwk; readonly sign: (data: string) => Promise<string> }` with a doc comment on the signing input and signature format
    - `SigningKey` is `PrivateJwk | Signer`
    - `Signer` must be declared in no other file
    - _Requirements: 1.1, 1.2, 1.4_

  - [ ] 1.2 Export `Signer` and `SigningKey` from `packages/seal/src/index.ts`
    - Add both to the existing type export list; remove or rename nothing
    - _Requirements: 1.3, 1.6_

- [ ] 2. Build the internal Signer module and test helper
  - [ ] 2.1 Create `packages/seal/src/signer.ts`
    - `SignerFault` class, `ResolvedKey` union, `resolveSigningKey`, `publicPartOf`, `signWith`, `wasFaulted`, `signingFailure`, `isCanonicalEs256Signature`
    - `resolveSigningKey` rules: non-object gives `undefined`; function `sign` plus string `d` gives `undefined`; invalid `publicJwk` gives `undefined`; otherwise a canonical `{kty, crv, x, y}` copy and a per-call `state`; non-Signer values follow today's `isPrivateJwk` rule
    - `signWith` for a Signer: call `sign(data)` once with one argument inside try/catch, check canonical 64-byte base64url, verify with `verifyEs256` from `platform.ts`, and on any fault set `state.faulted` and throw `SignerFault`
    - `signWith` for a PrivateJwk calls `signEs256` only and never runs Signer code
    - `signingFailure` returns `fail('invalid_signature')` for a Signer fault, otherwise `fail(fallback)`; the result carries only `ok` and `reason`
    - Do not export anything from this module through `index.ts`; keep a time limit out of the Seal
    - _Requirements: 2.8, 2.9, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11, 5.8, 8.2, 8.3, 8.4, 8.6, 8.7_

  - [ ] 2.2 Create the test helper `packages/seal/src/testing/signers.ts`
    - `signerFromPrivateJwk`, `signerFromCryptoKey` (non-extractable WebCrypto key, `publicJwk` via `exportKey`), `faultySigner` and the `SignerFaultSpec` union
    - Fault kinds: `throw-sync`, `reject`, `non-string`, `not-base64url`, `padded`, `empty`, `wrong-length` (including 0 bytes and DER), `random-64`, `signed-other-data`, `bit-flip`, `wrong-key`, `never-settles`
    - Every Signer records its `sign` argument lists in `calls`
    - _Requirements: 9.10, 9.11_

  - [ ] 2.3 Write unit tests in `packages/seal/src/signer.test.ts`
    - Examples for `resolveSigningKey` (garbage, `d` plus `sign`, invalid `publicJwk`, valid Signer, valid PrivateJwk)
    - Examples for `isCanonicalEs256Signature` (padded, DER 70 to 72 bytes, non-canonical trailing bits, empty, 64-byte canonical)
    - Examples for `signWith` (sync throw, rejection, wrong key, `calls` has exactly one single-argument entry)
    - _Requirements: 2.8, 2.9, 4.1, 4.2, 4.4, 4.5, 4.6, 4.7_

- [ ] 3. Wire the Signer into the signing functions
  - [ ] 3.1 Update `signJws` in `packages/seal/src/jws.ts`
    - Accept `SigningKey`; keep the existing `importJWK` and `CompactSign` path for PrivateJwk exactly as is
    - For a Signer, build `base64url(JSON.stringify({ ...header, alg: 'ES256' })) + '.' + base64url(payload)`, call `signWith`, and map faults with `signingFailure(e, 'invalid_input', key)`
    - Unusable key still returns `invalid_jwk`; widen the `ownerKey` type of `signChallenge` to `SigningKey`
    - _Requirements: 2.4, 2.6, 2.7, 2.8, 2.9, 2.10, 3.1, 3.6, 5.1, 5.2, 7.1, 7.5, 7.6_

  - [ ] 3.2 Update `packages/seal/src/sdjwt.ts`
    - `makeSigner` returns `signWith(key)`; `buildInstance`, `IssueArgs.issuerKey` and `PresentArgs.keyBinding.key` use `ResolvedKey`
    - `issueCredential` still accepts a PrivateJwk (resolve internally) and rethrows `SignerFault` when `wasFaulted(key)` is set, even if the library wrapped the error
    - `presentCredential` returns `invalid_signature` instead of `invalid_input` for a Signer fault
    - `IssuedCredential` return type unchanged
    - _Requirements: 2.1, 2.2, 2.3, 2.5, 2.6, 2.7, 4.1, 4.2, 4.9, 5.1, 7.1, 7.7_

  - [ ] 3.3 Update `issueBinding` in `packages/seal/src/binding.ts`
    - Widen `ownerKey` to `SigningKey`; replace the local `isPrivateJwk` with `resolveSigningKey`; unusable key keeps `invalid_did`
    - Derive `iss` from `publicPartOf(key)`; map errors with `signingFailure(e, 'invalid_did', key)`; keep check order
    - _Requirements: 2.1, 2.8, 2.9, 2.10, 5.2, 5.5, 7.5, 7.6_

  - [ ] 3.4 Update `issueMandate` and `issuePersonCredential` in `packages/seal/src/mandate.ts` and `packages/seal/src/person.ts`
    - Widen `ownerKey` and `registryKey` to `SigningKey`; replace local `isPrivateJwk` with `resolveSigningKey`; unusable key keeps `invalid_input`
    - Mandate `iss` from `publicPartOf(key)`; Person `iss` is `registryIssuer` when given, else the DID of `publicPartOf(key)`
    - Map errors with `signingFailure(e, 'invalid_input', key)`; keep check order
    - _Requirements: 2.2, 2.3, 2.8, 2.9, 2.10, 5.2, 5.5, 7.5, 7.6_

  - [ ] 3.5 Update `createPresentation` in `packages/seal/src/presentation.ts`
    - Widen `holderKey` to `SigningKey`; replace local `isPrivateJwk` with `resolveSigningKey`; unusable key keeps `invalid_input`; keep check order
    - _Requirements: 2.5, 2.8, 2.9, 2.10, 5.2, 5.5, 7.5, 7.6_

- [ ] 4. Add the OID4VCI proof helper
  - [ ] 4.1 Create `packages/seal/src/proof.ts` with `signProofJwt`
    - Signature `(args: { signer: SigningKey; audience: string; nonce: string }, ctx: { clock: Clock }) => Promise<Result<{ jwt: string }>>`, wrapped in `guard`
    - Check order: args and ctx shape, `audience` and `nonce` 1 to 256 characters, Clock value is a non-negative safe integer (all `invalid_input`), then `resolveSigningKey` (`invalid_jwk`), then `kid = jwkToDid(publicPartOf(key))`
    - Sign through `signJws` with header `{ typ: 'openid4vci-proof+jwt', kid }` and payload exactly `{ aud, nonce, iat: floor(now / 1000) }`; no `jwk`, `x5c`, `jku` or `d` headers
    - No network code and no import of `apps/registry`
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.6, 6.7, 6.8, 6.9, 6.10, 6.11_

  - [ ] 4.2 Export `signProofJwt` and its args type from `packages/seal/src/index.ts`
    - Do not export internals from `signer.ts`
    - _Requirements: 1.6, 6.1, 7.2_

- [ ] 5. Checkpoint - Ensure all tests pass
  - Run `pnpm --filter @trick-or-trust/seal typecheck` and `pnpm --filter @trick-or-trust/seal test`. Ensure all tests pass, ask the user if questions arise.

- [ ] 6. Seal tests for the Signer rules
  - [ ] 6.1 Write property test for Signer and PrivateJwk output equivalence
    - File `packages/seal/src/signer.equivalence.property.test.ts`
    - **Property 1: Signer output equals PrivateJwk output in structure and verifies the same**
    - Covers all five signing functions and their matching verifiers; checks `iss`, header, claim names, disclosure names and count, `alg` `ES256`, and that the signature segment equals the Signer's string
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 3.1, 3.2, 3.6**

  - [ ] 6.2 Write property test for same result as PrivateJwk and no `sign` call on other failures
    - File `packages/seal/src/signer.same-result.property.test.ts`
    - **Property 2: Same result as PrivateJwk for any inputs, and no `sign` call on other failures**
    - **Validates: Requirements 2.10, 3.3, 3.4, 8.8**

  - [ ] 6.3 Write property test for unusable Signers
    - File `packages/seal/src/signer.unusable.property.test.ts`
    - **Property 3: Unusable Signers fail with the PrivateJwk reason and never sign**
    - **Validates: Requirements 2.8, 2.9, 7.6**

  - [ ] 6.4 Write property test for the signing input
    - File `packages/seal/src/signer.input.property.test.ts`
    - **Property 4: `sign` is called once with exactly the signing input**
    - Checks the sd-jwt-js signer call count (issuer once, KB once), argument count one, and argument equals the first two segments of the produced JWS
    - **Validates: Requirements 2.6, 2.7, 8.7**

  - [ ] 6.5 Write property test for a wrong-key Signer
    - File `packages/seal/src/signer.wrong-key.property.test.ts`
    - **Property 5: A Signer that signs with the wrong key is rejected**
    - Covers the five signing functions and `signProofJwt`; result is exactly `{ ok: false, reason: 'invalid_signature' }`
    - **Validates: Requirements 4.7, 4.8, 4.9, 4.11, 6.8**

  - [ ] 6.6 Write property test for malformed Signer output
    - File `packages/seal/src/signer.malformed.property.test.ts`
    - **Property 6: Malformed Signer output is rejected**
    - Generators cover every class in Requirement 9.4, including 0 bytes, DER, random 64 bytes, valid signature over other data and a single flipped bit
    - **Validates: Requirements 4.3, 4.4, 4.5, 4.6, 4.8, 4.9, 4.11, 6.8, 9.4**

  - [ ] 6.7 Write property test for throwing and rejecting Signers
    - File `packages/seal/src/signer.throwing.property.test.ts`
    - **Property 7: A throwing or rejecting Signer fails closed**
    - Thrown or rejected values include `undefined`, `null`, primitives, `Error` instances and objects; result has no extra members and `sign` is called exactly once
    - **Validates: Requirements 4.1, 4.2, 4.9, 4.11, 6.8, 9.5**

  - [ ] 6.8 Write property test for chain verification
    - File `packages/seal/src/signer.chain.property.test.ts`
    - **Property 8: Chain verification is unaffected by how credentials were signed**
    - **Validates: Requirements 3.5**

  - [ ] 6.9 Write property test for proof JWT shape
    - File `packages/seal/src/proof.shape.property.test.ts`
    - **Property 9: Proof JWT has exactly the OID4VCI shape**
    - Includes the `didToJwk(kid)` round trip and identical header and payload for Signer and PrivateJwk
    - **Validates: Requirements 6.2, 6.3, 6.4, 6.9, 9.9**

  - [ ] 6.10 Write property test for invalid proof arguments
    - File `packages/seal/src/proof.invalid-args.property.test.ts`
    - **Property 11: Invalid proof arguments are rejected before signing**
    - **Validates: Requirements 6.6, 6.7**

  - [ ] 6.11 Write property test for isolation between calls
    - File `packages/seal/src/signer.isolation.property.test.ts`
    - **Property 12: No state is shared between calls**
    - **Validates: Requirements 8.6**

  - [ ] 6.12 Write unit tests for API surface and architecture rules
    - File `packages/seal/src/signer.api.test.ts` (new; do not edit `architecture.test.ts`)
    - `Signer` declared only in `types.ts`; `index.ts` exports every previous name plus `Signer`, `SigningKey`, `signProofJwt`; `signer` module not exported from `index.ts`; `FAILURE_REASONS` still 26 members in order; `createChallenge` and `newCredentialId` stay synchronous
    - With a PrivateJwk, a Signer that fails the test when called is never called
    - Never-settling Signer leaves the Seal promise pending after a short real-timer race
    - Oversized `claims` with a Signer gives the same `invalid_input` as with a PrivateJwk
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.6, 4.10, 5.4, 5.8, 7.2, 7.3, 7.4, 8.8_

  - [ ] 6.13 Write unit tests for `signProofJwt` in `packages/seal/src/proof.test.ts`
    - `signProofJwt(null, ctx)` returns `invalid_input` without throwing; unusable key gives `invalid_jwk`; no `node:*` or network imports in `proof.ts`
    - _Requirements: 6.1, 6.6, 6.10, 6.11_

- [ ] 7. Registry compatibility property
  - [ ] 7.1 Write property test in `apps/registry/src/proof.signer.property.test.ts`
    - **Property 10: Registry accepts every Proof JWT the Seal produces**
    - Use an inline Signer over a non-extractable WebCrypto key (the Seal test helper is not part of the package API); call `verifyProofJwt` with `issuer` equal to `audience` and `now` equal to the Clock time; check `subject` equals `kid` and `nonce` matches
    - **Validates: Requirements 6.5, 9.8**

- [ ] 8. Documentation
  - [ ] 8.1 Update `packages/seal/README.md`
    - Public API section lists `Signer`, `SigningKey` and `signProofJwt` by exact name with a one-line description each
    - Add a "Signer contract" section: signing input, signature format (unpadded canonical base64url, 64 bytes P1363), each failure reason, no timeout in the Seal
    - _Requirements: 1.5, 10.4_

  - [ ] 8.2 Update `docs/kiro-usage.md`
    - Add a `seal-signer-callback` section: listed as a Kiro spec feature, a 1 to 3 sentence purpose, a note that the Wallet spec (`.kiro/specs/wallet`, Requirement 4) depends on it, and a statement that fast-check property tests cover the Signer rules
    - _Requirements: 10.1, 10.3_

- [ ] 9. Final checkpoint - Full seal and registry suites
  - Run `pnpm --filter @trick-or-trust/seal typecheck`, `pnpm --filter @trick-or-trust/seal test`, `pnpm --filter @trick-or-trust/registry typecheck` and `pnpm --filter @trick-or-trust/registry test`
  - Confirm all 244 pre-existing tests in both packages still pass unmodified (no existing test file modified, renamed or deleted, checked with `git status`), alongside the new tests
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 1.7, 5.3, 5.7, 8.1, 8.5, 9.11_

## Notes

- Every task is required; none is optional.
- The design table lists `signer.property.test.ts`; this plan uses one file per property (the Registry package uses the same style) so tasks can run in parallel without file conflicts.
- Requirement 10.2 (the Wallet requirements naming `seal-signer-callback`) is deferred to the wallet spec and is not a task here.
- Each task references granular requirements; properties reference their design property number.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "2.1"] },
    { "id": 2, "tasks": ["2.2", "2.3", "3.1", "3.2"] },
    { "id": 3, "tasks": ["3.3", "3.4", "3.5", "4.1"] },
    { "id": 4, "tasks": ["4.2"] },
    { "id": 5, "tasks": ["5"] },
    { "id": 6, "tasks": ["6.1", "6.2", "6.3", "6.4", "6.5", "6.6", "6.7", "6.8", "6.9", "6.10", "6.11", "6.12", "6.13", "7.1", "8.1", "8.2"] },
    { "id": 7, "tasks": ["9"] }
  ]
}
```
