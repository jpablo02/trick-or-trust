# Implementation Plan: Registry

## Overview

Implement `apps/registry` as a Hono service on Node.js 22 in strict TypeScript. The plan builds bottom-up: workspace scaffolding and shared types, then pure logic (config, stores, rate limiter, GitHub client, offer, metadata, proof verification), then the Hono app with pages and routes, then the server entry point, cross-cutting tests, the end-to-end test and the `docs/kiro-usage.md` update. Each route task registers its handler in `app.ts`, so no code is left unwired. The Registry imports the Seal only through `@trick-or-trust/seal`, uses `jose` for Proof_JWT checks and `node:crypto` `randomBytes` for random values, and contains no custom cryptography. Property tests go in `*.property.test.ts` and unit tests in `*.test.ts`, next to the code. All tests run offline with fake clocks and stubbed GitHub.

## Tasks

- [ ] 1. Scaffold the registry workspace package
  - [ ] 1.1 Create the `apps/registry` package
    - Create `apps/registry/package.json` (name `@trick-or-trust/registry`, ESM, scripts `build`, `test`, `start`), `tsconfig.json` extending `tsconfig.base.json` in strict mode, and `vitest.config.ts`
    - Add dependencies `@trick-or-trust/seal` (workspace), `hono`, `@hono/node-server`, `jose`, `qrcode`, and dev dependencies `vitest`, `fast-check`, `@types/qrcode`, `@types/node`. Verify current package names and versions before installing
    - Confirm `pnpm-workspace.yaml` includes `apps/*`; add it if missing
    - Create `src/` and `src/static/` and a placeholder `README.md` for the app that lists the required environment variables (names only, no values)
    - _Requirements: 1.1, 1.4, 8.2, 8.3_

  - [ ] 1.2 Define shared types, constants and error helpers
    - Create `src/deps.ts` with `Clock`, `Random`, and the `Deps` interface
    - Create `src/constants.ts` with `PRE_AUTH_TTL_MS`, `ACCESS_TTL_MS`, `NONCE_TTL_MS`, `STATE_TTL_MS`, `SESSION_TTL_MS`, `CREDENTIAL_TTL_MS`, `IAT_TOLERANCE_MS`, `MAX_BODY`, `DEFAULT_NONCE_RATE_LIMIT`, `RATE_WINDOW_MS`, `DEFAULT_MAX_NONCES`, `DEFAULT_MAX_ENTRIES`, `MAX_TRACKED_CLIENTS`
    - Create `src/errors.ts` with `ErrorCode`, `OAuthError`, `errorBody(code, description, extra?)` and the status mapping, plus a `randomToken(random)` helper that returns base64url of 16 random bytes
    - _Requirements: 3.2, 5.6, 6.3, 6.4, 7.12, 9.1, 9.2, 10.6_

- [ ] 2. Implement configuration loading
  - [ ] 2.1 Implement `loadConfig` in `src/config.ts`
    - Parse `REGISTRY_KEY` as a private JWK (must have `d`), derive the public part, and compute `registryDid` with the Seal `jwkToDid`
    - Require `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `PUBLIC_BASE_URL`; strip the trailing slash; set `secureCookies` from the `https://` prefix
    - Parse optional `PORT`, `NONCE_RATE_LIMIT`, `NONCE_MAX_ENTRIES`, `STORE_MAX_ENTRIES` as positive integers with the documented defaults
    - Return `{ ok: false, error: { variable } }` naming only the variable, never a value
    - _Requirements: 1.1, 1.2, 1.3, 1.5, 6.8_

  - [ ] 2.2 Write property test for configuration
    - **Property 1: Configuration failures name only the variable**
    - **Validates: Requirements 1.1, 1.2, 1.3**

- [ ] 3. Implement the Issuance_Store and rate limiter
  - [ ] 3.1 Define `IssuanceStore` and implement `InMemoryStore`
    - Create `src/store.ts` with the interface, entity types and `StoreFullError`
    - Create `src/memory-store.ts` with maps for sessions, states, codes, grants and nonces, an injected clock, `maxEntries` and `maxNonces`
    - Treat an entry as absent when `clock() >= expiresAt`; sweep expired entries on every write; make each `consume*` check-and-delete synchronous (atomic)
    - `putPreAuthCode` invalidates the session's previous unredeemed code; `consumeOAuthState` requires matching `sid`
    - Throw `StoreFullError` at capacity, leaving existing entries unchanged; count nonces against `maxNonces` only
    - _Requirements: 3.3, 3.7, 5.2, 6.4, 6.5, 6.9, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6_

  - [ ] 3.2 Write property test for store capacity
    - **Property 20: Store capacity is bounded**
    - **Validates: Requirements 6.9, 10.5**

  - [ ] 3.3 Write property test for entry expiry
    - **Property 8: Entries expire exactly at their lifetime**
    - **Validates: Requirements 3.3, 5.3, 5.6, 6.4, 10.4, 12.2**

  - [ ] 3.4 Implement `RateLimiter` in `src/rate-limit.ts`
    - Fixed window per client address with injected clock, `limit`, `windowMs` and `maxClients`
    - Sweep expired windows on each call; return `false` (fail closed) when the table is full of live windows and a new address arrives
    - Hold counters only, never request content
    - _Requirements: 6.8_

  - [ ] 3.5 Write property test for the rate limiter
    - **Property 16: Nonce endpoint limits fail closed (limiter part)**
    - At most `L` allowed per address per window, other addresses unaffected, allowed again after the window
    - **Validates: Requirements 6.8**

- [ ] 4. Implement GitHub client, offer and metadata
  - [ ] 4.1 Implement `src/github.ts`
    - Define `GitHubClient`, `GitHubProfile`, `GitHubError`
    - Implement the fetch-based client with a 5 second timeout; keep the GitHub access token in a local variable only
    - Implement pure `deriveVerifiedName(profile)`: trimmed name, else trimmed login, else failure; reject names over 256 characters
    - _Requirements: 2.3, 2.5, 2.6, 2.7, 13.5_

  - [ ] 4.2 Write property test for name derivation
    - **Property 2: Verified name derivation**
    - **Validates: Requirements 2.3, 2.6**

  - [ ] 4.3 Implement `src/offer.ts`
    - `buildOffer(baseUrl, code)`, `offerLink(offer)` using `openid-credential-offer://?credential_offer=<encoded JSON>`, and `parseOfferLink(link)` returning a `Result`
    - _Requirements: 3.1, 3.5_

  - [ ] 4.4 Write property test for the offer link round trip
    - **Property 4: Offer link round trip**
    - **Validates: Requirements 3.1, 3.5, 12.11**

  - [ ] 4.5 Implement `src/metadata.ts`
    - `issuerMetadata(baseUrl)` with `credential_endpoint`, `nonce_endpoint`, and the `PersonCredential` configuration (`dc+sd-jwt`, Seal `PERSON_VCT`, `ES256` proof types)
    - `authServerMetadata(baseUrl)` and `registryKeyDoc(config)` that copies only `kty`, `crv`, `x`, `y`
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5_

  - [ ] 4.6 Write property test for metadata
    - **Property 6: Metadata derives from the base URL and never leaks private keys**
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5**

- [ ] 5. Implement Proof_JWT verification and the Test_Wallet
  - [ ] 5.1 Implement `verifyProofJwt` in `src/proof.ts`
    - Enforce size limit, three segments, header `typ`, `alg === 'ES256'`, string `kid`, and no `jwk`, `x5c`, `jku` or `d` members
    - Resolve `kid` with the Seal `didToJwk`, import with `jose.importJWK`, verify with `jose.jwtVerify` (audience, typ, algorithms, `currentDate`)
    - Require numeric `iat` within 60 seconds of the future and a string `nonce`; map every exception to `invalid_proof`; never throw
    - _Requirements: 7.3, 7.4, 7.5, 7.6, 8.2_

  - [ ] 5.2 Implement the Test_Wallet helper in `src/test-wallet.ts`
    - Generate owner keys with `jose.generateKeyPair('ES256')`, export JWKs, derive `did:jwk` with the Seal
    - Build valid and mutated Proof_JWTs (wrong signer, bad `alg`, bad `typ`, bad `kid`, wrong `aud`, future `iat`, embedded private key)
    - Provide helpers to redeem a code, fetch a nonce from `POST /nonce` or from the token response, and call `/credential` through `app.request`
    - _Requirements: 13.1, 13.4_

  - [ ] 5.3 Write property test for foreign signers
    - **Property 10: A proof signed by a foreign key is rejected**
    - **Validates: Requirements 7.4, 7.5, 12.3**

  - [ ] 5.4 Write property test for malformed headers and keys
    - **Property 11: Malformed proof headers and keys are rejected**
    - **Validates: Requirements 7.3, 7.4, 7.6, 12.7**

  - [ ] 5.5 Write property test for proof claims
    - **Property 12: Proof claims are checked**
    - **Validates: Requirements 7.3, 7.6**

- [ ] 6. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 7. Implement HTML pages and theme
  - [ ] 7.1 Implement `src/pages.ts` and `src/static/theme.css`
    - `escapeHtml` and pure renderers `renderSignIn`, `renderOffer` (link, inline SVG QR from `qrcode`, remaining minutes and seconds) and `renderError` (with link back to `/`)
    - Mobile-first Halloween theme (ghosts, pumpkins, masks, no occult wording), short English copy, no script tags, no third-party resources, viewport meta tag
    - Escape every dynamic value, including the Verified_Name and Offer_Link in `href` and text
    - _Requirements: 3.4, 3.6, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7_

  - [ ] 7.2 Write property test for HTML escaping
    - **Property 21: HTML output is escaped**
    - **Validates: Requirements 11.7, 12.10**

- [ ] 8. Create the Hono app skeleton
  - [ ] 8.1 Implement `createApp(deps)` in `src/app.ts`
    - Add `bodyLimit` (16 KiB, JSON 413 `payload_too_large`), security headers (CSP `default-src 'none'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`), a logger that records method, path and status only, `onError` (generic 500, no stack), JSON 404 and 405 (with `Allow` header)
    - Serve `GET /static/theme.css`, `GET /` (sign-in page), and the metadata routes `/.well-known/openid-credential-issuer`, `/.well-known/oauth-authorization-server` and `/registry-key`
    - Map store failures to 503 `temporarily_unavailable` where the design says so
    - _Requirements: 2.1, 4.1, 4.2, 4.3, 9.1, 9.2, 9.3, 9.4, 9.5, 1.5, 11.8_

  - [ ] 8.2 Write unit tests for the app skeleton
    - Test 404, 405 with `Allow`, 413 for oversized bodies, generic 500 without stack, sign-in page, metadata responses and CSP header
    - _Requirements: 2.1, 4.1, 9.3, 9.4, 9.5_

- [ ] 9. Implement GitHub sign-in and offer routes
  - [ ] 9.1 Implement `src/auth.ts` and register routes in `app.ts`
    - `GET /auth/github`: create session cookie `tot_sid` (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` when configured), create single-use `state`, redirect to GitHub
    - `GET /auth/github/callback`: consume `state` bound to the session, fetch the profile, derive the Verified_Name, create the Pre_Authorized_Code (5 minutes), render the offer page with `Cache-Control: no-store`
    - `POST /offer/refresh`: create a new code for the same session and invalidate the previous one
    - Map GitHub errors to 502 `access_denied`, state failures to 400 `invalid_state`, empty name to 400 `access_denied`; render the friendly HTML error page
    - _Requirements: 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 3.1, 3.2, 3.3, 3.4, 3.6, 3.7, 11.6, 11.8_

  - [ ] 9.2 Write property test for OAuth state
    - **Property 3: OAuth state is single-use, session-bound and time-limited**
    - **Validates: Requirements 2.2, 2.4**

  - [ ] 9.3 Write property test for offer reissue
    - **Property 5: Reissued offers invalidate the previous code**
    - **Validates: Requirements 3.7**

  - [ ] 9.4 Write unit tests for sign-in and offer pages
    - Test redirect with `state` and cookie attributes, GitHub error and unreachable cases create no offer, GitHub token not retained, offer page link, QR SVG, remaining time and `no-store`
    - _Requirements: 2.2, 2.5, 2.7, 3.4, 3.6, 11.8_

- [ ] 10. Implement the token endpoint
  - [ ] 10.1 Implement `src/token.ts` and register `POST /token`
    - Accept form-encoded and JSON bodies; validate `grant_type` and `pre-authorized_code`
    - Consume the code atomically; create an `AccessGrant` and a `NonceEntry` (5 minutes each); respond with `access_token`, `token_type`, `expires_in`, `c_nonce`, `c_nonce_expires_in`, `Cache-Control: no-store` and `Pragma: no-cache`
    - Errors: `invalid_request`, `unsupported_grant_type`, `invalid_grant`, all HTTP 400
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 9.2_

  - [ ] 10.2 Write property test for single-use codes
    - **Property 7: Pre_Authorized_Code is accepted at most once**
    - Include concurrent redemption with `Promise.all`
    - **Validates: Requirements 5.2, 10.2, 12.1**

  - [ ] 10.3 Write property test for token-endpoint malformed requests
    - **Property 9: Token endpoint rejects malformed requests with the right OAuth error**
    - **Validates: Requirements 5.4, 5.5, 9.1, 9.2**

  - [ ] 10.4 Write unit tests for the token response
    - Test success shape, lifetimes, `no-store` headers and that tokens do not appear in logs
    - _Requirements: 5.1, 5.6, 5.7_

- [ ] 11. Implement the nonce endpoint
  - [ ] 11.1 Implement `src/nonce.ts` and register `POST /nonce`
    - No authentication; check the rate limiter first (429 `too_many_requests` with `Retry-After: 60`, nothing stored), then generate a 128 bit nonce and `putNonce` (5 minutes); map store failure to 503 `temporarily_unavailable` with no nonce
    - Respond 200 `{ c_nonce }` with `Cache-Control: no-store`; 405 with `Allow: POST` for other methods
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10, 9.2_

  - [ ] 11.2 Write property test for nonce responses
    - **Property 15: Nonce endpoint responses are fresh, unauthenticated and uncacheable**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.6, 12.6**

  - [ ] 11.3 Write property test for nonce endpoint limits
    - **Property 16: Nonce endpoint limits fail closed (handler part)**
    - Cover 429 over the limit, 503 when the nonce maximum is reached or the store fails, and no `c_nonce` in either case
    - **Validates: Requirements 6.8, 6.9, 12.6**

- [ ] 12. Implement the credential endpoint
  - [ ] 12.1 Implement `src/credential.ts` and register `POST /credential`
    - Follow the design order: Bearer parsing, JSON parsing, `getAccessGrant`, credential configuration check, proof extraction (`proof.jwt` or `proofs.jwt[0]`), `verifyProofJwt`, `consumeNonce`, `consumeAccessGrant`, then the Seal `issuePersonCredential` with `expiresAt = now + 365 days` and `claims: { name }`
    - On a bad nonce, store a fresh nonce and return 400 `invalid_nonce` with `c_nonce` and `c_nonce_expires_in`; if that store fails, return 503 with no nonce
    - Map Seal `invalid_input` and `invalid_expiry` to 400 `invalid_request`, other reasons to 500 `server_error`; the Seal context uses a fail-closed `nonceStore` adapter that throws if called
    - Respond `{ credential, credentials: [{ credential }] }` with `Cache-Control: no-store`
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10, 7.11, 7.12, 8.1, 8.4, 9.2_

  - [ ] 12.2 Write property test for rejected nonces
    - **Property 13: Reused, expired and unissued nonces are rejected**
    - **Validates: Requirements 7.3, 7.7, 12.4**

  - [ ] 12.3 Write property test for nonce acceptance and retry
    - **Property 14: A fresh nonce from either source is accepted exactly once**
    - **Validates: Requirements 5.1, 6.5, 7.3, 7.11, 12.5**

  - [ ] 12.4 Write property test for subject, name and expiry
    - **Property 17: Credential subject, name and expiry**
    - **Validates: Requirements 7.1, 7.12, 12.8, 13.2**

  - [ ] 12.5 Write property test for Access_Token rejection
    - **Property 18: Invalid or consumed Access_Tokens are rejected**
    - **Validates: Requirements 7.2, 7.8**

  - [ ] 12.6 Write unit tests for credential error cases
    - Test unsupported credential configuration, Seal failure mapping, missing proof and `proofs.jwt` form
    - _Requirements: 7.9, 7.10_

- [ ] 13. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 14. Implement the server entry point
  - Create `src/server.ts`, the only file that reads `process.env`
  - Call `loadConfig`; on failure print the variable name only and exit with code 1
  - Build real dependencies (`Date.now`, `randomBytes`, `InMemoryStore`, rate limiter, fetch-based GitHub client, remote address extractor) and start `@hono/node-server` on the configured port
  - Ensure the `start` script runs it and `build` compiles it
  - _Requirements: 1.1, 1.2, 1.3, 1.5, 6.8, 10.3_

- [ ] 15. Cross-cutting security tests
  - [ ] 15.1 Write property test for failure shapes
    - **Property 19: Every failure is a JSON error with no credential**
    - Inject failing store, GitHub client and Seal; wrong methods, unknown paths, oversized bodies and rate-limited nonce requests
    - **Validates: Requirements 6.7, 6.8, 6.10, 9.1, 9.2, 9.3, 9.4, 9.5, 12.9**

  - [ ] 15.2 Write property test for secret hygiene
    - **Property 22: Secrets never appear in responses or logs**
    - **Validates: Requirements 1.5, 5.7**

  - [ ] 15.3 Write architecture and page-scan tests
    - Assert the Registry imports the Seal only through the package entry point and uses no `node:crypto` primitive beyond `randomBytes`
    - Scan rendered pages for no `<script`, no third-party hosts except GitHub, and no occult wording
    - _Requirements: 8.2, 8.3, 11.2, 11.5_

- [ ] 16. End-to-end issuance test
  - [ ] 16.1 Write the end-to-end test in `src/e2e.test.ts`
    - Stub GitHub, sign in, read the offer link from the page, parse it, redeem at `/token`, get a nonce from `POST /nonce`, call `/credential` with a Test_Wallet proof, and verify the credential with the Seal using the Registry_DID
    - Check the subject equals the Test_Wallet `did:jwk`, the `name` claim equals the stubbed GitHub name, and a second redemption of the same code fails
    - Add a variant that uses the `c_nonce` from the token response
    - The suite runs offline with no GitHub credentials
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5_

- [ ] 17. Update Kiro usage documentation
  - Add a Registry section to `docs/kiro-usage.md` covering the spec (requirements, design, tasks), the property-based tests with fast-check, and any steering or hooks used while building the Registry
  - _Requirements: 12.1, 12.11_

- [ ] 18. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties and use at least 100 runs, with the tag `Feature: registry, Property N: <title>`
- Unit tests validate specific examples and edge cases
- The Registry never calls an LLM; all decisions are deterministic code

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.1", "3.1", "3.4", "4.1", "4.3", "4.5", "5.1"] },
    { "id": 3, "tasks": ["2.2", "3.2", "3.3", "3.5", "4.2", "4.4", "4.6", "5.2"] },
    { "id": 4, "tasks": ["5.3", "5.4", "5.5"] },
    { "id": 5, "tasks": ["6"] },
    { "id": 6, "tasks": ["7.1"] },
    { "id": 7, "tasks": ["7.2", "8.1"] },
    { "id": 8, "tasks": ["8.2", "9.1"] },
    { "id": 9, "tasks": ["9.2", "9.3", "9.4", "10.1"] },
    { "id": 10, "tasks": ["10.2", "10.3", "10.4", "11.1"] },
    { "id": 11, "tasks": ["11.2", "11.3", "12.1"] },
    { "id": 12, "tasks": ["12.2", "12.3", "12.4", "12.5", "12.6"] },
    { "id": 13, "tasks": ["13"] },
    { "id": 14, "tasks": ["14"] },
    { "id": 15, "tasks": ["15.1", "15.2", "15.3", "16.1"] },
    { "id": 16, "tasks": ["17"] },
    { "id": 17, "tasks": ["18"] }
  ]
}
```
