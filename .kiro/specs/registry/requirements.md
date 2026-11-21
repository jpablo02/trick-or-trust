# Requirements Document

## Introduction

The Registry (`apps/registry`) is the Trick or Trust issuer service. It verifies a person through GitHub sign-in and issues that person a Person_Credential over OpenID for Verifiable Credential Issuance (OID4VCI) 1.0, using the pre-authorized code flow. The Registry is a Hono service on Node.js 22 written in strict TypeScript. It delegates all credential signing to `@trick-or-trust/seal` (`issuePersonCredential`) and contains no cryptography of its own. Every failure denies the request (fail closed) and returns a clear JSON error.

Flow summary: the owner signs in with GitHub in a browser, the Registry shows a credential offer (QR code and `openid-credential-offer://` link), the owner's Wallet redeems the Pre_Authorized_Code at the Token_Endpoint, obtains a fresh C_Nonce from the Nonce_Endpoint (the token response also carries a C_Nonce for compatibility), then calls the Credential_Endpoint with a Proof_JWT signed by the owner key. The `did:jwk` of that key becomes the credential subject.

## Glossary

- **Registry**: The issuer service delivered by `apps/registry`.
- **Seal**: The `@trick-or-trust/seal` package that signs and verifies credentials.
- **Wallet**: The owner's PWA (or any OID4VCI wallet) that redeems offers and holds credentials.
- **Owner**: The human who signs in and receives the Person_Credential.
- **Person_Credential**: The SD-JWT VC issued by the Seal `issuePersonCredential` function, carrying a `name` claim.
- **GitHub_Sign_In**: The GitHub OAuth authorization-code flow used as the demo identity check.
- **Verified_Name**: The display name of the Owner read from the GitHub profile, falling back to the GitHub login when the display name is empty.
- **Credential_Offer**: An OID4VCI credential offer object containing the Pre_Authorized_Code and the credential configuration identifier.
- **Offer_Link**: The `openid-credential-offer://` URI that carries the Credential_Offer.
- **Pre_Authorized_Code**: A single-use, random code that authorizes one credential issuance.
- **Token_Endpoint**: The Registry endpoint that exchanges a Pre_Authorized_Code for an access token and a `c_nonce`.
- **Credential_Endpoint**: The Registry endpoint that returns a Person_Credential for a valid access token and Proof_JWT.
- **Access_Token**: An opaque, short-lived, single-purpose bearer token issued by the Token_Endpoint.
- **Nonce_Endpoint**: The Registry endpoint `POST /nonce` defined by OID4VCI 1.0 that returns a fresh C_Nonce without authentication.
- **C_Nonce**: A single-use, time-limited nonce, issued by the Nonce_Endpoint or the Token_Endpoint, that the Wallet must include in the Proof_JWT.
- **Proof_JWT**: The OID4VCI proof of possession (`typ` `openid4vci-proof+jwt`) signed by the Owner key, with the Owner `did:jwk` in the `kid` header.
- **Issuer_Metadata**: The document served at `/.well-known/openid-credential-issuer`.
- **Registry_Key**: The Registry private signing key, supplied through an environment variable.
- **Registry_DID**: The `did:jwk` derived from the public part of the Registry_Key.
- **Issuance_Store**: The storage interface that holds pending sessions, Pre_Authorized_Codes, Access_Tokens and C_Nonces.
- **Nonce_Rate_Limit**: The configured maximum number of Nonce_Endpoint requests accepted per client address per minute.
- **In_Memory_Store**: The demo implementation of the Issuance_Store.
- **Test_Wallet**: A test helper that plays the Wallet role in automated tests.
- **Halloween_Theme**: The friendly visual style (costumes, masks, ghosts, pumpkins) defined in the product steering, without demonic or occult imagery.

## Requirements

### Requirement 1: Configuration and startup

**User Story:** As an operator, I want the Registry to read its secrets from the environment and refuse to start when they are missing, so that no key or secret lives in the repository and the service never runs half-configured.

#### Acceptance Criteria

1. WHEN the Registry starts, THE Registry SHALL read the Registry_Key, the GitHub OAuth client id, the GitHub OAuth client secret, the public base URL and the listening port from environment variables.
2. IF the Registry_Key environment variable is missing or is not a valid private JWK accepted by the Seal, THEN THE Registry SHALL refuse to start and report which variable is invalid without printing its value.
3. IF the GitHub OAuth client id, the GitHub OAuth client secret or the public base URL is missing, THEN THE Registry SHALL refuse to start and report the name of the missing variable.
4. THE Registry SHALL contain no private key, client secret or token in the repository.
5. THE Registry SHALL omit the Registry_Key, client secret, Access_Tokens and Pre_Authorized_Codes from all log output and error responses.

### Requirement 2: GitHub sign-in

**User Story:** As an owner, I want to sign in with GitHub, so that the Registry can verify who I am before issuing a credential.

#### Acceptance Criteria

1. WHEN the Owner opens the sign-in page, THE Registry SHALL display a "Sign in with GitHub" action.
2. WHEN the Owner chooses the GitHub action, THE Registry SHALL redirect the Owner to GitHub authorization with a random single-use `state` value and bind that `state` to the Owner browser session.
3. WHEN GitHub redirects back with a valid `code` and a `state` that matches the bound value, THE Registry SHALL exchange the code with GitHub, read the Owner profile and derive the Verified_Name.
4. IF the callback `state` is missing, does not match, was already used or is older than 10 minutes, THEN THE Registry SHALL reject the callback with a JSON error and create no session.
5. IF GitHub returns an error, denies access or is unreachable, THEN THE Registry SHALL reject the sign-in with a JSON error and create no Credential_Offer.
6. IF the GitHub profile yields an empty Verified_Name after applying the login fallback, THEN THE Registry SHALL reject the sign-in with a JSON error.
7. THE Registry SHALL discard the GitHub access token immediately after reading the profile.

### Requirement 3: Credential offer

**User Story:** As an owner, I want to see a credential offer as a QR code and a link after signing in, so that my Wallet can fetch the credential.

#### Acceptance Criteria

1. WHEN a sign-in completes successfully, THE Registry SHALL create a Credential_Offer that contains the Registry public base URL as credential issuer, the Person_Credential configuration identifier and a new Pre_Authorized_Code.
2. THE Registry SHALL generate each Pre_Authorized_Code with at least 128 bits of randomness from a cryptographically secure source.
3. WHEN a Credential_Offer is created, THE Registry SHALL store the Pre_Authorized_Code with the Verified_Name and an expiry of 5 minutes after creation.
4. WHEN a Credential_Offer is created, THE Registry SHALL display the offer page with the Offer_Link as a clickable link and as a QR code that encodes the same Offer_Link.
5. THE Offer_Link SHALL use the `openid-credential-offer://` scheme with the Credential_Offer in a URL-encoded `credential_offer` parameter.
6. THE Registry SHALL show the remaining validity time of the offer on the offer page.
7. IF a Credential_Offer for the same sign-in session is requested again, THEN THE Registry SHALL create a new Pre_Authorized_Code and invalidate the previous unredeemed one.

### Requirement 4: Issuer metadata and Registry public key

**User Story:** As a wallet developer, I want standard issuer metadata and the Registry public key, so that my Wallet can discover endpoints and verify credentials.

#### Acceptance Criteria

1. WHEN a client requests `/.well-known/openid-credential-issuer`, THE Registry SHALL return a JSON Issuer_Metadata document with the `credential_issuer`, `credential_endpoint`, a `credential_configurations_supported` entry for the Person_Credential in the `dc+sd-jwt` format with the Seal person `vct`, the `nonce_endpoint` (the Nonce_Endpoint URL), and the `proof_types_supported` entry for `jwt` with the single supported signing algorithm `ES256`.
2. WHEN a client requests `/.well-known/oauth-authorization-server`, THE Registry SHALL return a JSON document with the `issuer`, the `token_endpoint` and the `pre-authorized_grant_anonymous_access_supported` value `true`.
3. WHEN a client requests `GET /registry-key`, THE Registry SHALL return the Registry_DID and the public JWK of the Registry_Key.
4. THE Registry SHALL derive every URL in the metadata from the configured public base URL.
5. THE Registry SHALL exclude all private key members from every metadata response.

### Requirement 5: Token endpoint

**User Story:** As a Wallet, I want to redeem a Pre_Authorized_Code for an access token, so that I can request the credential.

#### Acceptance Criteria

1. WHEN the Wallet sends a token request with the `urn:ietf:params:oauth:grant-type:pre-authorized_code` grant type and a valid Pre_Authorized_Code, THE Registry SHALL return an Access_Token, the token type `Bearer`, an `expires_in` value and, for compatibility with wallets that do not call the Nonce_Endpoint, a C_Nonce (`c_nonce`) with its lifetime (`c_nonce_expires_in`).
2. WHEN the Registry accepts a Pre_Authorized_Code, THE Registry SHALL mark the code as used in one atomic step so that the code cannot be redeemed a second time, including under concurrent requests.
3. IF the Pre_Authorized_Code is unknown, already used or expired, THEN THE Registry SHALL return a JSON error with code `invalid_grant` and HTTP status 400.
4. IF the grant type is missing or unsupported, THEN THE Registry SHALL return a JSON error with code `unsupported_grant_type` and HTTP status 400.
5. IF the request is malformed or lacks the `pre-authorized_code` parameter, THEN THE Registry SHALL return a JSON error with code `invalid_request` and HTTP status 400.
6. THE Registry SHALL set the Access_Token lifetime to at most 5 minutes and the C_Nonce lifetime to at most 5 minutes.
7. THE Registry SHALL send `Cache-Control: no-store` with every token response.

### Requirement 6: Nonce endpoint

**User Story:** As a Wallet, I want to request a fresh nonce from a dedicated endpoint, so that I can build a Proof_JWT as the final OID4VCI 1.0 specification describes.

#### Acceptance Criteria

1. WHEN a client sends `POST /nonce`, THE Registry SHALL return HTTP status 200 and a JSON body containing a fresh C_Nonce as `c_nonce`.
2. THE Registry SHALL send `Cache-Control: no-store` with every Nonce_Endpoint response.
3. THE Registry SHALL generate each C_Nonce with at least 128 bits of randomness from a cryptographically secure source.
4. WHEN the Registry issues a C_Nonce from the Nonce_Endpoint, THE Registry SHALL store the C_Nonce in the Issuance_Store with an expiry of at most 5 minutes after creation.
5. THE Registry SHALL accept a C_Nonce obtained from the Nonce_Endpoint at the Credential_Endpoint at most once.
6. THE Registry SHALL serve the Nonce_Endpoint without requiring an Access_Token or any other authentication.
7. IF the Nonce_Endpoint receives a request whose body exceeds 16 KiB, THEN THE Registry SHALL reject the request with HTTP status 413 and a JSON error.
8. IF a client address exceeds the Nonce_Rate_Limit, THEN THE Registry SHALL reject further Nonce_Endpoint requests from that client address with HTTP status 429 and a JSON error until the minute elapses.
9. IF the Issuance_Store cannot store a new C_Nonce because it has reached its maximum or fails, THEN THE Registry SHALL return HTTP status 503 and a JSON error and issue no C_Nonce.
10. IF a request uses an HTTP method other than POST on the Nonce_Endpoint path, THEN THE Registry SHALL return a JSON error with HTTP status 405.

### Requirement 7: Credential endpoint and proof of possession

**User Story:** As a Wallet, I want to receive my Person_Credential bound to my own key, so that nobody else can use it.

#### Acceptance Criteria

1. WHEN the Wallet calls the Credential_Endpoint with a valid Access_Token, a supported credential configuration and a valid Proof_JWT, THE Registry SHALL call the Seal `issuePersonCredential` with the Registry_Key, the subject `did:jwk` taken from the Proof_JWT and a claims object containing the Verified_Name as `name`.
2. WHEN issuance succeeds, THE Registry SHALL return the credential in the response, consume the Access_Token and the C_Nonce, and send `Cache-Control: no-store`.
3. THE Registry SHALL accept a Proof_JWT only when its `typ` is `openid4vci-proof+jwt`, its `aud` equals the credential issuer URL, its `nonce` equals a C_Nonce that the Registry issued through the Nonce_Endpoint or the Token_Endpoint and that is unexpired and unused, and its `iat` is not in the future beyond a 60 second tolerance.
4. THE Registry SHALL accept a Proof_JWT only when its `alg` header is `ES256`, its `kid` header is a `did:jwk` that the Seal `didToJwk` function accepts as a valid P-256 public key, and its signature verifies against that public key.
5. IF the Proof_JWT is signed by a key other than the key of the `kid` `did:jwk`, THEN THE Registry SHALL reject the request with a JSON error `invalid_proof` and issue no credential.
6. IF the Proof_JWT is missing, malformed, carries an `alg` other than `ES256`, carries a `kid` that is missing, is not a `did:jwk`, or is rejected by the Seal `didToJwk` (including a key on a curve other than P-256, a malformed `did:jwk`, or a `did:jwk` that contains private key material), carries an `aud` mismatch, or carries an embedded private key, THEN THE Registry SHALL reject the request with a JSON error `invalid_proof` and issue no credential.
7. IF the Proof_JWT carries a C_Nonce that is missing, was never issued by the Registry, is expired or is already used, THEN THE Registry SHALL reject the request with a JSON error `invalid_nonce` and issue no credential.
8. IF the Access_Token is missing, unknown, expired or already consumed, THEN THE Registry SHALL return a JSON error `invalid_token` with HTTP status 401.
9. IF the requested credential configuration is not supported, THEN THE Registry SHALL return a JSON error `unsupported_credential_type` with HTTP status 400.
10. IF the Seal returns a failure, THEN THE Registry SHALL return a JSON error with HTTP status 500 or 400 that names the Seal failure reason and issue no credential.
11. WHEN the Registry rejects a Proof_JWT with `invalid_nonce`, THE Registry SHALL include a fresh C_Nonce (`c_nonce`) and its lifetime in the error response so the Wallet can retry within the Access_Token lifetime.
12. THE Registry SHALL set the Person_Credential expiry to 365 days after issuance.

### Requirement 8: Cryptography delegation

**User Story:** As a maintainer, I want all cryptography to stay in the Seal, so that the Registry has no custom crypto to audit.

#### Acceptance Criteria

1. THE Registry SHALL sign every Person_Credential only through the Seal `issuePersonCredential` function.
2. THE Registry SHALL verify the Proof_JWT signature, the `did:jwk` key and the random values only through established libraries (`jose`, the Seal and the Node.js crypto module) and contain no custom cryptographic algorithm.
3. THE Registry SHALL depend on the Seal through its public package entry point only.
4. THE Registry SHALL produce no credential and make no allow decision from an LLM or any non-deterministic decision component.

### Requirement 9: Fail-closed errors

**User Story:** As an integrator, I want every failure to return a clear JSON error, so that clients can react and nothing is issued by accident.

#### Acceptance Criteria

1. IF any request fails validation or any dependency (Issuance_Store, GitHub, Seal) fails, THEN THE Registry SHALL return a JSON body with an `error` code and an `error_description` text and issue no credential.
2. THE Registry SHALL return error bodies in the OAuth error format (`error`, `error_description`) for the Token_Endpoint, the Nonce_Endpoint and the Credential_Endpoint.
3. IF an unexpected exception occurs while handling a request, THEN THE Registry SHALL return HTTP status 500 with a generic JSON error that exposes no stack trace or internal value.
4. IF a request exceeds 16 KiB in body size, THEN THE Registry SHALL reject the request with HTTP status 413 and a JSON error.
5. IF a request uses an unsupported HTTP method or an unknown path, THEN THE Registry SHALL return a JSON error with HTTP status 405 or 404.

### Requirement 10: Issuance storage

**User Story:** As a developer, I want storage behind an interface, so that the demo runs in memory and a database can replace it later.

#### Acceptance Criteria

1. THE Registry SHALL access sessions, Pre_Authorized_Codes, Access_Tokens and C_Nonces only through the Issuance_Store interface.
2. THE Issuance_Store interface SHALL provide an atomic consume operation for Pre_Authorized_Codes, Access_Tokens and C_Nonces that succeeds at most once per value.
3. THE In_Memory_Store SHALL implement the Issuance_Store interface.
4. THE In_Memory_Store SHALL treat an entry as absent once the injected clock reaches its expiry time.
5. WHEN the In_Memory_Store removes expired entries, THE In_Memory_Store SHALL bound the number of stored entries to a configured maximum and reject new entries with an error when the maximum is reached.
6. THE Registry SHALL read time only from an injected clock so that tests can control expiry.

### Requirement 11: Halloween-themed pages

**User Story:** As an owner, I want friendly, playful sign-in and offer pages, so that getting a credential feels fun and clear.

#### Acceptance Criteria

1. THE Registry SHALL render the sign-in page and the offer page in the Halloween_Theme using ghosts, pumpkins, masks and costumes.
2. THE Registry SHALL exclude demonic, occult, pact, possession, summoning and witchcraft imagery and wording from all pages.
3. THE Registry SHALL write all page copy in English in short, plain sentences.
4. THE Registry SHALL render the pages with a mobile-first layout that is usable at a viewport width of 360 px.
5. THE Registry SHALL render the pages without client-side JavaScript frameworks and without loading resources from third-party hosts other than GitHub.
6. WHEN a sign-in or offer error occurs, THE Registry SHALL show a friendly error page that names the problem and offers a link back to the sign-in page.
7. THE Registry SHALL escape every dynamic value (including the Verified_Name) inserted into an HTML page.
8. THE Registry SHALL send a Content-Security-Policy header and `Cache-Control: no-store` on the offer page.

### Requirement 12: Property-based security tests

**User Story:** As a maintainer, I want the security rules expressed as properties, so that regressions in the issuance rules are caught automatically.

#### Acceptance Criteria

1. THE Registry test suite SHALL include a property test (fast-check, in `*.property.test.ts`) that a Pre_Authorized_Code is accepted at most once for any number and order of redemption attempts.
2. THE Registry test suite SHALL include a property test that a Pre_Authorized_Code redeemed at or after 5 minutes from creation is always rejected.
3. THE Registry test suite SHALL include a property test that a Proof_JWT signed by any key other than the key of its `kid` `did:jwk` is always rejected and yields no credential.
4. THE Registry test suite SHALL include a property test that a reused, expired or foreign C_Nonce is always rejected with `invalid_nonce`, whether the C_Nonce came from the Nonce_Endpoint or the Token_Endpoint.
5. THE Registry test suite SHALL include a property test that a C_Nonce obtained from the Nonce_Endpoint is accepted at the Credential_Endpoint exactly once for a valid Proof_JWT, and that every `invalid_nonce` response carries a fresh C_Nonce that is accepted once.
6. THE Registry test suite SHALL include a property test that every Nonce_Endpoint response carries a distinct C_Nonce and `Cache-Control: no-store`, and that a request beyond the Nonce_Rate_Limit or the Issuance_Store maximum yields a JSON error and no C_Nonce.
7. THE Registry test suite SHALL include a property test that a Proof_JWT with any `alg` other than `ES256`, or with a `kid` that the Seal `didToJwk` rejects, is always rejected with `invalid_proof` and yields no credential.
8. THE Registry test suite SHALL include a property test that the credential subject always equals the `did:jwk` of the Proof_JWT signing key.
9. THE Registry test suite SHALL include a property test that any failure in the flow yields a JSON error and no credential.
10. THE Registry test suite SHALL include a property test that HTML pages contain no unescaped markup for any generated Verified_Name.
11. THE Registry test suite SHALL include a round-trip property test that parsing an Offer_Link produced by the Registry returns the original Credential_Offer.

### Requirement 13: End-to-end issuance test

**User Story:** As a maintainer, I want an end-to-end test of the full issuance, so that I know the pieces work together.

#### Acceptance Criteria

1. THE Registry test suite SHALL include an end-to-end test that runs sign-in with a stubbed GitHub, reads the Credential_Offer from the offer page, redeems the Pre_Authorized_Code at the Token_Endpoint, obtains a C_Nonce from the Nonce_Endpoint, calls the Credential_Endpoint with a Proof_JWT created by the Test_Wallet that carries that C_Nonce, and receives a Person_Credential.
2. WHEN the end-to-end test receives the Person_Credential, THE test SHALL verify it with the Seal using the Registry_DID and confirm the subject equals the Test_Wallet `did:jwk` and the `name` claim equals the stubbed GitHub name.
3. THE end-to-end test SHALL confirm that redeeming the same Pre_Authorized_Code a second time fails.
4. THE Registry test suite SHALL run without network access and without real GitHub credentials.
5. THE Registry SHALL call GitHub through an injectable client so that tests replace it with a stub.
