# Design Document: Seal

## Overview

The Seal (`packages/seal`) is a pure TypeScript library that issues and verifies the credentials of Trick or Trust: Person, Binding and Mandate credentials (SD-JWT VC), owner challenges, key-bound presentations, and the full chain Registry → owner → agent → mandate. It has no network code, no UI code and no LLM calls. Every verification returns a typed result and fails closed.

Design goals:

- **Deterministic.** Time comes from an injected `Clock`, randomness from a CSPRNG at the edge, state from an injected `NonceStore`. Same inputs and same state give deeply equal results (Requirements 1.7, 11.8).
- **No custom crypto.** SD-JWT VC is handled by `@sd-jwt/sd-jwt-vc`, and JWS/JWK handling by `jose`. The Seal only composes them and adds policy checks (expiry, revocation, limits, chain links, nonces).
- **Closed error model.** One `FailureReason` union, exactly one reason per failure, no thrown exceptions across the public API.
- **Functional core, imperative edges.** Policy logic is pure. The only side effects are the `NonceStore` calls and the CSPRNG, both behind small interfaces.

### Research findings

Package names and versions checked on npm on the day of writing:

| Package | Version | Use |
|---|---|---|
| `@sd-jwt/sd-jwt-vc` | 0.25.0 | `SDJwtVcInstance`: issue, present and verify SD-JWT VC, with KB-JWT support |
| `@sd-jwt/core` | 0.25.0 | Transitive dependency of the VC package; not imported directly unless needed |
| `@sd-jwt/types` | 0.19.0 | Types for `Signer`, `Verifier`, `Hasher`, `SaltGenerator`, `KbVerifier` |
| `jose` | 6.2.18 | `importJWK`, `exportJWK`, `CompactSign`, `compactVerify`, `calculateJwkThumbprint` |
| `vitest` | 5.1.1 | Test runner |
| `fast-check` | 4.10.3 | Property-based tests |

Pin exact versions in `package.json` at implementation time and re-check them then. `@sd-jwt/crypto-nodejs` (0.19.0) is not used: the Seal wraps `jose` for signing and `node:crypto` (`createHash('sha256')`, `randomBytes`) for the hasher, salts and nonces. `node:crypto` is a Node built-in, not a network client, so Requirement 1.2 and 1.3 hold.

Key points from the library API that shape the design:

- `SDJwtVcInstance` takes injected `signer`, `verifier`, `signAlg`, `hasher`, `hashAlg`, `saltGenerator`, `kbSigner`, `kbVerifier`, `kbSignAlg`. Everything is a function we supply, so we control which key verifies which JWT.
- `verify` resolves the issuer key through the injected `verifier` callback, so we resolve `did:jwk` ourselves, locally.
- The library reads its own wall clock for `exp`/`nbf` checks unless told otherwise. The Seal therefore treats its own `Clock` as authoritative: it parses claims and performs all time checks itself (and passes the Clock's instant to the library where an option exists). A source-scan test prevents `Date.now` in `src` (Requirement 1.6).
- Key binding is a `cnf.jwk` claim in the credential and a KB-JWT carrying `nonce`, `aud`, `iat` and `sd_hash`.

### Key design decisions

| Decision | Rationale |
|---|---|
| Single algorithm: ES256 on P-256 (`kty: EC`, `crv: P-256`) | Matches WebAuthn passkeys and keeps the JWK validator small. Other key types return `invalid_jwk`. |
| `Result<T>` union instead of exceptions | Requirements 9.13, 11.4 and 11.6 forbid propagating exceptions. |
| All public functions are `async` and wrapped by one `guard()` | `@sd-jwt/*` is async. A single wrapper converts any thrown error into `verification_error` (or `invalid_input` for oversized input). |
| Revocation list is an immutable value passed as an argument | Keeps verification pure. `undefined` or a structurally invalid list yields `revocation_unavailable`. |
| Nonce check order: validate everything, then `consume` last | Failed checks must leave the store unchanged (7.6-7.9, 8.4-8.9). Consume is the final step before success. |
| Failure precedence encoded as one ordered array per credential kind | A single `firstFailure(checks, order)` helper implements 3.15, 4.12 and 6.7 consistently. |
| Revocation of a binding cascades through the chain, not through list expansion | The chain verifier checks the binding id before the mandate, so a revoked binding fails with `revoked` (10.3). |

## Architecture

```mermaid
flowchart TD
  subgraph Callers[Apps and Guard - edges]
    W[Wallet]
    R[Registry]
    G[Gatekeeper]
    GU[Guard]
  end
  subgraph Seal[packages/seal]
    API[index.ts public API]
    GRD[guard.ts error boundary]
    CH[chain.ts]
    PR[presentation.ts]
    CR[credentials: person / binding / mandate]
    CHL[challenge.ts]
    LIM[limits.ts pure]
    REV[revocation.ts pure]
    DID[did.ts pure]
    VAL[validate.ts pure]
    SDJ[sdjwt.ts adapter]
    T[types.ts]
  end
  LIBS[(@sd-jwt/sd-jwt-vc, jose, node:crypto)]
  W --> API
  R --> API
  G --> API
  GU --> API
  API --> GRD --> CH
  GRD --> CHL
  GRD --> CR
  GRD --> PR
  CH --> CR
  CH --> PR
  CH --> LIM
  CH --> REV
  CR --> SDJ
  PR --> SDJ
  CHL --> SDJ
  SDJ --> LIBS
  CR --> DID
  CR --> VAL
  CH & CR & PR & CHL & LIM & REV & DID & VAL & SDJ --> T
```

Layers:

1. **Pure core:** `did.ts`, `limits.ts`, `revocation.ts`, `validate.ts`, `precedence.ts`. No I/O, no async, no library calls except `jose` base64url helpers. These carry most of the property tests.
2. **Crypto adapter:** `sdjwt.ts` is the only module importing `@sd-jwt/*`, and `jws.ts` the only one importing `jose` signing APIs. It builds `SDJwtVcInstance` objects from injected key material and returns plain data.
3. **Orchestration:** `person.ts`, `binding.ts`, `mandate.ts`, `presentation.ts`, `challenge.ts`, `chain.ts` combine the above with `Clock`, `NonceStore` and `RevocationList`.
4. **Boundary:** `guard.ts` wraps every exported function: size check (64 KiB), input shape check, try/catch.

### Chain verification sequence

```mermaid
sequenceDiagram
  participant GK as Gatekeeper
  participant S as verifyChain
  participant NS as NonceStore
  GK->>S: personPresentation, binding, agentPresentation, registryKey, action, revocations, nonce, aud
  S->>S: size and shape check (invalid_input)
  S->>S: verify person presentation (sig, issuer, exp, revocation)
  S->>S: verify binding (sig vs issuer did, exp, revocation)
  S->>S: link check person.sub == binding.iss
  S->>S: verify mandate sig, exp, revocation
  S->>S: link checks (sub, cnf, iss)
  S->>S: KB-JWT signature vs mandate cnf, aud, nonce, iat
  S->>S: authorize(action, limits)
  S->>NS: consume(nonce)  (last step)
  NS-->>S: ok / already used / unavailable
  S-->>GK: ok(claims, limits) or fail(reason)
```

The nonce is consumed only after every other check passes (Requirement 8.10), so every earlier failure leaves the store untouched.

## Components and Interfaces

### Module layout

```
packages/seal/
  package.json            pnpm package, "type": "module", Node >=22, strict TS
  tsconfig.json           strict, noUncheckedIndexedAccess, noEmitOnError
  vitest.config.ts
  README.md               public API table (Requirement 13.3)
  src/
    index.ts              the only public entry point; re-exports below
    types.ts              ALL shared types (Requirement 1.5)
    reasons.ts            FAILURE_REASONS const array + isFailureReason
    guard.ts              guard(): size check + try/catch -> Result
    precedence.ts         firstFailure(ordered checks)
    validate.ts           pure shape checks (strings, ints, instants, size)
    did.ts                jwkToDid, didToJwk, isPublicJwk
    revocation.ts         emptyRevocationList, revoke, isRevoked, serialize, parse
    limits.ts             authorize(request, limits)
    nonce-store.ts        InMemoryNonceStore
    sdjwt.ts              adapter over @sd-jwt/sd-jwt-vc (issue, present, verify)
    jws.ts                adapter over jose (sign, verify, importJWK)
    person.ts             issuePersonCredential, createPersonPresentation, verifyPersonPresentation
    binding.ts            issueBinding, verifyBinding
    mandate.ts            issueMandate, verifyMandate
    presentation.ts       createPresentation, verifyPresentation (KB-JWT)
    challenge.ts          createChallenge, signChallenge, verifyChallengeResponse
    chain.ts              verifyChain
    *.test.ts             unit tests, next to each module
    *.property.test.ts    fast-check tests, next to each module
```

Each `*.ts` module above has a sibling `*.test.ts`. Modules with security properties also have a `*.property.test.ts`.

### Shared types (`src/types.ts`)

```ts
// ---- primitives ----
export type Iso = string;                 // not used for wire; see Instant
export type Instant = number;             // epoch milliseconds, integer
export type Seconds = number;             // epoch seconds, integer (JWT NumericDate)
export type Did = `did:jwk:${string}`;

export interface PublicJwk { kty: 'EC'; crv: 'P-256'; x: string; y: string; kid?: string; alg?: 'ES256'; use?: 'sig' }
export interface PrivateJwk extends PublicJwk { d: string }

// ---- injected dependencies ----
export type Clock = () => Instant;

export interface NonceStore {
  /** Atomically records the nonce. Resolves 'consumed' if new, 'already_used' if present. Rejects if unavailable. */
  consume(nonce: string): Promise<'consumed' | 'already_used'>;
}

export interface RevocationList { readonly ids: readonly string[] }   // sorted, unique

export interface SealContext {
  clock: Clock;
  nonceStore: NonceStore;
}

// ---- failure model (Requirement 11) ----
export const FAILURE_REASONS = [
  'invalid_input','invalid_did','invalid_jwk','invalid_expiry','invalid_limits',
  'invalid_signature','untrusted_issuer','expired','revoked','revocation_unavailable',
  'store_unavailable','nonce_mismatch','challenge_mismatch','nonce_reused',
  'key_binding_missing','key_binding_mismatch','audience_mismatch','claim_not_found',
  'chain_broken','action_not_allowed','counterparty_not_allowed','duration_exceeded',
  'outside_date_range','invalid_revocation_list','invalid_identifier','verification_error',
] as const;
export type FailureReason = typeof FAILURE_REASONS[number];

export type Failure = { readonly ok: false; readonly reason: FailureReason };
export type Success<T> = { readonly ok: true; readonly value: T };
export type Result<T> = Success<T> | Failure;
export type VerificationResult<T> = Result<T>;

// ---- credentials ----
export interface MandateLimits {
  action: string;                // 1..256 chars
  counterparty: string;          // 1..256 chars
  maxDurationMinutes: number;    // integer 1..1440
  notBefore: Instant;
  notAfter: Instant;
}
export interface ActionRequest {
  action: string; counterparty: string; start: Instant; durationMinutes: number;
}
export interface Challenge { nonce: string; audience: string; purpose: string; expiresAt: Instant }
export interface ChallengeResponse { jws: string }

export type CredentialKind = 'person' | 'binding' | 'mandate';
export interface CredentialClaims {          // common JWT claims after verification
  id: string; iss: string; sub: Did; exp: Seconds; iat: Seconds; cnf?: { jwk: PublicJwk };
}
export interface BindingClaims extends CredentialClaims { cnf: { jwk: PublicJwk } }
export interface MandateClaims extends BindingClaims { limits: MandateLimits }

export interface ChainSuccess { ownerClaims: Record<string, unknown>; limits: MandateLimits }
export type ChainResult = Result<ChainSuccess>;
```

The `Iso` alias is dropped at implementation time if unused. All time inputs use epoch milliseconds in the API and are converted to NumericDate seconds only inside `sdjwt.ts`. Conversion rounds expiry and instants down to whole seconds on write, and the property generators use whole-second values for credential expiry to keep round trips exact.

### Public API (`src/index.ts`)

All functions return `Result<…>` and never throw (Requirement 11.4, 11.6). Functions marked *pure* are synchronous.

```ts
// did.ts (pure)
jwkToDid(jwk: unknown): Result<Did>                    // invalid_jwk
didToJwk(did: unknown): Result<PublicJwk>              // invalid_did

// person.ts
issuePersonCredential(args: {
  registryKey: PrivateJwk; ownerDid: string; claims: { name: string } & Record<string, unknown>;
  expiresAt: Instant;
}, ctx: Pick<SealContext,'clock'>): Promise<Result<{ credential: string; id: string }>>
//  invalid_expiry | invalid_input
createPersonPresentation(args: { credential: string }): Promise<Result<{ presentation: string }>>
//  invalid_input
verifyPersonPresentation(args: {
  presentation: string; registryKey: PublicJwk; registryIssuer: string; revocations: RevocationList | undefined;
}, ctx: Pick<SealContext,'clock'>): Promise<Result<{ claims: CredentialClaims; disclosed: Record<string, unknown> }>>
//  invalid_input | invalid_signature | untrusted_issuer | expired | revocation_unavailable | revoked

// binding.ts
issueBinding(args: { ownerKey: PrivateJwk; agentDid: string; expiresAt: Instant },
  ctx: Pick<SealContext,'clock'>): Promise<Result<{ credential: string; id: string }>>
//  invalid_did | invalid_expiry
verifyBinding(args: { credential: string; revocations: RevocationList | undefined },
  ctx: Pick<SealContext,'clock'>): Promise<Result<BindingClaims>>
//  invalid_input | invalid_signature | expired | revocation_unavailable | revoked

// mandate.ts
issueMandate(args: { ownerKey: PrivateJwk; agentDid: string; limits: MandateLimits; expiresAt: Instant },
  ctx: Pick<SealContext,'clock'>): Promise<Result<{ credential: string; id: string }>>
//  invalid_did | invalid_limits
verifyMandate(args: { credential: string; revocations: RevocationList | undefined },
  ctx: Pick<SealContext,'clock'>): Promise<Result<MandateClaims>>
//  invalid_input | invalid_signature | expired | revocation_unavailable | revoked

// limits.ts (pure, no clock, no state)
authorize(request: unknown, limits: unknown): Result<MandateLimits>
//  invalid_input | action_not_allowed | counterparty_not_allowed | duration_exceeded | outside_date_range

// challenge.ts
createChallenge(args: { audience: string; purpose: string; lifetimeSeconds: number },
  ctx: Pick<SealContext,'clock'>): Result<Challenge>
//  invalid_expiry | invalid_input
signChallenge(args: { ownerKey: PrivateJwk; challenge: Challenge }): Promise<Result<ChallengeResponse>>
//  invalid_input
verifyChallengeResponse(args: { response: ChallengeResponse; challenge: Challenge; ownerKey: PublicJwk },
  ctx: SealContext): Promise<Result<{ nonce: string }>>
//  invalid_input | invalid_signature | expired | nonce_mismatch | challenge_mismatch | nonce_reused | store_unavailable

// presentation.ts
createPresentation(args: {
  holderKey: PrivateJwk; credential: string; claims: readonly string[]; nonce: string; audience: string;
}, ctx: Pick<SealContext,'clock'>): Promise<Result<{ presentation: string }>>
//  invalid_input | claim_not_found
verifyPresentation(args: {
  presentation: string; expectedAudience: string; expectedNonce: string; revocations: RevocationList | undefined;
}, ctx: SealContext): Promise<Result<{ claims: Record<string, unknown> }>>
//  invalid_input | invalid_signature | expired | revocation_unavailable | revoked | key_binding_missing |
//  key_binding_mismatch | audience_mismatch | nonce_mismatch | nonce_reused | store_unavailable

// chain.ts
verifyChain(args: {
  personPresentation: string; binding: string; agentPresentation: string;
  registryKey: PublicJwk; registryIssuer: string;
  action: ActionRequest; revocations: RevocationList | undefined;
  expectedAudience: string; expectedNonce: string;
}, ctx: SealContext): Promise<ChainResult>
//  any reason in the verification subset; chain_broken; verification_error

// revocation.ts (pure)
emptyRevocationList(): RevocationList
revoke(list: RevocationList, id: unknown): Result<RevocationList>      // invalid_identifier
isRevoked(list: RevocationList, id: string): boolean
serializeRevocationList(list: RevocationList): string
parseRevocationList(text: unknown): Result<RevocationList>             // invalid_revocation_list

// nonce-store.ts
class InMemoryNonceStore implements NonceStore
```

`verifyChain` does not return `Date`, keys or raw credential strings in any failure. A README table in `packages/seal/README.md` lists each function, its input and return types and its possible failure reasons (Requirement 13.3). A test compares the export list of `index.ts` with the README to prevent drift.

### Internal behaviours worth fixing now

**Guard (`guard.ts`).** `guard(fn)` rejects any string input over 64 KiB and any `null`/`undefined` required argument with `invalid_input` before calling `fn`. It catches every exception and returns `verification_error`. Domain code that knows a more specific cause (a throwing `NonceStore` becomes `store_unavailable`, an unreadable revocation input becomes `revocation_unavailable`) catches it locally first.

**Failure precedence (`precedence.ts`).** Each verifier computes its checks as an ordered list of `[reason, () => boolean]` pairs and returns the first that fails. Orders:

- Person presentation: `invalid_input, invalid_signature, untrusted_issuer, expired, revocation_unavailable, revoked`.
- Binding and mandate: `invalid_input, invalid_signature, expired, revocation_unavailable, revoked`.
- Limits: `invalid_input, action_not_allowed, counterparty_not_allowed, duration_exceeded, outside_date_range`.

Checks are cheap boolean evaluations over already-parsed data. Signature verification runs once, up front, and its outcome is a boolean fed into the list, so ordering never depends on evaluation cost.

**Presentation verification order.** parse → KB-JWT present → KB signature vs `cnf.jwk` → audience → nonce equals expected → `iat` window (−300 s, +60 s) → issuer signature, expiry, revocation → `nonceStore.consume`. `consume` returning `already_used` maps to `nonce_reused`, a rejection maps to `store_unavailable`.

**Challenge verification order.** signature → expiry (`now >= expiresAt`) → nonce equals challenge nonce → audience and purpose → `consume`. The nonce is compared against the challenge held by the verifier, never taken from the response alone.

**Chain checks (Requirement 9).** Links: `person.sub == binding.iss`; `binding.sub == mandate.sub`; `binding.cnf.jwk == mandate.cnf.jwk == didToJwk(binding.sub)`; `mandate.iss == binding.iss`; agent presentation KB key equals `mandate.cnf.jwk`. JWK equality compares `kty, crv, x, y` only. Each stage runs only if the stage it depends on passed (Requirement 9.8).

**Binding signature key.** `verifyBinding` and `verifyMandate` resolve the issuer key with `didToJwk(iss)`. Trust in the owner comes from the person link in `verifyChain`, not from the registry key.

**`NonceStore` contract.** `consume` must be atomic. `InMemoryNonceStore` uses a `Set` and is atomic in a single-threaded event loop. Production stores (Gatekeeper) must provide an atomic equivalent (for example `INSERT … ON CONFLICT DO NOTHING`). This is documented in the README.

## Data Models

### Credential payloads (SD-JWT VC)

| Credential | `vct` | `iss` | `sub` | `exp` | `cnf` | Selectively disclosable | Other claims |
|---|---|---|---|---|---|---|---|
| Person | `urn:trickortrust:person:1` | Registry issuer id | Owner `did:jwk` | yes | none | `name` and any extra claim supplied | `jti` (id), `iat` |
| Binding | `urn:trickortrust:binding:1` | Owner `did:jwk` | Agent `did:jwk` | yes (≤ 30 d) | `{ jwk: agentPublicJwk }` | none | `jti`, `iat` |
| Mandate | `urn:trickortrust:mandate:1` | Owner `did:jwk` | Agent `did:jwk` | yes | `{ jwk: agentPublicJwk }` | none | `jti`, `iat`, `limits` (`action`, `counterparty`, `maxDurationMinutes`, `notBefore`, `notAfter`) |

Credential ids (`jti`) are 128-bit random values encoded as base64url, so two credentials from the same key collide with negligible probability. The issuer also rejects a locally repeated id in a loop of at most 3 attempts, which makes uniqueness within one `Seal` process deterministic.

The mandate limits are stored as plain claims (not selectively disclosable) because the Gatekeeper must always see them.

### Presentations

- **Person presentation:** the person credential with only the `name` disclosure and no KB-JWT (`…~<name disclosure>~`).
- **Agent presentation:** the mandate credential with requested disclosures and a KB-JWT `{ typ: 'kb+jwt', alg: 'ES256' }` with payload `{ iat, aud, nonce, sd_hash }`, signed by the agent key.

### Challenge and response

```ts
Challenge: { nonce: base64url(>=16 random bytes), audience, purpose, expiresAt: Instant }
ChallengeResponse.jws = compact JWS, protected header { alg: 'ES256', typ: 'ttt-challenge+jws' },
  payload { nonce, aud, purpose }
```

### Revocation list

In memory: `{ ids: string[] }`, sorted ascending and unique so that equality is structural. Serialized form: `{"v":1,"ids":["…"]}` (JSON). Identifiers are strings of 1 to 256 characters.

### Did_Jwk

`did:jwk:` + base64url(JSON.stringify(publicJwk)), where the JWK contains the canonical member set `{ crv, kty, x, y }` in lexicographic order. Conversion back parses the JSON and validates it with `isPublicJwk`. Encoded strings over 4096 characters are rejected.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Reflection step: the prework identified testable criteria across all 13 requirements. Redundant items were merged: expiry (4.7, 5.8, 12.2), revocation (4.8, 5.9, 10.8, 12.3), nonce reuse (7.11, 8.7, 12.4), cnf mismatch (4.11, 5.12, 9.4 to 9.7, 12.8), and determinism (1.7, 11.8) each became one property. Per-limit denial reasons (6.2 to 6.5, 6.7 to 6.9, 12.5) were folded into the authorization property and a precedence property. Requirements 1.1 to 1.6, 1.8, 1.9, 9.14 and 13 are configuration or documentation checks and appear under the Testing Strategy, not as properties.

### Property 1: Did_Jwk round trip

For any valid public P-256 JWK, `didToJwk(jwkToDid(jwk))` succeeds and returns a JWK whose members and values equal the original (the canonical `kty, crv, x, y` set).

**Validates: Requirements 2.1, 2.2, 2.3, 12.6**

### Property 2: Malformed keys and identifiers are rejected with the specific reason

For any string that is not a well-formed Did_Jwk (empty, missing prefix, invalid base64url, not a JSON object, longer than 4096 characters, or encoding a JWK with private members), `didToJwk` returns `invalid_did`. For any input that is not a valid public JWK (missing `kty`, missing public members, or containing `d`), `jwkToDid` returns `invalid_jwk`. For any issuance call given a malformed agent or owner Did_Jwk, the issuer returns `invalid_did` and no credential.

**Validates: Requirements 2.4, 2.5, 2.6, 4.4, 5.7**

### Property 3: Person credential issuance validates expiry and assigns unique ids

For any expiry not later than the Clock time, `issuePersonCredential` returns `invalid_expiry`. For any set of N credentials issued with the same Registry key, all identifiers are distinct.

**Validates: Requirements 3.2, 3.5**

### Property 4: Selective disclosure reveals only what was chosen

For any person credential claims set containing a name, `createPersonPresentation` yields a presentation that discloses exactly the `name` claim and carries no KB-JWT. For any credential and any subset of its claim names, `createPresentation` and its verification expose exactly that subset, and the result contains none of the omitted claims. A presentation with no disclosures does not contain the name value.

**Validates: Requirements 3.4, 3.6, 8.1, 8.12**

### Property 5: Failure reason follows the fixed precedence

For any credential that has a generated subset of faults (invalid input, bad signature, untrusted issuer, expired, revocation unavailable, revoked), verification returns exactly one failure whose reason is the earliest applicable one in the order defined for that credential kind. For any Action_Request violating a generated subset of limits, `authorize` returns the first violated constraint in the order `invalid_input, action_not_allowed, counterparty_not_allowed, duration_exceeded, outside_date_range`.

**Validates: Requirements 3.15, 4.12, 6.7**

### Property 6: Binding issuance records the right fields and enforces the 30-day cap

For any owner key, agent key and expiry with Clock time < expiry ≤ Clock time + 2,592,000 s, the issued Binding_Credential has `iss` equal to the owner Did_Jwk, `sub` equal to the agent Did_Jwk, the requested expiry, and `cnf.jwk` equal to the agent public JWK. For any expiry ≤ Clock time or > Clock time + 2,592,000 s, issuance returns `invalid_expiry` and no credential.

**Validates: Requirements 4.1, 4.2, 4.3**

### Property 7: Mandate issuance validates limits and records them

For any valid limits and expiry (duration integer in 1..1440, `notAfter > notBefore`, action and counterparty 1 to 256 characters, Clock < expiry ≤ `notAfter`), the issued Mandate_Credential records all limits, the agent Did_Jwk, `cnf.jwk` equal to the agent key, and a unique id. For any limits or expiry violating one of those rules, issuance returns `invalid_limits` and no credential.

**Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5, 5.6**

### Property 8: Authorization holds if and only if every limit holds

For any Action_Request and Mandate_Limits (including values exactly 1 minute or 1 millisecond beyond each limit, and values exactly on each boundary), `authorize` returns authorized if and only if action and counterparty match exactly, duration is an integer ≥ 1 and ≤ the maximum, and start and start + duration lie within `[notBefore, notAfter]` inclusive. When it denies, it returns the reason of the first violated constraint. It reads no clock or state.

**Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.8, 6.9, 12.5**

### Property 9: Challenge creation

For any valid audience, purpose and lifetime in 1..300 s, `createChallenge` returns a Challenge whose nonce decodes to at least 16 bytes, whose expiry equals Clock time + lifetime, and whose nonce differs from every other nonce created in the same run. For any lifetime outside 1..300 or non-integer, it returns `invalid_expiry`. For any empty or over-256-character audience or purpose, it returns `invalid_input`.

**Validates: Requirements 7.1, 7.2, 7.3**

### Property 10: Challenge response signing round trip and tamper detection

For any owner key and Challenge, signing and verifying with the matching owner public key before expiry succeeds and records the nonce. For any signed response in which exactly one of the signature, nonce, audience or purpose is altered, verification fails with `invalid_signature`, `nonce_mismatch` or `challenge_mismatch`. For any response verified at or after the Challenge expiry, the result is `expired`. In every failure case the Nonce_Store is unchanged.

**Validates: Requirements 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10, 12.7**

### Property 11: A nonce is single-use

For any Challenge_Response or Presentation that verified successfully, a second verification with the same nonce and the same store returns `nonce_reused`, even when the nonce has not expired.

**Validates: Requirements 7.11, 8.7, 12.4**

### Property 12: Failed presentation checks never consume the nonce

For any Presentation that fails with `key_binding_missing`, `key_binding_mismatch`, `audience_mismatch`, `nonce_mismatch` or `expired` (KB-JWT `iat` more than 300 s before or 60 s after the verification time), the Nonce_Store is unchanged and the same nonce still verifies a corrected Presentation. A successful verification records the nonce exactly once.

**Validates: Requirements 8.4, 8.5, 8.6, 8.8, 8.9, 8.10**

### Property 13: Key binding rejects any other signer

For any Binding_Credential or Mandate_Credential and any KB-JWT signed by a key other than the credential's `cnf.jwk`, presentation verification returns `key_binding_mismatch`, and no authorization or claims are returned.

**Validates: Requirements 8.3, 8.4, 12.1**

### Property 14: Expired credentials are always rejected

For any Binding_Credential or Mandate_Credential and any Clock time from the exact expiry instant to 365 days after it, verification returns `expired`.

**Validates: Requirements 3.12, 4.7, 5.8, 12.2**

### Property 15: Revoked credentials are always rejected

For any Person, Binding or Mandate credential whose id is in the Revocation_List and any Clock time before its expiry, verification returns `revoked`. For any Mandate_Credential issued by the owner of a revoked Binding_Credential with the same agent subject, chain verification returns `revoked`.

**Validates: Requirements 3.13, 4.8, 5.9, 10.3, 10.8, 12.3**

### Property 16: Broken links yield chain_broken

For any Binding_Credential or Mandate_Credential whose `cnf.jwk` differs from the public JWK encoded in its subject Did_Jwk, chain verification returns `chain_broken`. For any chain in which exactly one of these links is altered (person subject vs binding issuer, binding subject vs mandate subject, binding `cnf` vs mandate `cnf`, mandate issuer vs binding issuer), chain verification returns `chain_broken`.

**Validates: Requirements 4.11, 5.12, 9.3, 9.4, 9.5, 9.6, 9.7, 12.8**

### Property 17: Valid chains succeed and expose only disclosed owner claims

For any well-formed chain (generated owner, agent, claims, limits, and an in-limits Action_Request), `verifyChain` succeeds and returns the Owner claims disclosed in the Person_Presentation and no others, together with the matched limits. For any Action_Request outside the limits, it fails with the Requirement 6 reason and the failure carries no claims.

**Validates: Requirements 9.1, 9.2, 9.9, 9.10, 9.11**

### Property 18: A failing credential stops dependent checks

For any chain with a fault in one credential, `verifyChain` returns that check's reason, and no dependent later check runs (observable by an untouched Nonce_Store and an unread Revocation_List for later stages).

**Validates: Requirements 9.8**

### Property 19: Revocation list operations

For any Revocation_List and valid identifier, `revoke` returns a new list containing the identifier and every old identifier, and leaves the input list unchanged. For any list and identifier, `revoke(revoke(l, id), id)` equals `revoke(l, id)`. For any empty or over-256-character identifier, `revoke` returns `invalid_identifier` and leaves the list unchanged.

**Validates: Requirements 10.1, 10.2, 10.7**

### Property 20: Revocation list serialization round trip

For any Revocation_List, including the empty list and lists of up to 1,000 entries, `parseRevocationList(serializeRevocationList(l))` equals `l`. For any text that is not parseable, has the wrong structure, or contains an identifier that is not a 1 to 256 character string, parsing returns `invalid_revocation_list`.

**Validates: Requirements 10.4, 10.5, 10.6, 12.6**

### Property 21: Closed failure set, fail closed, never throws

For any input to any public function, including `null`, `undefined`, wrong types, malformed strings, and strings over 64 KiB, the function returns without throwing, and every failure carries a `reason` that is a member of the 26-value `FAILURE_REASONS` set. For any such input that is null, undefined, malformed or oversized, the reason is `invalid_input`.

**Validates: Requirements 9.12, 11.1, 11.2, 11.3, 11.6, 12.9**

### Property 22: Verification is deterministic

For any inputs, Clock value, Revocation_List and Nonce_Store state (cloned for each call), two calls to a verification function return deeply equal results, including the failure reason.

**Validates: Requirements 1.7, 11.8**

### Property 23: Failures leak no secrets

For any failure result of any public function given inputs containing private keys, claim values and nonces, the JSON serialization of the result contains no private key member, no claim value that was not disclosed, and no nonce belonging to another session.

**Validates: Requirements 11.7**

## Error Handling

All errors are values. The closed set below is defined once in `reasons.ts` and typed in `types.ts`.

| Reason | Raised when |
|---|---|
| `invalid_input` | Null, missing, wrong-type, unparseable or over-64 KiB input; missing credential claims |
| `invalid_did` / `invalid_jwk` | Malformed `did:jwk` / not a valid public P-256 JWK |
| `invalid_expiry` | Expiry not in the allowed window; challenge lifetime outside 1..300 s |
| `invalid_limits` | Mandate limits or expiry violate Requirement 5.3 to 5.6 |
| `invalid_signature` | JWS or issuer signature does not verify |
| `untrusted_issuer` | Person credential issuer is not the trusted Registry |
| `expired` | Credential, challenge or KB-JWT `iat` outside its window |
| `revoked` | Credential id in the Revocation_List |
| `revocation_unavailable` | Revocation_List missing, unreadable or structurally invalid at verification |
| `store_unavailable` | `NonceStore.consume` rejects |
| `nonce_mismatch` / `challenge_mismatch` / `nonce_reused` | Nonce differs, audience or purpose differs, nonce already consumed |
| `key_binding_missing` / `key_binding_mismatch` / `audience_mismatch` | KB-JWT absent, signed by the wrong key, wrong audience |
| `claim_not_found` | A requested claim is not in the credential |
| `chain_broken` | Any link of the chain does not match |
| `action_not_allowed` / `counterparty_not_allowed` / `duration_exceeded` / `outside_date_range` | Action_Request violates Mandate_Limits |
| `invalid_revocation_list` / `invalid_identifier` | Bad serialized list / bad revocation id |
| `verification_error` | Unexpected exception from a dependency or from the Seal itself |

Rules:

1. Every public function is wrapped by `guard()`, which enforces the 64 KiB input limit and converts exceptions to `verification_error`. It never rethrows.
2. A rejecting `NonceStore` becomes `store_unavailable`; a throwing `Clock` becomes `verification_error`. In both cases no nonce is consumed, because `consume` is the last step.
3. Failure results are `{ ok: false, reason }` only. There is no detail field, so no private key, undisclosed claim or foreign nonce can appear (Requirement 11.7). Diagnostic detail goes to the caller's own logs, outside the Seal.
4. Issuance functions return no partial credential on failure.
5. If a precedence rule applies, `firstFailure` returns exactly one reason.

## Testing Strategy

PBT applies to the Seal: it consists of pure functions and deterministic verification over large input spaces (keys, claims, instants, limits, strings). The I/O boundary is small (an injected store and clock) and is mocked.

### Tooling and configuration

- **Vitest** (`vitest --run`) for all tests. **fast-check** for property tests. Test files sit next to the code: `*.test.ts` for unit tests, `*.property.test.ts` for property tests.
- Every property test uses `fc.assert(fc.property(...), { numRuns: 100 })` or higher, so a failure reports the shrunk counterexample and seed (Requirement 12.10). A shared `testConfig.ts` exports `RUNS = 100` and the base parameters.
- Each property test carries a comment tag in this format: `// Feature: seal, Property N: <property text>`. Each property is implemented by a single property test.
- Tests for Properties 12, 13 and 14 use real ES256 signatures. Key generation is the slow part, so the arbitraries draw from a pre-generated pool of key pairs created once per test file in `beforeAll`, and generate everything else (claims, instants, offsets) freshly.
- Time arbitraries use whole seconds for credential expiry, and millisecond offsets (including +/−1 ms) around boundaries for limits.

### Generators (`src/testing/arbitraries.ts`)

`arbKeyPair`, `arbPublicJwk`, `arbMalformedDid`, `arbClaims`, `arbLimits`, `arbActionRequest(limits)` (with boundary and ±1 unit variants), `arbRevocationList` (0 to 1,000 ids), `arbChain` (returns a valid chain plus a `breakLink(n)` mutation), `arbGarbage` (null, numbers, objects, huge strings). Test doubles: `FakeClock`, `ThrowingNonceStore`, `SpyNonceStore` (records calls).

### Property test mapping

| Property | File | Technique |
|---|---|---|
| 1, 2 | `did.property.test.ts` | Round trip; error-condition generators |
| 3, 4 | `person.property.test.ts`, `presentation.property.test.ts` | Invariants over claims subsets |
| 5, 8 | `precedence.property.test.ts`, `limits.property.test.ts` | Model-based: independent reference predicate |
| 6, 7 | `binding.property.test.ts`, `mandate.property.test.ts` | Boundary-focused generators |
| 9, 10, 11 | `challenge.property.test.ts` | Round trip, tamper, replay |
| 12, 13 | `presentation.property.test.ts` | Spy store, wrong-key signer |
| 14, 15, 16, 17, 18 | `chain.property.test.ts` | Valid chain plus single-fault mutations |
| 19, 20 | `revocation.property.test.ts` | Idempotence, immutability, round trip |
| 21, 22, 23 | `guard.property.test.ts` | Arbitrary garbage in, closed set out; deep-equal on repeat; serialization scan |

### Unit and smoke tests (example-based)

- Person, binding and mandate issue/verify examples with fixed keys (3.1, 3.3, 4.9, 5.11, 8.5).
- Throwing `Clock`, `NonceStore` and revocation source (4.10, 7.12, 8.11, 9.13, 10.9, 11.4, 11.5): the result is the expected reason and the store is unchanged.
- `InMemoryNonceStore`: first `consume` returns `consumed`, second `already_used` (7.13).
- **Architecture smoke test** (`architecture.test.ts`): reads `package.json` and scans `src/**/*.ts` (excluding tests) to assert no network, UI or LLM dependencies or imports, no `fetch(`, `Date.now`, `new Date()` without arguments, or `Math.random` (1.2, 1.3, 1.6, 9.14), and that `@sd-jwt/*` and `jose` are used (1.4).
- **Types smoke test:** greps that no type named in `types.ts` is declared elsewhere (1.5). `pnpm tsc --noEmit` and the build script (`tsc --noEmitOnError`) check strict compile failure (1.9).
- **Docs check:** a script compares the `index.ts` export list with `packages/seal/README.md` and checks that `docs/kiro-usage.md` has the four items per entry (13.1 to 13.3).

### Run commands

`pnpm --filter @trick-or-trust/seal test` runs `vitest --run`. Do not use watch mode in automated runs.
