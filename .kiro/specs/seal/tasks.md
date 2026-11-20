# Implementation Plan: Seal

## Overview

Implement `packages/seal` in TypeScript (strict, Node.js 22, pnpm workspace) bottom-up. Pure modules come first (types, validation, DID, revocation, limits, nonce store). Then come the crypto adapters over `jose` and `@sd-jwt/*`, the credential modules (person, binding, mandate), challenges, presentations, and chain verification. The last tasks wire the public entry point, the README and `docs/kiro-usage.md`. Property tests sit next to the code as `*.property.test.ts`, unit tests as `*.test.ts`. All shared types live in `packages/seal/src/types.ts`.

## Tasks

- [x] 1. Scaffold the pnpm workspace and the seal package
  - Create root `pnpm-workspace.yaml` (`packages/*`, `apps/*`), root `package.json` and a base `tsconfig.base.json` (strict, `noUncheckedIndexedAccess`)
  - Create `packages/seal/package.json` (`@trick-or-trust/seal`, `"type": "module"`, Node >=22, exact versions of `@sd-jwt/sd-jwt-vc`, `@sd-jwt/types`, `jose`; dev deps `vitest`, `fast-check`, `typescript`; no network, UI or LLM dependencies), `tsconfig.json` (`noEmitOnError`) and `vitest.config.ts`
  - Add scripts: `build` (`tsc --noEmitOnError`), `typecheck`, `test` (`vitest --run`)
  - Create `packages/seal/src/testing/config.ts` exporting `RUNS = 100` for property tests
  - Create `docs/kiro-usage.md` with the first entries (Kiro spec `.kiro/specs/seal`, steering rules in `.kiro/`), each with feature name, artifact, 1 to 3 sentence description and link
  - _Requirements: 1.1, 1.2, 1.4, 1.8, 1.9, 12.10, 13.1, 13.2_

- [x] 2. Implement shared types, failure model and pure helpers
  - [x] 2.1 Create `src/types.ts` and `src/reasons.ts`
    - Define all shared types in `types.ts`: `Instant`, `Did`, `PublicJwk`, `PrivateJwk`, `Clock`, `NonceStore`, `RevocationList`, `SealContext`, `FAILURE_REASONS` (the 26 values) and `FailureReason`, `Result`, `Failure`, `Success`, `VerificationResult`, `MandateLimits`, `ActionRequest`, `Challenge`, `ChallengeResponse`, credential claim types, `ChainSuccess`, `ChainResult`
    - `reasons.ts`: `isFailureReason` and a `fail(reason)` helper returning `{ ok: false, reason }` with no detail field
    - _Requirements: 1.5, 11.1, 11.2, 11.3, 11.7_

  - [x] 2.2 Implement `validate.ts`, `precedence.ts` and `guard.ts`
    - `validate.ts`: pure checks for bounded strings (1 to 256), integers, instants, 64 KiB size limit
    - `precedence.ts`: `firstFailure(checks, order)` returning exactly one reason
    - `guard.ts`: `guard(fn)` rejects null, undefined and over-64 KiB input with `invalid_input`, and converts any thrown error or rejection into `verification_error`
    - Add unit tests for oversized, null and throwing inputs (`validate.test.ts`, `guard.test.ts`)
    - _Requirements: 11.1, 11.3, 11.4, 11.5, 11.6, 3.15, 4.12, 6.7_

  - [x] 2.3 Write property test for failure precedence
    - **Property 5: Failure reason follows the fixed precedence**
    - Model-based test in `precedence.property.test.ts` using generated fault subsets for the person order and the binding/mandate order
    - **Validates: Requirements 3.15, 4.12**

- [x] 3. Implement Did_Jwk handling
  - [x] 3.1 Implement `src/did.ts`
    - `isPublicJwk` (P-256 EC, public members only), `jwkToDid` (canonical `crv, kty, x, y` member set, base64url) and `didToJwk` (prefix, 4096 length cap, JSON object, no private members)
    - Return `invalid_jwk` and `invalid_did` as specified; no network access
    - Add example-based unit tests in `did.test.ts`
    - _Requirements: 2.1, 2.2, 2.4, 2.5, 2.6_

  - [x] 3.2 Write property tests for Did_Jwk
    - **Property 1: Did_Jwk round trip**
    - **Property 2: Malformed keys and identifiers are rejected with the specific reason** (the `didToJwk` and `jwkToDid` parts; issuer parts are covered in tasks 7.4 and 7.6)
    - In `did.property.test.ts`
    - **Validates: Requirements 2.3, 12.6, 2.4, 2.5, 2.6**

- [x] 4. Implement revocation, limit enforcement and nonce store
  - [x] 4.1 Implement `src/revocation.ts`
    - `emptyRevocationList`, `revoke` (immutable, sorted and unique ids, `invalid_identifier` for empty or over-256 ids), `isRevoked`, `serializeRevocationList` (`{"v":1,"ids":[...]}`), `parseRevocationList` (`invalid_revocation_list`)
    - Add unit tests in `revocation.test.ts`
    - _Requirements: 10.1, 10.2, 10.4, 10.5, 10.6, 10.7, 10.8_

  - [x] 4.2 Write property tests for revocation
    - **Property 19: Revocation list operations**
    - **Property 20: Revocation list serialization round trip** (including empty list and up to 1,000 entries)
    - In `revocation.property.test.ts`
    - **Validates: Requirements 10.1, 10.2, 10.4, 10.5, 10.6, 10.7, 12.6**

  - [x] 4.3 Implement `src/limits.ts`
    - Pure `authorize(request, limits)` with exact case-sensitive comparisons, positive integer duration, inclusive date boundaries, `invalid_input` for bad shapes or `notBefore > notAfter`, and the precedence `invalid_input, action_not_allowed, counterparty_not_allowed, duration_exceeded, outside_date_range`
    - No clock or state access
    - Add unit tests in `limits.test.ts`
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8_

  - [x] 4.4 Write property tests for limit enforcement
    - **Property 8: Authorization holds if and only if every limit holds**
    - **Property 5: Failure reason follows the fixed precedence** (limits order part)
    - In `limits.property.test.ts`, with a reference predicate and generators that include values exactly 1 minute or 1 millisecond beyond each limit and exactly on each boundary
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 12.5**

  - [x] 4.5 Implement `src/nonce-store.ts`
    - `InMemoryNonceStore` implementing `NonceStore` with an atomic `consume` returning `consumed` or `already_used`
    - Add unit tests in `nonce-store.test.ts`
    - _Requirements: 7.13_

- [x] 5. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Implement crypto adapters and test support
  - [x] 6.1 Implement `src/jws.ts` (the only module using `jose` signing APIs)
    - Wrap `importJWK`, `CompactSign`, `compactVerify` for ES256, returning plain results and no thrown errors
    - Add unit tests in `jws.test.ts`
    - _Requirements: 1.4, 7.4, 7.5_

  - [x] 6.2 Implement `src/sdjwt.ts` (the only module importing `@sd-jwt/*`)
    - Build `SDJwtVcInstance` from injected key material, with `node:crypto` for the SHA-256 hasher, salts and random ids
    - Expose issue, present and verify helpers returning plain data, with seconds/millisecond conversion confined here
    - Credential ids (`jti`) are 128-bit base64url values with a bounded retry loop for local uniqueness
    - Add unit tests in `sdjwt.test.ts`
    - _Requirements: 1.4, 1.6, 3.5, 8.1_

  - [x] 6.3 Create test support in `src/testing/`
    - `arbitraries.ts`: `arbKeyPair` (pre-generated pool), `arbPublicJwk`, `arbMalformedDid`, `arbClaims`, `arbLimits`, `arbActionRequest`, `arbRevocationList`, `arbChain` with `breakLink(n)`, `arbGarbage`
    - `doubles.ts`: `FakeClock`, `ThrowingNonceStore`, `SpyNonceStore`
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8_

- [x] 7. Implement person, binding and mandate credentials
  - [x] 7.1 Implement `src/person.ts`
    - `issuePersonCredential` (name claim selectively disclosable, `invalid_expiry`, `invalid_input`), `createPersonPresentation` (discloses only `name`, no KB-JWT, no partial output on failure), `verifyPersonPresentation` (trusted Registry key and issuer, no KB-JWT required, precedence `invalid_input, invalid_signature, untrusted_issuer, expired, revocation_unavailable, revoked`)
    - Wrap with `guard`; use only the injected Clock
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 3.14, 3.15_

  - [x] 7.2 Write property tests for person credentials
    - **Property 3: Person credential issuance validates expiry and assigns unique ids**
    - **Property 4: Selective disclosure reveals only what was chosen** (person presentation part)
    - In `person.property.test.ts`
    - **Validates: Requirements 3.2, 3.4, 3.5, 3.6**

  - [x] 7.3 Implement `src/binding.ts`
    - `issueBinding` (issuer is the owner Did_Jwk, subject is the agent Did_Jwk, `cnf.jwk` equals the agent key, expiry within 30 days, `invalid_did` and `invalid_expiry`) and `verifyBinding` (signature against the issuer Did_Jwk, expiry, revocation, precedence per Requirement 4.12)
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 4.12_

  - [x] 7.5 Implement `src/mandate.ts`
    - `issueMandate` (validates limits and expiry, records all limits, `cnf.jwk` and a unique id; `invalid_limits`, `invalid_did`) and `verifyMandate` (signature, expiry using both `exp` and `notAfter`, revocation, `invalid_input` for missing claims)
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10, 5.11_

  - [x] 7.4 Write property tests for binding credentials
    - **Property 6: Binding issuance records the right fields and enforces the 30-day cap**
    - **Property 2: Malformed keys and identifiers are rejected with the specific reason** (binding issuer part)
    - **Property 5: Failure reason follows the fixed precedence** (binding verification part)
    - In `binding.property.test.ts`
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.12**

  - [x] 7.6 Write property tests for mandate credentials
    - **Property 7: Mandate issuance validates limits and records them**
    - **Property 2: Malformed keys and identifiers are rejected with the specific reason** (mandate issuer part)
    - In `mandate.property.test.ts`
    - **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7**

  - [x] 7.7 Write unit tests for credential verification
    - Fixed-key examples for person, binding and mandate verification: missing claims, throwing Clock and throwing revocation source, `revocation_unavailable`, and exact-expiry boundaries
    - In `credentials.test.ts`
    - _Requirements: 3.3, 3.11, 3.14, 4.9, 4.10, 5.10, 5.11, 10.9, 11.4, 11.5_

- [x] 8. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 9. Implement owner challenges
  - [x] 9.1 Implement `src/challenge.ts`
    - `createChallenge` (nonce of at least 16 random bytes from `node:crypto`, expiry = Clock + lifetime, lifetime 1 to 300 whole seconds, audience and purpose 1 to 256 characters)
    - `signChallenge` (JWS with `typ: ttt-challenge+jws`, payload `nonce, aud, purpose`)
    - `verifyChallengeResponse` (order: signature, expiry, nonce, audience and purpose, then `consume`; store unchanged on every failure; `store_unavailable` when the store rejects; the nonce is compared against the challenge held by the verifier)
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10, 7.11, 7.12_

  - [x] 9.2 Write property tests for challenges
    - **Property 9: Challenge creation**
    - **Property 10: Challenge response signing round trip and tamper detection**
    - **Property 11: A nonce is single-use** (challenge response part)
    - In `challenge.property.test.ts`
    - **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10, 7.11, 12.4, 12.7**

- [x] 10. Implement key-bound presentations
  - [x] 10.1 Implement `src/presentation.ts`
    - `createPresentation` (0 to 50 claim names, KB-JWT with nonce, audience, `iat`, `sd_hash`; `claim_not_found` with no partial output)
    - `verifyPresentation` (order: KB-JWT present, KB signature against `cnf.jwk`, audience, nonce, `iat` window of -300 s and +60 s, issuer signature, expiry, revocation, then `consume`; `nonce_reused`, `store_unavailable`)
    - Omitted claims never appear in the result
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9, 8.10, 8.11, 8.12_

  - [x] 10.2 Write property tests for presentations
    - **Property 4: Selective disclosure reveals only what was chosen** (`createPresentation` part)
    - **Property 11: A nonce is single-use** (presentation part)
    - **Property 12: Failed presentation checks never consume the nonce**
    - **Property 13: Key binding rejects any other signer**
    - In `presentation.property.test.ts`, using `SpyNonceStore`
    - **Validates: Requirements 8.1, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9, 8.10, 8.12, 12.1, 12.4**

- [x] 11. Implement chain verification
  - [x] 11.1 Implement `src/chain.ts`
    - `verifyChain` runs stages in order: input shape, person presentation, binding, mandate, link checks (`person.sub == binding.iss`, `binding.sub == mandate.sub`, both `cnf.jwk` equal each other and the key encoded in the subject, `mandate.iss == binding.iss`), agent presentation (KB key equals mandate `cnf.jwk`), `authorize`, and `consume` last
    - A failing stage stops dependent stages; failures carry no claims; exceptions become `verification_error`
    - Success returns only disclosed owner claims and the matched limits
    - Revoking a binding makes the mandate fail with `revoked`
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.9, 9.10, 9.11, 9.12, 9.13, 9.14, 10.3, 4.11, 5.12_

  - [x] 11.2 Write property tests for chain verification
    - **Property 14: Expired credentials are always rejected** (exact expiry instant up to 365 days after)
    - **Property 15: Revoked credentials are always rejected** (including binding revocation cascading to the mandate)
    - **Property 16: Broken links yield chain_broken**
    - **Property 17: Valid chains succeed and expose only disclosed owner claims**
    - **Property 18: A failing credential stops dependent checks**
    - In `chain.property.test.ts`
    - **Validates: Requirements 3.12, 3.13, 4.7, 4.8, 4.11, 5.8, 5.9, 5.12, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.9, 9.10, 9.11, 10.3, 10.8, 12.2, 12.3, 12.8**

- [x] 12. Wire the public API, documentation and cross-cutting tests
  - [x] 12.1 Create `src/index.ts`, `packages/seal/README.md` and finish `docs/kiro-usage.md`
    - `index.ts` is the only entry point and re-exports every public function and type
    - `README.md` lists each exported function with its input types, return type and the full set of failure reasons it can return, and documents the atomic `NonceStore` contract
    - Add `docs/kiro-usage.md` entries (same commit) for property-based testing with fast-check and any hooks, steering or MCP used while building the Seal
    - _Requirements: 1.5, 11.1, 13.1, 13.2, 13.3_

  - [x] 12.2 Write cross-API property tests
    - **Property 21: Closed failure set, fail closed, never throws**
    - **Property 22: Verification is deterministic**
    - **Property 23: Failures leak no secrets**
    - In `guard.property.test.ts`, calling every public function from `index.ts` with `arbGarbage` and with generated valid inputs
    - **Validates: Requirements 1.7, 9.12, 11.1, 11.2, 11.3, 11.6, 11.7, 11.8, 12.9**

  - [x] 12.3 Write architecture smoke tests
    - `architecture.test.ts`: no network, UI or LLM dependencies in `package.json`; no such imports, `fetch(`, `Date.now`, argument-less `new Date()` or `Math.random` in non-test `src`; `@sd-jwt/*` and `jose` are used; no type from `types.ts` is declared elsewhere
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.6, 9.14_

- [x] 13. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 14. Enforce counterparty vs audience in chain verification
  - [x] 14.1 Reject mismatched counterparty in `verifyChain`
    - In `src/chain.ts`, return `counterparty_not_allowed` when `args.action.counterparty` differs from `args.expectedAudience`, before `authorize()`
    - Add a unit test in `chain.test.ts`
    - Extend `chain.property.test.ts`: a mandate for one counterparty presented to another audience is always rejected
    - Update the `verifyChain` failure reasons in `packages/seal/README.md`
    - Run `pnpm --filter @trick-or-trust/seal test` and typecheck
    - _Requirements: 6.2, 9.1_

## Notes

- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties (min 100 runs each, tagged `// Feature: seal, Property N: ...`)
- Unit tests validate specific examples and edge cases
- Run tests with `pnpm --filter @trick-or-trust/seal test` (single run, no watch mode)

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["2.2", "3.1", "4.1", "4.3", "4.5"] },
    { "id": 3, "tasks": ["2.3", "3.2", "4.2", "4.4"] },
    { "id": 4, "tasks": ["5"] },
    { "id": 5, "tasks": ["6.1"] },
    { "id": 6, "tasks": ["6.2", "6.3"] },
    { "id": 7, "tasks": ["7.1"] },
    { "id": 8, "tasks": ["7.2", "7.3", "7.5"] },
    { "id": 9, "tasks": ["7.4", "7.6", "7.7"] },
    { "id": 10, "tasks": ["8"] },
    { "id": 11, "tasks": ["9.1", "10.1"] },
    { "id": 12, "tasks": ["9.2", "10.2", "11.1"] },
    { "id": 13, "tasks": ["11.2", "12.1"] },
    { "id": 14, "tasks": ["12.2", "12.3"] },
    { "id": 15, "tasks": ["13"] },
    { "id": 16, "tasks": ["14.1"] }
  ]
}
```
