# Implementation Plan

- [ ] 1. Write bug condition exploration test
  - **Property 1: Bug Condition** - Seal runs without Node-only APIs
  - **CRITICAL**: This test MUST FAIL on unfixed code - failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: This test encodes the expected behavior - it will validate the fix when it passes after implementation
  - **GOAL**: Surface counterexamples that demonstrate the bug exists
  - **Scoped PBT Approach**: The bug is deterministic, so scope the property to the concrete failing cases below
  - Add `rolldown` `1.2.19` to `devDependencies` in `packages/seal/package.json` and run `pnpm install` (lockfile already contains it)
  - Create `packages/seal/src/browser-bundle.test.ts`: bundle `src/index.ts` in memory with rolldown (`platform: 'browser'`, no `external`), capture warnings via `onLog`; assert no thrown error, no `UNRESOLVED_IMPORT` or external, no `node:` specifier and no `Buffer` in output; generous timeout
  - Tighten `packages/seal/src/architecture.test.ts` (from design): no `node:*` import specifier and no `\bBuffer\b` in any non-test source, failure messages name the offending file; remove `node:crypto` from allowed externals; allow `subtle`/`getRandomValues` only in `platform.ts`; add `platform.ts` to the internal modules not exported by `index.ts`
  - Add a Buffer-less case: with `vi.stubGlobal('Buffer', undefined)`, `verifyBinding`, `verifyMandate` and `verifyPerson` accept a valid token (property over generated keys and payloads)
  - Add a case where `node:crypto` is mocked to throw and `createChallenge` still returns a nonce
  - Run on UNFIXED code
  - **EXPECTED OUTCOME**: Tests FAIL (this is correct - it proves the bug exists)
  - Document counterexamples (e.g. bundle error naming `node:crypto`; valid tokens rejected when `Buffer` is absent; architecture test naming `challenge.ts`, `presentation.ts`, `sdjwt.ts`, `binding.ts`, `mandate.ts`, `person.ts`)
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7_

- [ ] 2. Write preservation property tests (BEFORE implementing fix)
  - **Property 2: Preservation** - Node.js 22 behaviour unchanged
  - **IMPORTANT**: Follow observation-first methodology
  - Observe on UNFIXED code with fixed keys: capture a binding, a mandate, a person credential and a presentation, plus their `sd_hash` values, and record verification results and failure reasons; commit them as test fixtures
  - Observe: nonce length (`NONCE_BYTES`) and unpadded base64url alphabet; credential id length (16 bytes) and 3-attempt retry in `newCredentialId`
  - Observe: malformed payload segments (invalid base64url, invalid JSON, non-object JSON, non-ASCII UTF-8) yield the same `invalid_input` style results
  - Write property-based tests (fast-check): fixtures verify with identical results and reasons; for generated nonces and ids, length and alphabet hold; malformed tokens never throw and give the recorded reasons; existing security properties (wrong-key rejected, expired or revoked rejected, reused nonce rejected, mandate limits) hold
  - Add cross-implementation checks using `node:crypto` in tests only: SHA-256 base64url equality for any bytes, and ES256 P1363 signatures verifying with `verify(..., { dsaEncoding: 'ieee-p1363' })`
  - Run tests on UNFIXED code (the 205 existing tests also pass)
  - **EXPECTED OUTCOME**: Tests PASS (this confirms baseline behavior to preserve)
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8_

- [ ] 3. Fix for Seal using Node-only APIs (`node:crypto`, `Buffer`)

  - [ ] 3.1 Implement the fix
    - Create internal `packages/seal/src/platform.ts` (not exported from `index.ts`) with `randomBytes`, `sha256`, `signEs256`, `verifyEs256` (returns `false`, never throws) and `decodeJwtSegment` (strict default `TextDecoder`, returns plain object or `undefined`)
    - `challenge.ts`: drop `node:crypto`, use `base64url.encode(randomBytes(NONCE_BYTES))`, stays sync
    - `presentation.ts`: `sd_hash` via `await sha256(...)`, replace `Buffer` decodes with `decodeJwtSegment` / `TextDecoder`
    - `binding.ts`, `mandate.ts`, `person.ts`: use `decodeJwtSegment`
    - `sdjwt.ts`: remove `node:crypto` and key-object helpers; async signer, verifier, kbVerifier and hasher (keep `unsupported hash algorithm` throw; wrap `ArrayBuffer` as `Uint8Array`); salts and ids via `randomBytes`; `newCredentialId` stays sync; `decodeSegment` delegates to `decodeJwtSegment`
    - Check that no existing test depends on construction-time failure for an invalid private key
    - Add unit and property tests for `platform.ts` (SHA-256 vectors for `""` and `"abc"`, `randomBytes` length, sign/verify round trip, tampered, wrong-key, wrong-length and invalid-JWK cases, `decodeJwtSegment` edge cases)
    - Add an architecture test case showing a synthetic offender (`Buffer.from(...)`, `node:crypto` import) is caught with the file named
    - Add a Node integration flow with `Buffer` stubbed and `node:crypto` mocked to throw
    - Update `docs/kiro-usage.md` with an entry for this bugfix spec and its property-based preservation test
    - _Bug_Condition: isBugCondition(X) where X.runtime IN {Browser, BrowserBundle} AND X.path reaches `node:*`, `Buffer`, createHash, randomBytes, createPrivateKey, createPublicKey, sign or verify_
    - _Expected_Behavior: bundles_without_error AND no_node_imports AND no_Buffer_reference AND behaves_like_node (design Property 1)_
    - _Preservation: Node.js 22 results, failure reasons and precedence, public signatures, token formats, nonce shape and architecture rules unchanged (design Property 2)_
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8_

  - [ ] 3.2 Verify bug condition exploration test now passes
    - **Property 1: Expected Behavior** - Seal runs without Node-only APIs
    - **IMPORTANT**: Re-run the SAME tests from task 1 - do NOT write new tests
    - The tests from task 1 encode the expected behavior
    - **EXPECTED OUTCOME**: Tests PASS (confirms bug is fixed)
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7_

  - [ ] 3.3 Verify preservation tests still pass
    - **Property 2: Preservation** - Node.js 22 behaviour unchanged
    - **IMPORTANT**: Re-run the SAME tests from task 2 - do NOT write new tests
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions)
    - Confirm all 205 existing tests still pass

- [ ] 4. Checkpoint - Ensure all tests pass
  - Run `pnpm --filter @trick-or-trust/seal test` and `pnpm --filter @trick-or-trust/seal typecheck`; ensure all tests pass, ask the user if questions arise.
