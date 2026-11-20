# Bugfix Requirements Document

## Introduction

`packages/seal` must run unchanged in modern browsers (the Wallet PWA) and in Node.js 22. Today it cannot run in a browser. Six source files (`binding.ts`, `challenge.ts`, `mandate.ts`, `person.ts`, `presentation.ts`, `sdjwt.ts`) import `node:crypto` or use the Node-only `Buffer` global. In a browser bundle these fail at build or load time, so the Wallet cannot issue, sign or verify anything.

The fix replaces these with platform-neutral APIs: `globalThis.crypto` (`getRandomValues`, `subtle.digest` for SHA-256), jose's `base64url` helpers, and `TextEncoder`/`TextDecoder`. The public API, failure reasons and observable behaviour stay identical, and all 205 existing tests keep passing.

Scope findings that the request did not mention, to confirm at design time:

- `sdjwt.ts` also uses `createPrivateKey`, `createPublicKey`, `sign` and `verify` from `node:crypto` for ES256 signing and verification. These are Node-only too. Browser compatibility requires replacing them (jose or `crypto.subtle`), not only `createHash` and `randomBytes`. The current architecture test allows `node:crypto` in `sdjwt.ts` and allows jose signing APIs only in `jws.ts`; that test must be updated.
- `subtle.digest` is async. Every public function that reaches a SHA-256 call is already async (`verifyPresentation`, `createPresentation`, `issueCredential`, `presentCredential`, `verifyToken`), so no public signature changes are expected. `createChallenge` (sync) only needs `randomBytes`, which maps to the sync `getRandomValues`. The `sd-jwt-js` hasher callback must accept a promise, and signer/verifier callbacks already do. If a version of `sd-jwt-js` requires a sync hasher, that is a conflict to flag and resolve at design time. `newCredentialId` (sync, injectable `random`) stays sync.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN the seal is bundled for the browser platform THEN the build fails or the bundle throws at load, because `challenge.ts`, `presentation.ts` and `sdjwt.ts` import from `node:crypto`

1.2 WHEN `binding.ts`, `mandate.ts`, `person.ts`, `presentation.ts` or `sdjwt.ts` decode a token payload in a browser THEN the system throws `ReferenceError: Buffer is not defined`, which is swallowed or turned into a wrong failure result

1.3 WHEN `createChallenge` runs in a browser THEN the system cannot generate the nonce, because `randomBytes` from `node:crypto` is unavailable

1.4 WHEN `verifyPresentation` computes the `sd_hash` of the presented SD-JWT in a browser THEN the system cannot compute it, because `createHash` is unavailable, so key-binding checks cannot complete

1.5 WHEN `sdjwt.ts` signs, verifies, hashes, or generates salts and credential ids in a browser THEN the system cannot, because it relies on `createPrivateKey`, `createPublicKey`, `sign`, `verify`, `createHash`, `randomBytes` and `Buffer`

1.6 WHEN a developer adds a `node:*` import or a `Buffer` use to a non-test file under `packages/seal/src` THEN no test fails, because the architecture test allows `node:crypto` and does not check for `Buffer`

1.7 WHEN the seal is checked for browser compatibility THEN no automated check bundles it for the browser platform, so regressions go unnoticed

### Expected Behavior (Correct)

2.1 WHEN the seal is bundled for the browser platform THEN the system SHALL bundle without errors and without any `node:*` import in the output

2.2 WHEN any seal module decodes a token payload THEN the system SHALL use jose `base64url` plus `TextDecoder` (and `TextEncoder` for encoding) and SHALL NOT reference `Buffer`, with identical results in Node.js 22 and browsers

2.3 WHEN `createChallenge` generates a nonce THEN the system SHALL draw the same number of random bytes from `globalThis.crypto.getRandomValues` and encode them as unpadded base64url, synchronously

2.4 WHEN `verifyPresentation` computes `sd_hash` THEN the system SHALL compute SHA-256 with `globalThis.crypto.subtle.digest` and encode it as unpadded base64url, yielding the same value as before, and SHALL await it inside the already-async verification flow

2.5 WHEN `sdjwt.ts` signs, verifies, hashes, or generates salts and credential ids THEN the system SHALL use only platform-neutral APIs (jose or `crypto.subtle` for ES256, `subtle.digest` for SHA-256, `getRandomValues` for randomness), producing tokens that verify with the previous implementation and the reverse, with the same ES256 raw (IEEE P1363) signature format

2.6 WHEN a non-test file under `packages/seal/src` contains any `node:*` import or a `Buffer` reference THEN the architecture test SHALL fail and name the offending file

2.7 WHEN the test suite runs THEN the system SHALL include an automated check that bundles `packages/seal/src/index.ts` for the browser platform without errors and without `node:*` externals

2.8 IF an API in the public surface would need to change from sync to async, or any other public signature or failure reason would change, THEN the fix SHALL NOT make that change silently and SHALL flag the conflict for the user's decision

### Unchanged Behavior (Regression Prevention)

3.1 WHEN the seal runs on Node.js 22 THEN the system SHALL CONTINUE TO pass all 205 existing tests, including the property-based tests

3.2 WHEN any exported function is called THEN the system SHALL CONTINUE TO have the same exported names, parameter types, return types and sync/async signatures as `index.ts` exports today

3.3 WHEN verification fails THEN the system SHALL CONTINUE TO return the same failure reasons, in the same precedence order, and SHALL CONTINUE TO fail closed

3.4 WHEN a nonce is generated THEN the system SHALL CONTINUE TO produce an unpredictable, single-use value of the same length and encoding, with the same expiry and nonce-store behaviour

3.5 WHEN a credential, binding, mandate, person credential or presentation is issued and verified THEN the system SHALL CONTINUE TO use the same token formats (SD-JWT VC, `did:jwk`, ES256) and the same claims, selective disclosure and key-binding rules

3.6 WHEN malformed, oversized or non-string input is passed THEN the system SHALL CONTINUE TO return the same `invalid_input` style results and SHALL CONTINUE TO never throw out of the public API

3.7 WHEN the architecture test scans `packages/seal/src` THEN the system SHALL CONTINUE TO forbid network, UI, fs and LLM modules, `fetch`, `Date.now`, argument-less `new Date()`, `Math.random` and custom crypto primitives, and SHALL CONTINUE TO limit `@sd-jwt/*` imports to `sdjwt.ts` and jose signing APIs to the agreed files

3.8 WHEN `packages/seal` dependencies are declared THEN the system SHALL CONTINUE TO depend only on `@sd-jwt/sd-jwt-vc`, `@sd-jwt/types` and `jose` at runtime, with no custom cryptography

## Bug Condition

```pascal
FUNCTION isBugCondition(X)
  INPUT: X of type SealExecution (module path, runtime)
  OUTPUT: boolean

  RETURN X.runtime IN {Browser, BrowserBundle}
         AND X.path reaches any of
             { import "node:*",
               Buffer global,
               createHash, randomBytes,
               createPrivateKey, createPublicKey, sign, verify }
END FUNCTION
```

```pascal
// Property: Fix Checking
FOR ALL X WHERE isBugCondition(X) DO
  result ← seal'(X)
  ASSERT bundles_without_error(result)
     AND no_node_imports(result)
     AND no_Buffer_reference(result)
     AND behaves_like_node(result)
END FOR
```

```pascal
// Property: Preservation Checking
FOR ALL X WHERE NOT isBugCondition(X) DO   // Node.js 22 execution
  ASSERT seal(X) = seal'(X)                // same results, reasons, public signatures
END FOR
```

Counterexample: bundling `packages/seal/src/index.ts` with `platform: 'browser'` fails on `node:crypto`; `createChallenge(...)` in a browser throws because `randomBytes` is not available.
