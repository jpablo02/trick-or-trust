# @trick-or-trust/seal

The deterministic core of Trick or Trust. It issues, signs and verifies person, binding and mandate credentials (SD-JWT VC, ES256, `did:jwk`), owner challenges, key-bound presentations and the full verification chain.

- No network, UI or LLM code. Time and nonce storage are injected.
- No custom cryptography: `jose` and `@sd-jwt/*` do the work.
- Fail closed: every function returns a `Result` and never throws. Any internal error becomes `verification_error`, and null, undefined or inputs over 64 KiB become `invalid_input`.
- A failure carries exactly one reason from `FAILURE_REASONS` and no other detail.

```ts
import { verifyChain, InMemoryNonceStore } from '@trick-or-trust/seal';
```

## Shared types

```ts
type Result<T> = { ok: true; value: T } | { ok: false; reason: FailureReason };
type Clock = () => number; // epoch milliseconds
interface SealContext { clock: Clock; nonceStore: NonceStore }
```

`Instant` is epoch milliseconds (integer). All shared types are in `src/types.ts`.

## NonceStore contract

```ts
interface NonceStore {
  consume(nonce: string): Promise<'consumed' | 'already_used'>;
}
```

`consume` must be **atomic**: of any number of concurrent calls with the same nonce, exactly one resolves `consumed` and all others resolve `already_used`. It must reject if the store is unavailable, which the Seal reports as `store_unavailable` (fail closed). The Seal calls `consume` only after every other check passed, so a failed check never burns a nonce. `InMemoryNonceStore` is atomic within a single process. Multi-process deployments must provide an equivalent (for example a database unique insert or Redis `SET NX`).

## Failure reasons

`FAILURE_REASONS` is the closed set of 32 values:

`invalid_input`, `invalid_did`, `invalid_jwk`, `invalid_expiry`, `invalid_limits`, `invalid_signature`, `untrusted_issuer`, `expired`, `revoked`, `revocation_unavailable`, `store_unavailable`, `nonce_mismatch`, `challenge_mismatch`, `nonce_reused`, `key_binding_missing`, `key_binding_mismatch`, `audience_mismatch`, `claim_not_found`, `chain_broken`, `action_not_allowed`, `counterparty_not_allowed`, `duration_exceeded`, `outside_date_range`, `invalid_revocation_list`, `invalid_identifier`, `verification_error`, and the payment reasons `amount_exceeded`, `network_not_allowed`, `asset_not_allowed`, `payer_not_allowed`, `daily_limit_exceeded`, and `revocation_rollback` (a signed revocation list older than, or different at the same version from, the cached one).

Every async function below can additionally return `invalid_input` and `verification_error` through the common guard. Those two are omitted from the "Failures" columns unless they are the main reason.

## Did_Jwk

| Function | Input | Returns | Failures |
|---|---|---|---|
| `isPublicJwk(value)` | `unknown` | `boolean` (type guard) | none |
| `jwkToDid(jwk)` | `unknown` | `Result<Did>` | `invalid_jwk` |
| `didToJwk(did)` | `unknown` | `Result<PublicJwk>` | `invalid_did` |

## Revocation

| Function | Input | Returns | Failures |
|---|---|---|---|
| `emptyRevocationList()` | none | `RevocationList` | none |
| `revoke(list, id)` | `RevocationList`, `unknown` | `Result<RevocationList>` (new list, input unchanged) | `invalid_input` (malformed list), `invalid_identifier` |
| `isRevoked(list, id)` | `RevocationList`, `string` | `boolean` (`true` if the list is malformed: fails closed) | none |
| `serializeRevocationList(list)` | `RevocationList` | `string` (`{"v":1,"ids":[...]}`; `""` for a malformed list, which `parseRevocationList` rejects) | none |
| `parseRevocationList(text)` | `unknown` | `Result<RevocationList>` | `invalid_revocation_list` |

## Limits

| Function | Input | Returns | Failures |
|---|---|---|---|
| `authorize(request, limits)` | `ActionRequest`, `MandateLimits` (both `unknown`-tolerant) | `Result<MandateLimits>` | `invalid_input`, `action_not_allowed`, `counterparty_not_allowed`, `duration_exceeded`, `outside_date_range` (reported in this precedence) |

### Payment limits (x402, testnet only)

`authorize` dispatches on `limits.action`. For `PAYMENT_ACTION` (`x402.pay`) the limits are a `PaymentMandateLimits` (`counterparty` as a canonical origin, `maxAmountPerPayment`, `maxAmountPerDay` in USDC base units, `payerAddress`, `notBefore`, `notAfter`; no `maxDurationMinutes`) and the request is a `PaymentRequest`. Failures in this precedence: `invalid_input`, `action_not_allowed`, `counterparty_not_allowed`, `network_not_allowed` (only `PAYMENT_NETWORK`, `eip155:84532`), `asset_not_allowed` (only `PAYMENT_ASSET`, test USDC, case-insensitive), `payer_not_allowed` (case-insensitive), `amount_exceeded`, `outside_date_range` (`start < notBefore || start >= notAfter`). Every other action keeps the existing rules.

Pure helpers (no clock, no I/O, browser-safe): `isPaymentLimits`, `validateMandateLimits`, `canonicalOrigin`, `spentInWindow` (rolling 24 hours), `checkDailyLimit` (exact, BigInt inside), `parseUsdc` (`'0.05'` gives `50000`, 1 to 1000 USDC, at most 6 decimals, else `undefined`) and `formatUsdc`.
## Person credentials

| Function | Input | Returns | Failures |
|---|---|---|---|
| `issuePersonCredential(args, { clock })` | `IssuePersonArgs { registryKey: PrivateJwk; ownerDid; claims: { name } & Record; expiresAt; registryIssuer? }` | `Promise<Result<{ credential; id }>>` | `invalid_input` (malformed owner Did_Jwk, missing `name`, unusable Registry key), `invalid_expiry` |
| `createPersonPresentation({ credential })` | `{ credential: string }` | `Promise<Result<{ presentation }>>` (discloses only `name`) | `invalid_input` (also when the credential has no `name` claim; `claim_not_found` is never returned here) |
| `verifyPersonPresentation(args, { clock })` | `VerifyPersonArgs { presentation; registryKey: PublicJwk; registryIssuer; revocations }` | `Promise<Result<{ claims; disclosed }>>` | `invalid_input`, `invalid_signature`, `untrusted_issuer`, `expired`, `revocation_unavailable`, `revoked` (in this precedence) |

## Binding credentials

| Function | Input | Returns | Failures |
|---|---|---|---|
| `issueBinding(args, { clock })` | `IssueBindingArgs { ownerKey: PrivateJwk; agentDid; expiresAt }` (max 30 days) | `Promise<Result<{ credential; id }>>` | `invalid_input`, `invalid_did` (also for an unusable owner key), `invalid_expiry` |
| `verifyBinding(args, { clock })` | `VerifyBindingArgs { credential; revocations }` | `Promise<Result<BindingClaims>>` | `invalid_input`, `invalid_signature`, `expired`, `revocation_unavailable`, `revoked` |

## Mandate credentials

| Function | Input | Returns | Failures |
|---|---|---|---|
| `issueMandate(args, { clock })` | `IssueMandateArgs { ownerKey: PrivateJwk; agentDid; limits: MandateLimits; expiresAt }` | `Promise<Result<{ credential; id }>>` | `invalid_input`, `invalid_did`, `invalid_limits` (also for an expiry in the past or after `notAfter`) |
| `verifyMandate(args, { clock })` | `VerifyMandateArgs { credential; revocations }` | `Promise<Result<MandateClaims>>` | `invalid_input`, `invalid_signature`, `expired`, `revocation_unavailable`, `revoked` |

## Owner challenges

| Function | Input | Returns | Failures |
|---|---|---|---|
| `createChallenge({ audience, purpose, lifetimeSeconds }, { clock })` | strings 1 to 256 chars, lifetime 1 to 300 whole seconds | `Result<Challenge>` (nonce of at least 16 random bytes) | `invalid_expiry` (lifetime outside 1 to 300 whole seconds), `invalid_input` |
| `signChallenge({ ownerKey, challenge })` | `PrivateJwk`, `Challenge` | `Promise<Result<ChallengeResponse>>` | `invalid_input`, `invalid_jwk` |
| `verifyChallengeResponse({ response, challenge, ownerKey }, ctx)` | `ChallengeResponse`, `Challenge`, `PublicJwk`; `ctx: SealContext` | `Promise<Result<{ nonce }>>` | `invalid_input`, `invalid_jwk` (unusable owner key), `invalid_signature`, `expired`, `nonce_mismatch`, `challenge_mismatch`, `nonce_reused`, `store_unavailable` |

## Presentations

| Function | Input | Returns | Failures |
|---|---|---|---|
| `createPresentation(args, { clock })` | `CreatePresentationArgs { holderKey: PrivateJwk; credential; claims: string[] (0 to 50); nonce; audience }` | `Promise<Result<{ presentation }>>` | `invalid_input`, `claim_not_found` |
| `verifyPresentation(args, ctx)` | `VerifyPresentationArgs { presentation; expectedAudience; expectedNonce; revocations }`; `ctx: SealContext` | `Promise<Result<{ claims }>>` (only disclosed claims) | `invalid_input`, `key_binding_missing`, `key_binding_mismatch`, `audience_mismatch`, `nonce_mismatch`, `invalid_signature`, `expired`, `revocation_unavailable`, `revoked`, `nonce_reused`, `store_unavailable` |

## Chain verification

| Function | Input | Returns | Failures |
|---|---|---|---|
| `verifyChain(args, ctx)` | `VerifyChainArgs { personPresentation; binding; agentPresentation; registryKey; registryIssuer; action: ActionRequest; revocations; expectedAudience; expectedNonce }`; `ctx: SealContext` | `Promise<ChainResult>`: `{ ownerClaims, limits }` | `chain_broken` plus the reason of the first failing stage: any person, binding, mandate or presentation reason, then `counterparty_not_allowed` when `action.counterparty !== expectedAudience` (exact comparison, checked before the limits), then any limits reason, then `nonce_reused` or `store_unavailable` |

A failing stage stops all dependent stages. The nonce is consumed last, only when everything else passed. Revoking a binding makes the mandate fail with `revoked`. Failures never include claims.

## Public API: signing with a Signer

- `Signer`: `{ publicJwk, sign(data) }`, a key the Seal never sees (for example a non-extractable WebCrypto key); the Seal verifies every signature it returns against `publicJwk`.
- `SigningKey`: `PrivateJwk | Signer`, the type of `ownerKey`, `registryKey` and `holderKey` in `issueBinding`, `issueMandate`, `issuePersonCredential`, `signChallenge` and `createPresentation`, and of `signer` in `signProofJwt`.
- `signProofJwt({ signer, audience, nonce }, { clock })`: builds and signs an OID4VCI proof JWT (`typ` `openid4vci-proof+jwt`, `kid` the `did:jwk` of the key, payload `aud`, `nonce`, `iat`). Returns `Promise<Result<{ jwt }>>`.

## Signer contract

```ts
interface Signer {
  readonly publicJwk: PublicJwk;
  readonly sign: (data: string) => Promise<string>;
}
```

**Signing input.** `sign` receives exactly one argument: the JWS signing input `base64url(protected header) + "." + base64url(payload)`, as an ASCII string. The Seal calls `sign` at most once per signature, and only after every other check passed. It passes nothing else (no clock, nonce store or revocation list).

**Signature format.** `sign` resolves to the ES256 signature as an unpadded, canonical base64url string of exactly 64 bytes (IEEE P1363 `r || s`, 86 characters). WebCrypto `crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, data)` already returns this layout, so a Wallet only base64url-encodes the result. Padding (`=`), characters outside the base64url alphabet, non-canonical trailing bits and DER encoding are rejected.

**Failure reasons.**

| Situation | Reason |
|---|---|
| `sign` throws synchronously or rejects (with any value) | `invalid_signature` |
| `sign` resolves to a non-string or a malformed signature (wrong alphabet, padding, length other than 64 bytes) | `invalid_signature` |
| The signature does not verify against `publicJwk` over the signing input (wrong key, other data, flipped bit) | `invalid_signature` |
| The key is not a usable `PrivateJwk` or Signer (invalid `publicJwk`, or an object with both `d` and `sign`) | The reason the function returns today for an unusable `PrivateJwk`: `invalid_did` (`issueBinding`), `invalid_input` (`issueMandate`, `issuePersonCredential`, `createPresentation`), `invalid_jwk` (`signChallenge`, `signProofJwt`). `sign` is not called. |
| Any other validation fails (expiry, limits, DID, input shape, size) | Same reason as with a `PrivateJwk`. `sign` is not called. |

A failure carries only the reason: never the thrown value, its message or the signature.

**No timeout.** The Seal imposes no time limit on `sign`, because a Signer may wait for a biometric prompt. If `sign` never settles, the Seal promise stays pending. The caller owns cancellation (for example `Promise.race` with a timer, or an `AbortSignal` inside its own `sign`).

## Development

```
pnpm --filter @trick-or-trust/seal test
pnpm --filter @trick-or-trust/seal typecheck
```

Unit tests are `*.test.ts`; property-based tests (fast-check, 100 runs each) are `*.property.test.ts`.
