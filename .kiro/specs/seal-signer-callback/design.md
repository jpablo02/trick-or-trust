# Design Document: seal-signer-callback

## Overview

The Seal signs with a `PrivateJwk`. The Wallet keeps the Owner key as a non-extractable WebCrypto `CryptoKey`, which cannot be exported to a JWK. This feature lets every Seal signing function accept a **Signer** `{ publicJwk, sign(data) }` in place of a `PrivateJwk`. The Seal builds the exact signing input, hands it to `sign`, then **verifies the returned signature against `publicJwk` before using it**. A Signer that throws, rejects, returns garbage, or signs with the wrong key makes the function fail closed with `invalid_signature`. The private key never enters the Seal.

The change is small because signing already funnels through two internal points:

| Internal point | File | Used by |
|---|---|---|
| `signJws(key, payload, header)` | `jws.ts` | `signChallenge` (and the new `signProofJwt`) |
| `makeSigner(key)` inside `buildInstance` | `sdjwt.ts` | `issueBinding`, `issueMandate`, `issuePersonCredential` (issuer signature) and `createPresentation` (KB-JWT) |

Both end in `platform.ts#signEs256(data, jwk)`. A Signer replaces only that last step.

### Facts from the current code that shape the design

- All five signing functions are `guard(...)` wrappers returning `Promise<Result<T>>`. No sync-to-async change is needed (Requirement 7).
- Each module has its own private copy of `isPrivateJwk`. The reasons returned today for an unusable key differ per function, and they must stay as they are (Requirements 2.8, 2.9, 7.6):

  | Function | Reason for an unusable key today | Source |
  |---|---|---|
  | `issueBinding` | `invalid_did` | `binding.ts` |
  | `issueMandate` | `invalid_input` | `mandate.ts` |
  | `issuePersonCredential` | `invalid_input` | `person.ts` |
  | `createPresentation` | `invalid_input` | `presentation.ts` |
  | `signChallenge` | `invalid_jwk` (from `importJWK` in `signJws`) | `jws.ts` |

- The `catch` blocks around `issueCredential` map any library error to a fixed reason (`invalid_did` in binding, `invalid_input` in mandate and person). `presentCredential` maps errors to `invalid_input`. A faulty Signer must bypass those mappings and surface as `invalid_signature`.
- `architecture.test.ts` allows jose signing APIs (`CompactSign`, `importJWK`, ...) only in `jws.ts`, `subtle` and `getRandomValues` only in `platform.ts`, and forbids exporting internals from `index.ts`. The new code respects all three rules.
- `guard` measures argument size with `isWithinSizeLimit`, which ignores function values. A Signer's `sign` function is therefore ignored for the 64 KiB limit, as for `ctx.clock` today. Only the key name `sign` (4 bytes) is counted, exactly as `clock` is counted today. Changing `validate.ts` is not needed and would touch existing behavior (Requirement 5).
- `apps/registry/src/proof.ts#verifyProofJwt` fixes the Proof_JWT format: `typ` `openid4vci-proof+jwt`, `alg` ES256, `kid` a `did:jwk`, `aud` equal to the issuer, numeric `iat`, string `nonce`, and no `jwk`, `x5c`, `jku`, `d` headers.

### Research summary

- **WebCrypto ECDSA output format.** `crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, data)` returns IEEE P1363 `r || s` (64 bytes for P-256), the same encoding ES256 uses in JWS. A Wallet Signer therefore only base64url-encodes the WebCrypto result. This matches `signEs256` in `platform.ts`, which already does exactly that.
- **jose has no signing callback.** `CompactSign.sign` takes a key object only. For a Signer the Seal assembles the compact JWS itself (`base64url(header) + "." + base64url(payload)`, then the signature). This is string assembly, not cryptography, and it stays in `jws.ts`.
- **`@sd-jwt/sd-jwt-vc` already takes `signer` and `kbSigner` callbacks** of type `(data: string) => Promise<string>`. The Seal already uses them (`makeSigner`). No library change is needed.

## Architecture

```mermaid
flowchart LR
  subgraph Wallet
    CK[Non-extractable CryptoKey] --> S[Signer: publicJwk + sign]
  end
  subgraph Seal
    F[issueBinding / issueMandate / issuePersonCredential / signChallenge / createPresentation / signProofJwt]
    R[signer.ts: resolveSigningKey]
    SJ[sdjwt.ts: makeSigner]
    JW[jws.ts: signJws]
    SW[signer.ts: signWith]
    P[platform.ts: signEs256 / verifyEs256]
  end
  S -->|passed as ownerKey / registryKey / holderKey / signer| F
  F --> R
  R -->|private| SJ
  R -->|private| JW
  R -->|signer| SW
  SJ --> SW
  JW --> SW
  SW -->|sign data once| S
  SW -->|verify result| P
  SJ -->|private key path unchanged| P
  JW -->|private key path unchanged jose| P
```

### Signing sequence with a Signer

```mermaid
sequenceDiagram
  participant C as Caller (Wallet)
  participant F as Signing function (guard)
  participant R as resolveSigningKey
  participant L as sd-jwt-js / jws.ts
  participant W as signWith
  participant S as Signer.sign
  participant P as platform.verifyEs256
  C->>F: args { ownerKey: Signer, ... }
  F->>F: other validations (input, expiry, limits, DID)
  F->>R: classify key
  R-->>F: signer | undefined (same reason as unusable PrivateJwk)
  F->>L: issue / present / signJws
  L->>W: sign(signingInput)
  W->>S: sign(signingInput)  (one argument)
  S-->>W: signature string
  W->>W: shape check (canonical base64url, 64 bytes)
  W->>P: verifyEs256(input, sig, publicJwk)
  P-->>W: true
  W-->>L: signature
  L-->>F: credential
  F-->>C: { ok: true, value }
  Note over W,F: any fault becomes SignerFault, mapped to { ok: false, reason: 'invalid_signature' }
```

### Design decisions

| Decision | Choice | Rationale |
|---|---|---|
| Where Signer logic lives | New internal module `signer.ts` (not exported from `index.ts`) | One place for classification, signature checking and fault mapping. `jws.ts` and `sdjwt.ts` stay thin. |
| API shape | Widen `ownerKey`, `registryKey`, `holderKey` to `SigningKey = PrivateJwk \| Signer` | Requirement 7: no new function names, source-compatible for existing callers. |
| Verify the Signer's output | Always, through `verifyEs256` | Requirement 4.8. A Signer using the wrong key or a corrupt signature can never yield a credential that looks valid. Cost is one WebCrypto verify per signature. |
| Canonical signature check | Decode, require 64 bytes, re-encode and require equality with the input string | Rejects padding, non-alphabet characters, and non-canonical trailing bits in one step. The embedded signature is then byte-identical to what the Signer returned. |
| Fault propagation | Internal `SignerFault` error plus a per-call `faulted` flag on the resolved key | The sd-jwt library may wrap errors thrown by callbacks. The flag lets the Seal recognize a Signer fault even when the original error object is lost. |
| Fault reason | `invalid_signature` everywhere (ODQ-2) | No new `FAILURE_REASONS` member. |
| Timeout | None in the Seal (ODQ-3) | The Signer may wait for a biometric prompt. The caller owns cancellation. |
| Proof helper | `signProofJwt` in new `proof.ts`, built on `signJws` (ODQ-1, confirmed) | Keeps JWS assembly in `jws.ts` and satisfies the architecture rule that only `jws.ts` touches jose signing APIs. |
| `publicJwk` handling | Read once, validated with `isPublicJwk`, copied to canonical `{kty, crv, x, y}` | Avoids getter tricks and later mutation between the DID derivation and the signature check. |
| Size limit | Unchanged (`validate.ts`) | See facts above. |

## Components and Interfaces

### `types.ts` (only place `Signer` is declared)

```ts
/** Signs with a key the Seal never sees. */
export interface Signer {
  /** Public key that must verify every signature `sign` returns. */
  readonly publicJwk: PublicJwk;
  /**
   * `data` is the JWS signing input: base64url(protected header) + "." + base64url(payload).
   * Resolve to the unpadded base64url ES256 signature (IEEE P1363 r||s, 64 bytes).
   */
  readonly sign: (data: string) => Promise<string>;
}

export type SigningKey = PrivateJwk | Signer;
```

`index.ts` adds `Signer` and `SigningKey` to the existing type export list, and adds `signProofJwt` and its args type. Nothing is removed or renamed (Requirement 1.6).

### `signer.ts` (new, internal)

```ts
export class SignerFault extends Error {}

export type ResolvedKey =
  | { readonly kind: 'private'; readonly jwk: PrivateJwk }
  | {
      readonly kind: 'signer';
      readonly publicJwk: PublicJwk;                 // canonical copy
      readonly sign: (data: string) => Promise<string>;
      readonly state: { faulted: boolean };          // per call, never shared
    };

/** Classifies a caller-provided key. Returns undefined when it is neither a usable PrivateJwk nor a usable Signer. */
export function resolveSigningKey(value: unknown): ResolvedKey | undefined;

/** The public part of a resolved key (for did:jwk derivation). */
export function publicPartOf(key: ResolvedKey): PublicJwk;

/** Returns the `(data) => Promise<signature>` callback the SD-JWT library and jws.ts use. */
export function signWith(key: ResolvedKey): (data: string) => Promise<string>;

/** True if a Signer fault was recorded for this key during the current call. */
export function wasFaulted(key: ResolvedKey): boolean;

/** Maps any caught error to a Failure: `invalid_signature` for a Signer fault, otherwise `fallback`. */
export function signingFailure(error: unknown, fallback: FailureReason, key?: ResolvedKey): Failure;
```

`resolveSigningKey(value)` rules, in order:

1. Not a plain object: `undefined`.
2. `typeof value.sign === 'function'`:
   - `typeof value.d === 'string'`: `undefined` (Requirement 2.8).
   - Read `value.publicJwk` once. If `!isPublicJwk(publicJwk)`: `undefined` (Requirement 2.9).
   - Otherwise return `{ kind: 'signer', publicJwk: {kty, crv, x, y}, sign: (data) => sign.call(value, data), state: { faulted: false } }`. `sign` is read once. The wrapper passes exactly one argument.
3. Otherwise apply today's `isPrivateJwk` rule (non-empty string `d` and a valid public part): `{ kind: 'private', jwk }`, else `undefined`.

Each caller maps `undefined` to the reason it returns today (table above), so Requirements 2.8, 2.9 and 7.6 hold without new reasons. The local `isPrivateJwk` copies in `binding.ts`, `mandate.ts`, `person.ts` and `presentation.ts` are replaced by this function.

`signWith(key)`:

- `kind: 'private'`: `(data) => signEs256(data, key.jwk)`. No Signer code runs (Requirement 5.8).
- `kind: 'signer'`: 

```ts
async (data) => {
  let signature: unknown;
  try { signature = await key.sign(data); }           // sync throw and rejection both land here
  catch { key.state.faulted = true; throw new SignerFault(); }
  if (!isCanonicalEs256Signature(signature) ||
      !(await verifyEs256(data, signature, key.publicJwk))) {
    key.state.faulted = true; throw new SignerFault();
  }
  return signature;
}
```

`isCanonicalEs256Signature(value)`: `typeof value === 'string'`, matches `/^[A-Za-z0-9_-]+$/`, `base64url.decode` succeeds and yields exactly 64 bytes, and `base64url.encode(decoded) === value`. It never throws.

`signingFailure(error, fallback, key)` returns `fail('invalid_signature')` when `error instanceof SignerFault` or `key` is a faulted Signer, and `fail(fallback)` otherwise. The result is always the plain `{ ok: false, reason }` object from `reasons.ts#fail`. It carries no error, message or signature (Requirement 4.9).

### `jws.ts`

`signJws(key: SigningKey, payload, header)`:

- Resolve the key. For `undefined`, return `fail('invalid_jwk')` as today.
  - To keep today's behavior for `PrivateJwk` inputs exactly, a value that is not a Signer shape goes through the existing `importJWK` path untouched. The Signer shape is detected first (`typeof key.sign === 'function'`), so `d` plus `sign` and an invalid `publicJwk` return `invalid_jwk`.
- `private`: existing code (`importJWK`, `CompactSign`) unchanged.
- `signer`: 
  ```ts
  const protectedB64 = base64url.encode(utf8(JSON.stringify({ ...header, alg: 'ES256' })));
  const input = `${protectedB64}.${base64url.encode(payload)}`;
  try { return ok(`${input}.${await signWith(key)(input)}`); }
  catch (e) { return signingFailure(e, 'invalid_input', key); }
  ```
  The header is serialized as jose does (`JSON.stringify` of `{ ...header, alg }`), so Signer and PrivateJwk outputs share the same protected header bytes (Requirement 3.1).

`verifyJws` is unchanged.

### `sdjwt.ts`

- `IssueArgs.issuerKey` and `PresentArgs.keyBinding.key` become `ResolvedKey`.
- `makeSigner(key: ResolvedKey)` returns `signWith(key)`. `buildInstance` takes `ResolvedKey`s.
- `issueCredential` wraps the library call: `try { ... } catch (e) { if (wasFaulted(key)) throw new SignerFault(); throw e; }`. The callers' existing `catch` blocks then map it (see below). The return type `IssuedCredential` is unchanged, so `sdjwt.test.ts` and the chain fixtures that call `issueCredential` with a `PrivateJwk` need no change. `issueCredential` keeps accepting a `PrivateJwk` by resolving it internally when it is not already resolved.
- `presentCredential` returns `fail('invalid_signature')` instead of `fail('invalid_input')` when the failure came from a Signer fault.

### Signing functions

| Function | Key check order (unchanged) | Reason when key unusable | Fault mapping in existing `catch` |
|---|---|---|---|
| `issueBinding` | `expiresAt` instant, then key, then agent DID, expiry window | `invalid_did` | `signingFailure(e, 'invalid_did')` |
| `issueMandate` | key first, then agent DID, limits, expiry | `invalid_input` | `signingFailure(e, 'invalid_input')` |
| `issuePersonCredential` | key first, then owner DID, claims, expiry | `invalid_input` | `signingFailure(e, 'invalid_input')` |
| `signChallenge` | challenge shape, then key inside `signJws` | `invalid_jwk` | handled inside `signJws` |
| `createPresentation` | key first, then credential, claims, nonce, audience, clock | `invalid_input` | handled inside `presentCredential` |

The DID of the issuer comes from `publicPartOf(key)`, which covers both key kinds. The type of each key argument widens to `SigningKey` (`IssueBindingArgs.ownerKey`, `IssueMandateArgs.ownerKey`, `IssuePersonArgs.registryKey`, `CreatePresentationArgs.holderKey`, and the `ownerKey` of `signChallenge`). Validation happens before signing, so `sign` is never called when another check fails (Requirement 2.10). Each function signs exactly once.

### `proof.ts` (new): `signProofJwt`

```ts
export interface SignProofArgs { signer: SigningKey; audience: string; nonce: string }
export const signProofJwt: (args: SignProofArgs, ctx: { clock: Clock }) => Promise<Result<{ jwt: string }>>;
```

Wrapped in `guard`. Order of checks:

1. `args` and `ctx` are records and `ctx.clock` is a function, else `invalid_input`.
2. `audience` and `nonce` pass `isBoundedString(_, 1, 256)`, else `invalid_input`.
3. `now = ctx.clock()` passes `isInstant`, else `invalid_input`.
4. `resolveSigningKey(args.signer)` is defined, else `invalid_jwk` (same reason `signChallenge` uses for an unusable key; Requirement 6 does not name one).
5. `kid = jwkToDid(publicPartOf(key))`.
6. `signJws(key, utf8(JSON.stringify({ aud, nonce, iat: Math.floor(now / 1000) })), { typ: 'openid4vci-proof+jwt', kid })`.

The protected header is exactly `typ`, `kid`, `alg`, with no `jwk`, `x5c`, `jku` or `d`. The payload is exactly `aud`, `nonce`, `iat`. Steps 2 and 3 run before step 4, so a bad `audience` with a bad key returns `invalid_input`. `proof.ts` imports no network, no `apps/registry`, and no jose signing API.

### `testing/signers.ts` (new, test support only)

```ts
signerFromPrivateJwk(pair: KeyPair): Signer & { calls: string[] }
signerFromCryptoKey(): Promise<Signer & { calls: string[] }>        // generateKey non-extractable, publicJwk via exportKey
faultySigner(base: Signer, fault: SignerFaultSpec): Signer & { calls: string[] }
type SignerFaultSpec =
  | { kind: 'throw-sync'; value: unknown }
  | { kind: 'reject'; value: unknown }
  | { kind: 'non-string'; value: unknown }                 // undefined, null, number, object, Uint8Array
  | { kind: 'not-base64url' | 'padded' | 'empty' }
  | { kind: 'wrong-length'; bytes: number }                // any length except 64, including 0 and a DER signature
  | { kind: 'random-64' }
  | { kind: 'signed-other-data' }
  | { kind: 'bit-flip'; bit: number }
  | { kind: 'wrong-key'; key: KeyPair }
  | { kind: 'never-settles' };
```

`calls` records every argument list passed to `sign`, so tests can assert call count and arity. The fault descriptor is named `SignerFaultSpec` to avoid a clash with the internal `SignerFault` class. Test files import the helper from `./testing/signers.js`. Production code never imports it. `apps/registry` tests cannot import it (it is not part of the package API), so the Registry compatibility test builds its own small non-extractable-key Signer inline.

### Documentation

- `packages/seal/README.md`: public API section lists `Signer`, `SigningKey`, `signProofJwt` with one line each, and a "Signer contract" section covering the signing input, the signature format, and each failure reason (Requirements 1.5, 10.4).
- `docs/kiro-usage.md`: a `seal-signer-callback` section with the purpose (1 to 3 sentences), the note that Wallet Requirement 4 depends on it, and a statement that fast-check property tests cover the Signer rules (Requirement 10.1, 10.3). The Wallet requirement naming `seal-signer-callback` (10.2) is deferred until the wallet spec exists on `feat/wallet`.

## Data Models

No persistent data. The shapes added:

| Name | Shape | Notes |
|---|---|---|
| `Signer` | `{ publicJwk: PublicJwk; sign(data: string): Promise<string> }` | Exported type, declared only in `types.ts`. |
| `SigningKey` | `PrivateJwk \| Signer` | Exported type. |
| `ResolvedKey` | tagged union above | Internal. A new value per call, never stored at module level (Requirement 8.6). |
| Signing input | ASCII string `b64u(header) + "." + b64u(payload)` | For SD-JWT, the library builds it. For `signJws`, the Seal builds it. |
| Signer_Signature | unpadded base64url string of exactly 64 bytes, in canonical encoding | 86 characters. |
| Proof_JWT | header `{ typ: 'openid4vci-proof+jwt', kid: <did:jwk>, alg: 'ES256' }`, payload `{ aud, nonce, iat }` | `iat` in epoch seconds, rounded down. |

`FAILURE_REASONS` is unchanged (26 members, same order).


## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Reflection on redundancy: the per-function criteria 2.1 to 2.5 and 3.1, 3.2, 3.6 collapse into one equivalence property. Criteria 2.8, 2.9, 2.10, 3.3, 3.4 and 7.6 collapse into one "same result as PrivateJwk, and no `sign` call on a non-signature failure" property. Criteria 4.1 to 4.9 and 4.11 are split by fault origin (wrong key, malformed output, throw or reject) because each needs its own generator, and each includes the failure shape and call-count checks. Criteria 6.2 to 6.4, 6.9 and 9.9 merge into one proof-shape property.

### Property 1: Signer output equals PrivateJwk output in structure and verifies the same

*For any* valid inputs of `issueBinding`, `issueMandate`, `issuePersonCredential`, `signChallenge` or `createPresentation`, and any key pair, calling the function with a Signer (whose `publicJwk` is the public part of the key and whose `sign` signs with the same private key) and with the matching `PrivateJwk` and the same Clock SHALL both succeed. The two outputs SHALL have the same protected header members and values (with `alg` equal to `ES256`), the same claim names and values, and the same disclosure names and count, differing only in `jti`, disclosure salts and signature bytes. The Signer output SHALL be accepted by the matching verifier (`verifyBinding`, `verifyMandate`, `verifyPersonPresentation`, `verifyChallengeResponse`, `verifyPresentation`), its `iss` SHALL be the `did:jwk` of `publicJwk` (or `registryIssuer` for a Person_Credential when given), and its signature segment SHALL equal the string the Signer returned.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 3.1, 3.2, 3.6**

### Property 2: Same result as PrivateJwk for any inputs, and no `sign` call on other failures

*For any* inputs of a signing function (valid or invalid in expiry, limits, DID, claims, nonce, audience or shape), and any key pair, the call with a well-behaved Signer and the call with the matching `PrivateJwk` SHALL return the same `ok` and, when `ok` is `false`, the same `reason`. *For any* such call with `ok: false` and a `reason` other than `invalid_signature`, `sign` SHALL have been called zero times.

**Validates: Requirements 2.10, 3.3, 3.4, 8.8**

### Property 3: Unusable Signers fail with the PrivateJwk reason and never sign

*For any* signing function and any key argument that is neither a usable `PrivateJwk` nor a usable Signer (a Signer whose `publicJwk` is not a valid public JWK, an object with both a string `d` and a function `sign`, or arbitrary garbage), the function SHALL return the same `reason` it returns today for an unusable `PrivateJwk` (`invalid_did` for `issueBinding`, `invalid_jwk` for `signChallenge`, `invalid_input` for the others), SHALL NOT throw, and SHALL call `sign` zero times.

**Validates: Requirements 2.8, 2.9, 7.6**

### Property 4: `sign` is called once with exactly the signing input

*For any* valid inputs of a signing function called with a Signer, `sign` SHALL be called exactly once, with exactly one argument, and that argument SHALL equal the first two dot-separated segments of the produced JWS (the issuer JWT for credentials, the KB-JWT for presentations, the challenge JWS for challenges).

**Validates: Requirements 2.6, 2.7, 8.7**

### Property 5: A Signer that signs with the wrong key is rejected

*For any* signing function (including `signProofJwt`), valid inputs, and any Signer whose `sign` signs with a private key that does not match `publicJwk`, the result SHALL be exactly `{ ok: false, reason: 'invalid_signature' }` with no other own enumerable member, and `sign` SHALL have been called at most once.

**Validates: Requirements 4.7, 4.8, 4.9, 4.11, 6.8**

### Property 6: Malformed Signer output is rejected

*For any* signing function (including `signProofJwt`) and valid inputs, and any Signer whose `sign` resolves to a malformed value, the result SHALL be exactly `{ ok: false, reason: 'invalid_signature' }` and `sign` SHALL have been called at most once. The generated values SHALL cover: non-string values (`undefined`, `null`, numbers, objects, byte arrays), the empty string, strings containing characters outside the base64url alphabet, base64url strings with `=` padding, byte strings of any length other than 64 (including 0 and a DER-encoded ES256 signature), a random 64-byte string, a valid signature over data different from the signing input, and a valid signature with exactly one bit flipped.

**Validates: Requirements 4.3, 4.4, 4.5, 4.6, 4.8, 4.9, 4.11, 6.8**

### Property 7: A throwing or rejecting Signer fails closed

*For any* signing function (including `signProofJwt`) and valid inputs, and any Signer whose `sign` throws synchronously or returns a rejected promise with any value (`undefined`, `null`, primitives, `Error` instances, objects), the result SHALL be exactly `{ ok: false, reason: 'invalid_signature' }`, the thrown value SHALL NOT propagate, the result SHALL NOT contain the error, its message or any signature, and `sign` SHALL have been called exactly once.

**Validates: Requirements 4.1, 4.2, 4.9, 4.11, 6.8**

### Property 8: Chain verification is unaffected by how credentials were signed

*For any* generated chain (person presentation, binding, agent presentation) and any single broken link or valid chain, building every credential through Signers and building the same chain through `PrivateJwk`s SHALL give the same `verifyChain` `ok` and, when `ok` is `false`, the same `reason`.

**Validates: Requirements 3.5**

### Property 9: Proof JWT has exactly the OID4VCI shape

*For any* valid `audience` and `nonce` (1 to 256 characters), any valid Clock time, and any key pair used either as a Signer or as a `PrivateJwk`, `signProofJwt` SHALL return a compact JWS whose protected header has exactly the members `typ` (`openid4vci-proof+jwt`), `alg` (`ES256`) and `kid`, whose payload has exactly `aud`, `nonce` and `iat` (Clock time in seconds rounded down), and which has no `jwk`, `x5c`, `jku` or `d` header. `didToJwk(kid)` SHALL equal the public JWK of the key, and the header and payload SHALL be identical for both key kinds.

**Validates: Requirements 6.2, 6.3, 6.4, 6.9**

### Property 10: Registry accepts every Proof JWT the Seal produces

*For any* valid `audience`, `nonce`, Clock time and key pair, a Proof JWT produced by `signProofJwt` through a Signer SHALL be accepted by the Registry's `verifyProofJwt` with `issuer` equal to `audience` and `now` equal to the Clock time, and the returned `subject` SHALL equal `kid` and the returned `nonce` SHALL equal the input nonce. This property lives in the `apps/registry` test suite.

**Validates: Requirements 6.5**

### Property 11: Invalid proof arguments are rejected before signing

*For any* `signProofJwt` call whose `audience` or `nonce` is missing, not a string, empty or longer than 256 characters, or whose Clock returns a value that is not a non-negative safe integer, the result SHALL be `{ ok: false, reason: 'invalid_input' }`, `sign` SHALL be called zero times, and no JWT SHALL be returned.

**Validates: Requirements 6.6, 6.7**

### Property 12: No state is shared between calls

*For any* sequence of signing calls, each with a different Signer (different keys), every successful output SHALL verify under the public key of the Signer used for that call, and SHALL NOT verify under the public key of any other Signer in the sequence.

**Validates: Requirements 8.6**

## Error Handling

All failures return the existing `Result` shape. Nothing new is thrown to callers.

| Situation | Where detected | Result |
|---|---|---|
| Key is neither a usable PrivateJwk nor a usable Signer | `resolveSigningKey` returns `undefined` | Per-function reason today (`invalid_did`, `invalid_input`, `invalid_jwk`); `sign` not called |
| Signer has `d` and `sign`, or invalid `publicJwk` | `resolveSigningKey` | Same as above |
| Any other validation fails (expiry, limits, DID, input shape, 64 KiB) | Before signing, in each function or `guard` | Same reason as with a PrivateJwk; `sign` not called |
| `sign` throws synchronously | `signWith` try/catch | `invalid_signature` |
| `sign` rejects with any value | `signWith` try/catch | `invalid_signature` |
| `sign` resolves to a non-string, bad alphabet, padding, non-canonical encoding, or length other than 64 bytes | `isCanonicalEs256Signature` | `invalid_signature` |
| 64-byte signature does not verify against `publicJwk` (wrong key, wrong data, bit flip, random) | `verifyEs256` in `signWith` | `invalid_signature` |
| `sign` never settles | Not detected (ODQ-3) | Seal promise stays pending; the caller owns the timeout |
| `signProofJwt` argument or Clock invalid | Before key resolution | `invalid_input`; `sign` not called |
| `signProofJwt` key unusable | `resolveSigningKey` | `invalid_jwk` |
| Unexpected exception anywhere else | `guard` | `verification_error` (unchanged) |

Fault mapping details:

- `signWith` records `state.faulted = true` and throws `SignerFault`. `issueCredential` rethrows `SignerFault` if the flag is set, even when the sd-jwt library wrapped the original error. Callers' existing `catch` blocks use `signingFailure(error, fallback, key)`, so a Signer fault is never turned into `invalid_did` or `invalid_input`.
- The failure value is built by `fail(...)`, which returns only `ok` and `reason`. The caught error and signature are discarded.
- `sign` is called at most once per Signing_Function call. There is no retry (Requirement 4.11).
- The only value that crosses the Signer boundary is the signing string; the clock, nonce store and revocation list are never passed (Requirement 8.7).

## Testing Strategy

Property-based testing applies: the feature is pure logic over structured inputs (keys, claims, limits, signer outputs) with strong universal rules, and a Signer is an in-memory function, so 100 iterations cost little.

**Libraries and configuration**

- Vitest for unit tests, fast-check for properties (existing setup). Every property uses `RUNS` from `testing/config.ts` (100) or more.
- Properties live in `*.property.test.ts` next to the code. Each property is a single fast-check test and carries a tag comment in this form: `Feature: seal-signer-callback, Property N: <property text>`.
- Key pairs come from the existing `initKeyPool` / `arbKeyPair`. WebCrypto non-extractable keys are generated once per file in `beforeAll`.

**New and changed test files**

| File | Content |
|---|---|
| `packages/seal/src/testing/signers.ts` | `signerFromPrivateJwk`, `signerFromCryptoKey`, `faultySigner`, `SignerFaultSpec` generators (Requirement 9.10) |
| `packages/seal/src/signer.test.ts` | Examples for `resolveSigningKey`, `isCanonicalEs256Signature`, `signWith` edge cases |
| `packages/seal/src/signer.property.test.ts` | Properties 1 to 8, 11 and 12 (Requirement 9.2 to 9.7) |
| `packages/seal/src/proof.property.test.ts` | Property 9 (and Property 11 in the same file if preferred) |
| `packages/seal/src/proof.test.ts` | Examples: null args, key unusable gives `invalid_jwk`, no network code |
| `apps/registry/src/proof.signer.property.test.ts` | Property 10, with an inline non-extractable-key Signer |

No existing test file is modified, renamed or deleted (Requirements 5.7, 9.11).

**Unit and example tests (not properties)**

- The Signer type is declared only in `types.ts` and `index.ts` still exports every previous name (1.1 to 1.4, 1.6).
- `FAILURE_REASONS` still has the same 26 members in the same order (5.4).
- With a `PrivateJwk`, a Signer that fails the test when called is available and never called (5.8).
- A Signer returning a never-settling promise leaves the Seal promise pending after a short wait (4.10). The test uses a small real timer race, no fake timers.
- `signProofJwt(null, ctx)` returns `invalid_input` and does not throw (6.1, 6.11).
- A Signer plus oversized `claims` gives the same `invalid_input` as with a PrivateJwk (8.8).
- A DER-encoded signature (70 to 72 bytes) and a padded signature are rejected as concrete examples next to Property 6.
- The sd-jwt library calls the issuer signer once and the KB signer once. Property 4 asserts this on every run, so a library behavior change fails the build.

**Existing gates that keep running unchanged**

- `architecture.test.ts` (no `node:*`, `Buffer`, network or UI code; `subtle` only in `platform.ts`; jose signing APIs only in `jws.ts`; `index.ts` exports no internals). `signer.ts` and `proof.ts` follow these rules. `signer.ts` must not be listed in `index.ts`; the architecture test's internal-module check can be extended with `signer` in a new test file rather than editing the existing one.
- `browser-bundle.test.ts` (bundling `index.ts` for the browser).
- The 244 pre-existing tests in `packages/seal` and `apps/registry`.

**Traceability of requirements without properties**

Requirements 1.5, 1.7, 5.1 to 5.3, 5.5 to 5.7, 7.1 to 7.5, 7.7, 8.1 to 8.5, 9.x and 10.x are documentation, type-level, process, or architecture rules. They are covered by `typecheck`, the unchanged existing suites, the architecture and bundle tests, and review of `README.md` and `docs/kiro-usage.md`.

**Risks to confirm during implementation**

- sd-jwt-js may wrap errors thrown inside `signer`. The `faulted` flag covers this. A test with a throwing Signer through `issueBinding` and `createPresentation` confirms it (Property 7).
- sd-jwt-js may verify or inspect the signature string it receives. Property 1 covers acceptance by the Seal's verifiers.
- `guard` counts the 4-byte key name `sign` toward the 64 KiB limit. This only matters at the exact boundary and is the same behavior as `ctx.clock` today. If strict reading of Requirement 8.8 is wanted, skip function-valued keys in `validate.ts`; this design leaves `validate.ts` unchanged to protect Requirement 5.
