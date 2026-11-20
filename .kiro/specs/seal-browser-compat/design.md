# Seal Browser Compatibility Bugfix Design

## Overview

`packages/seal` imports `node:crypto` (`challenge.ts`, `presentation.ts`, `sdjwt.ts`) and uses the Node-only `Buffer` global (`binding.ts`, `mandate.ts`, `person.ts`, `presentation.ts`, `sdjwt.ts`). A browser bundle therefore fails to build or throws at load, and the Wallet PWA cannot use the Seal.

The fix replaces every Node-only API with a platform-neutral one: `globalThis.crypto.getRandomValues` for randomness, `globalThis.crypto.subtle` for SHA-256 and ES256, jose `base64url` plus `TextEncoder`/`TextDecoder` for encoding. All such use is concentrated in one new internal module, `platform.ts`, so the rest of the Seal stays free of platform concerns. Public signatures, failure reasons and token formats do not change.

Two guard rails are added so the bug cannot return: the architecture test is tightened (no `node:*`, no `Buffer`), and a new test bundles `src/index.ts` for the browser platform.

### Decisions made while investigating

**Async hasher: confirmed supported.** Inspected `@sd-jwt/types@0.19.0` and `@sd-jwt/core@0.25.0` (used by `@sd-jwt/sd-jwt-vc@0.25.0`):
- The types are `Hasher = (data, alg) => OrPromise<Uint8Array>`, `SaltGenerator = (length) => OrPromise<string>`, `Signer = (data) => OrPromise<string>`, `Verifier`/`KbVerifier` return `OrPromise<boolean>`.
- The async code path (`SdJwtInstance`, which `SdJwtVcInstance` extends: `issue`, `present`, `safeVerify`, `presentableKeys`) always does `await hasher(...)`, `await saltGenerator(...)`, `await kbJwt.sign(...)`. The sync variants (`fromEncodeSync`, `digestSync`, `HasherSync`) are separate and the Seal does not use them.
- Conclusion: no conflict. Requirement 2.8 is not triggered; no public signature changes.

**Bundler: `rolldown`, added as a devDependency of `packages/seal`.**
- Installed bundlers: `rolldown@1.2.19` and `vite@8.3.8` exist only as transitive dependencies of `vitest`. `esbuild`, `webpack` and `tsup` are not installed. `packages/seal/node_modules` does not contain any bundler, so a direct import is not resolvable today.
- `vite` cannot be a Seal dependency: the architecture test forbids `vite` in `package.json` (`FORBIDDEN_PACKAGES`), since it is a UI tooling package. `rolldown` is not on that list, is the engine behind Vite 8 (the Wallet's bundler), and `rolldown@1.2.19` is already in `pnpm-lock.yaml`, so adding `"rolldown": "1.2.19"` to `devDependencies` needs no new download.
- The test uses the programmatic API `rolldown({ input, platform: 'browser', ... })` then `bundle.generate({ format: 'esm' })`, in memory, with no files written.
- Risk to verify during implementation: with `platform: 'browser'`, an unresolvable `node:*` import may be reported as a warning and left external rather than a hard error. The test therefore captures warnings through `onLog`, fails on any `UNRESOLVED_IMPORT` or external, and also scans the generated code for `node:` specifiers and `Buffer`.

**ES256 without `node:crypto`: `crypto.subtle`, not jose.** `sd-jwt-js` needs a raw signer over the signing input string. jose only signs whole JWS objects (`CompactSign`), and its signing APIs are restricted to `jws.ts` by the architecture test. WebCrypto ECDSA P-256 with SHA-256 returns the IEEE P1363 `r||s` format, identical to the current `dsaEncoding: 'ieee-p1363'`, so tokens stay interchangeable.

## Glossary

- **Bug_Condition (C)**: A Seal execution in a browser or browser bundle that reaches a `node:*` import, the `Buffer` global, or one of `createHash`, `randomBytes`, `createPrivateKey`, `createPublicKey`, `sign`, `verify`.
- **Property (P)**: In such an execution the Seal bundles without `node:*` imports, never references `Buffer`, and behaves exactly like the Node.js 22 build.
- **Preservation**: Node.js 22 behaviour (results, failure reasons and their precedence, public signatures, token formats) and the existing architecture rules, all unchanged.
- **platform.ts**: New internal module in `packages/seal/src`, not exported from `index.ts`. The only file allowed to touch `globalThis.crypto`, `TextEncoder` and `TextDecoder`. Exposes `randomBytes(n)`, `sha256(data)`, `signEs256(data, jwk)`, `verifyEs256(data, sig, jwk)`, `decodeJwtSegment(segment)`.
- **decodeJwtSegment**: Replacement for the five copies of `JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'))`.
- **sd_hash**: base64url SHA-256 of the presentation up to and including the last `~`, checked in `presentation.ts`.
- **P1363**: Raw `r||s` ECDSA signature encoding used by JWS ES256.

## Bug Details

### Bug Condition

The bug manifests whenever the Seal runs where `node:crypto` and `Buffer` do not exist. In `challenge.ts` the module-level import of `randomBytes` fails the whole bundle. In `presentation.ts` and `sdjwt.ts` the import of `createHash` and the key and signature functions fails it. In the five token-decoding sites `Buffer` throws `ReferenceError`, which the surrounding `try/catch` turns into a wrong failure result (for example `undefined` payload, then an `invalid_input`-style rejection of a valid token).

**Formal Specification:**
```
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

### Examples

- Bundling `packages/seal/src/index.ts` with `platform: 'browser'`: expected a clean bundle, actual failure on `node:crypto`.
- `createChallenge(...)` in a browser: expected `{ ok: true, nonce }` with a 32-character-class base64url nonce of the same length as today, actual `randomBytes` unavailable.
- `verifyBinding(token, ...)` on a valid binding in a browser: expected `ok`, actual `ReferenceError: Buffer is not defined` swallowed, payload `undefined`, verification fails.
- `verifyPresentation(...)` with a valid KB-JWT in a browser: expected `ok`, actual `createHash` unavailable, so `sd_hash` cannot be computed.
- Edge case, Node.js 22: a token whose payload segment is not valid base64url or not a JSON object still yields `undefined` from the decoder and the same `invalid_input`-style result as today (preserved).

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- All 205 existing tests pass on Node.js 22, including property-based tests.
- Exported names, parameter types, return types and sync/async shape of everything in `index.ts`. `createChallenge` and `newCredentialId` stay sync. Every function that now awaits SHA-256 or ES256 was already async.
- Failure reasons and their precedence; fail-closed behaviour; no throw out of the public API.
- Token formats: SD-JWT VC, `did:jwk`, ES256 with P1363 signatures, same claims, selective disclosure and key-binding rules. Tokens issued by the old code verify with the new code and the reverse.
- Nonce length (`NONCE_BYTES`), base64url unpadded encoding, expiry and nonce-store behaviour.
- Credential id length (16 bytes) and the 3-attempt local uniqueness retry in `newCredentialId`.
- Runtime dependencies stay `@sd-jwt/sd-jwt-vc`, `@sd-jwt/types`, `jose`.

**Scope:**
All inputs where the Seal runs on Node.js 22 and does not depend on a browser-only environment are unaffected in observable behaviour. Only the internal primitives change. Specifically unaffected:
- Public API surface and types in `types.ts`.
- Time handling (`toSeconds`/`toMillis`), exact-instant expiry, the two-pass verification in `verifyToken`.
- Existing forbidden-module, `Date.now`, `Math.random`, `fetch` and `@sd-jwt/*` import rules in the architecture test.

## Hypothesized Root Cause

The Seal was first written and tested only on Node.js, so convenient Node primitives were used directly.

1. **Direct `node:crypto` imports**: `randomBytes` (`challenge.ts`, `sdjwt.ts`), `createHash` (`presentation.ts`, `sdjwt.ts`), and key-object plus `sign`/`verify` (`sdjwt.ts`). These fail at bundle or load time in a browser. Confirmed by reading the source.
2. **`Buffer` for base64url and UTF-8**: five copies of the same decode expression, plus `Buffer.from(data)` and `.toString('base64url')` in `sdjwt.ts`. Confirmed by reading the source.
3. **Architecture test encodes the defect**: it explicitly allows `node:crypto` (`randomBytes`, `createHash`, `randomUUID`; everything in `sdjwt.ts`) and has no `Buffer` check. Its "no custom crypto" rule also bans `crypto.subtle`/`subtle.`, which would block the fix and must be adjusted.
4. **No browser build check**: nothing bundles the package for the browser, so the regression was invisible.

Refuted candidate: that `sd-jwt-js` forces a synchronous hasher. It does not (see Overview).

## Correctness Properties

Property 1: Bug Condition - Seal runs without Node-only APIs

_For any_ Seal execution where the bug condition holds (isBugCondition returns true), the fixed Seal SHALL bundle for the browser platform without errors and without `node:*` imports, SHALL NOT reference `Buffer`, SHALL generate nonces, salts and ids from `getRandomValues`, SHALL compute `sd_hash` and disclosure digests with `subtle.digest` SHA-256, SHALL sign and verify ES256 with `subtle` in P1363 format, and SHALL return the same results as the Node.js build for the same inputs.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7**

Property 2: Preservation - Node.js 22 behaviour unchanged

_For any_ input where the bug condition does NOT hold (Node.js 22 execution), the fixed Seal SHALL produce the same result as the original Seal, preserving public signatures, failure reasons and precedence, fail-closed behaviour, token formats, nonce shape and architecture rules. In particular, a token signed by the old implementation verifies with the new one and the reverse.

**Validates: Requirements 2.8, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8**

## Fix Implementation

### Changes Required

Assuming the root cause analysis is correct:

**File**: `packages/seal/src/platform.ts` (new, internal, not exported by `index.ts`)

1. **`randomBytes(n)`**: `globalThis.crypto.getRandomValues(new Uint8Array(n))`. Sync.
2. **`sha256(data: string | Uint8Array)`**: `new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))`; strings go through `TextEncoder`.
3. **`signEs256(data, jwk)`**: `subtle.importKey('jwk', { kty, crv, x, y, d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])`, then `subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, TextEncoder(data))`, returns `base64url.encode(signature)`.
4. **`verifyEs256(data, sig, jwk)`**: same with `['verify']` and `subtle.verify`; wrapped in `try/catch` returning `false`, so it never throws (matches current behaviour). The signature length is not pre-checked; `subtle.verify` returns `false` for a wrong-length P1363 signature.
5. **`decodeJwtSegment(segment)`**: `JSON.parse(new TextDecoder().decode(base64url.decode(segment)))`, returns the object or `undefined` for anything that is not a plain object or fails to decode. One implementation replaces the five copies. Keep the strict `TextDecoder` default (replacement characters on bad UTF-8, as `Buffer.toString('utf8')` does); do not set `fatal: true`.

**File**: `packages/seal/src/challenge.ts`
- Drop the `node:crypto` import; `base64url.encode(randomBytes(NONCE_BYTES))` from `platform.ts`. Stays sync.

**File**: `packages/seal/src/presentation.ts`
- Replace `createHash(...)` with `base64url.encode(await sha256(presentation.slice(0, lastTilde + 1)))`; the surrounding function is already async.
- Replace both `Buffer.from(...)` decodes with `decodeJwtSegment` / `new TextDecoder().decode(kbVerified.value.payload)`.

**Files**: `binding.ts`, `mandate.ts`, `person.ts`
- Replace the inline `Buffer` decode with `decodeJwtSegment`.

**File**: `packages/seal/src/sdjwt.ts`
- Remove the `node:crypto` import and `privateKeyObject`/`publicKeyObject`.
- `makeSigner` returns `(data) => signEs256(data, key)` (async; allowed by `Signer`). `verifyEs256` becomes async and is awaited in `verifier` and `kbVerifier` (both allowed to return promises). The `keyObject` is no longer built eagerly, so an invalid private key now fails at sign time instead of at `buildInstance`; both are inside the existing `issueCredential`/`presentCredential` contract (throws on library failure, `presentCredential` catches). Verify during implementation that no existing test depends on construction-time failure.
- `hasher` becomes async using `sha256`; keep the `unsupported hash algorithm` throw for other algorithms. For `ArrayBuffer` input, wrap as `new Uint8Array(data)`.
- `saltGenerator` and `randomId` use `base64url.encode(randomBytes(...))`. `newCredentialId` stays sync because `randomBytes` is sync.
- `decodeSegment` delegates to `decodeJwtSegment`.

**File**: `packages/seal/src/architecture.test.ts`
- Remove `node:crypto` from the allowed external modules (`spec === 'jose' || spec.startsWith('@sd-jwt/')`).
- Replace "uses node:crypto only for randomness and hashing outside sdjwt.ts" with: no `node:` import specifier in any non-test source, and no `\bBuffer\b` reference; failure messages name the offending file (2.6).
- Custom-crypto rule: keep banning `createCipheriv`, `createHmac`, `pbkdf2`, `scrypt`, `hkdf` and others everywhere; allow `crypto.subtle`/`subtle.` only in `platform.ts`, and assert that no other file references `subtle` or `getRandomValues`. `platform.ts` may only call `digest`, `importKey`, `sign` and `verify`.
- Keep every other rule unchanged (3.7). `platform.ts` is not exported from `index.ts`; add it to the internal list checked by "index.ts exports no internal modules".

**File**: `packages/seal/src/browser-bundle.test.ts` (new)
- Bundle `src/index.ts` with rolldown (`platform: 'browser'`, no `external`), in memory. Assert: no thrown error, no warnings of kind unresolved import, output contains no `node:` specifier and no `Buffer`. Give it a generous timeout (the dependency graph includes jose and `@sd-jwt/*`).

**File**: `packages/seal/package.json`
- Add `"rolldown": "1.2.19"` to `devDependencies`; run `pnpm install` so the lockfile records it. Runtime dependencies stay the same.

**File**: `docs/kiro-usage.md`
- Add a short entry for this spec (bugfix spec, property-based preservation test).

## Testing Strategy

### Validation Approach

First surface counterexamples on the unfixed code, then verify the fix and prove Node.js 22 behaviour is preserved. Because the old implementation disappears with the fix, preservation relies on pinned fixtures captured before the change and on cross-implementation checks inside the test run (WebCrypto versus `node:crypto`, used only in tests).

### Exploratory Bug Condition Checking

**Goal**: Show the bug before fixing, and confirm the root cause.

**Test Plan**: Write `browser-bundle.test.ts` and the tightened architecture test first, and run them on the UNFIXED code. Add a vitest case that stubs `globalThis.Buffer` to `undefined` (`vi.stubGlobal`) and calls the decoding paths.

**Test Cases**:
1. **Browser bundle**: bundling `index.ts` for the browser (will fail on unfixed code: `node:crypto` unresolved).
2. **Architecture scan**: no `node:*` import or `Buffer` in non-test files (will fail on unfixed code, naming `challenge.ts`, `presentation.ts`, `sdjwt.ts`, `binding.ts`, `mandate.ts`, `person.ts`).
3. **Buffer-less decode**: with `Buffer` stubbed away, `verifyBinding`, `verifyMandate`, `verifyPerson` on a valid token (will fail on unfixed code, wrong failure result).
4. **Edge, `randomBytes`**: `createChallenge` with `node:crypto` mocked to throw (may fail on unfixed code).

**Expected Counterexamples**:
- Bundle error naming `node:crypto`; valid tokens rejected when `Buffer` is absent.
- Possible causes: direct Node imports, `Buffer` base64url decoding, test rules that allow both.

### Fix Checking

**Goal**: Verify that for all inputs where the bug condition holds, the fixed Seal behaves as specified.

**Pseudocode:**
```
FOR ALL X WHERE isBugCondition(X) DO
  result := seal'(X)
  ASSERT bundles_without_error(result)
     AND no_node_imports(result)
     AND no_Buffer_reference(result)
     AND behaves_like_node(result)
END FOR
```

### Preservation Checking

**Goal**: Verify that for all inputs where the bug condition does NOT hold, the fixed Seal gives the same result as the original.

**Pseudocode:**
```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT seal(X) = seal'(X)
END FOR
```

**Testing Approach**: Property-based testing (fast-check) is recommended for preservation because it covers many generated keys, payloads and tokens, and catches edge cases such as unusual UTF-8 or signature lengths.

**Test Plan**: Run the existing 205 tests on the fixed code unchanged (apart from the architecture test). Before editing, capture a small fixture set from the unfixed code: a binding, a mandate, a person credential and a presentation with fixed keys, plus their `sd_hash` values. The fixtures are committed as test data.

**Test Cases**:
1. **Old-token compatibility**: fixtures issued by the Node implementation verify with the fixed code, with identical results and reasons.
2. **Reverse compatibility**: tokens signed by the fixed code verify with `node:crypto` `verify(..., { dsaEncoding: 'ieee-p1363' })` inside the test.
3. **Failure precedence**: existing precedence and reason tests pass unchanged.
4. **Nonce and id shape**: nonce and credential id keep their length and unpadded base64url alphabet.

### Unit Tests

- `platform.ts`: `sha256` against known vectors (empty string, `"abc"`), `randomBytes` length and difference between calls, `signEs256`/`verifyEs256` round trip, rejection of a tampered signature, of a signature signed by another key, of a wrong-length signature and of an invalid JWK (returns `false`, never throws).
- `decodeJwtSegment`: valid object, array, string, number, null, invalid base64url, invalid JSON, non-ASCII UTF-8 (returns the same object as the `Buffer` version).
- `sd_hash` equals `node:crypto` SHA-256 base64url on fixed inputs.
- Architecture test catches a synthetic offender (a fixture string with `Buffer.from(...)` and one with `import ... from 'node:crypto'`) and names the file.

### Property-Based Tests

- For any bytes, `base64url.encode(await sha256(bytes))` equals `createHash('sha256')...digest('base64url')` (comparison done in the test only).
- For any generated key pair and message, `signEs256` output verifies with `verifyEs256` and with `node:crypto`; and any message with a flipped bit does not verify.
- For any generated payload object, `decodeJwtSegment(base64url(JSON.stringify(obj)))` returns an equal object; for any random string it returns an object or `undefined` and never throws.
- For any `n`, `randomBytes(n)` has length `n`; nonces from `createChallenge` always have the expected length and alphabet.
- Existing security properties still hold: wrong-key presentation rejected, expired or revoked rejected, reused nonce rejected, mandate limits respected.

### Integration Tests

- Full flow in Node: issue person credential, issue binding, create mandate, challenge, present with key binding, verify. Same results as before.
- Same flow with `Buffer` stubbed to `undefined` and `node:crypto` unreachable (vitest module mock that throws), proving the code path is platform-neutral.
- Browser bundle test: `index.ts` bundles for `platform: 'browser'` with zero `node:*` in the output.
