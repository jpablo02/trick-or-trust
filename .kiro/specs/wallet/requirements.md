# Requirements Document

## Introduction

The Wallet (`apps/wallet`) is the owner's installable, mobile-first PWA for Trick or Trust. It runs on the owner's phone, holds the owner's signing key behind a WebAuthn passkey, receives the Person_Credential from the Registry through OID4VCI 1.0 (pre-authorized code flow), binds agents, approves or denies owner challenges, issues mandates and revokes bindings and mandates. It is built with React, Vite and TypeScript (strict) and does all credential work through `@trick-or-trust/seal`. It contains no custom cryptography.

Facts from the existing code that shape these requirements:

- The Seal's issuing and signing functions (`issueBinding`, `issueMandate`, `signChallenge`) currently take an owner key as a `PrivateJwk` (a JWK with the private member `d`). A non-extractable `CryptoKey` can never be exported to a JWK. The `seal-signer-callback` spec closes this gap and is merged into this branch: these functions, `createPresentation` and `issuePersonCredential` now accept a `SigningKey`, which is either a `PrivateJwk` or a Seal `Signer` of the form `{ publicJwk, sign }`. `sign(data)` receives the JWS signing input as a string and resolves to an unpadded base64url ES256 signature of exactly 64 bytes (IEEE P1363). The Seal fails closed with `invalid_signature` when `sign` throws, rejects, returns a malformed value or signs with a key other than `publicJwk`. The Seal also exports `signProofJwt`, which builds and signs the `openid4vci-proof+jwt`. The Wallet therefore has no signing dependency left to wait for and needs no JWS construction of its own.
- The Owner_Key is protected in one of two ways, chosen once at setup. With the Passkey PRF extension (PRF_Mode), the ES256 private key is generated, wrapped at once with an AES-GCM key derived from the PRF output, and stored only in wrapped form. It is unwrapped as a non-extractable key for each signing operation and then discarded. Without PRF support (Policy_Mode), the key is stored as a non-extractable `CryptoKey` and a user-verified Passkey assertion acts as a device-local policy gate. Policy_Mode is weaker, because any script in the Wallet origin could use the stored key, and the Wallet shows this plainly to the Owner. The Wallet does not verify assertion signatures: in PRF_Mode a wrong PRF output makes the unwrap fail, and in Policy_Mode the gate is local by design.
- The Wallet revocation list is produced and stored locally. Publishing it belongs to the future Gatekeeper spec, so the Wallet sends it nowhere.
- The Registry expects Proof_JWTs with header `typ: openid4vci-proof+jwt`, `alg: ES256`, `kid` equal to the owner's `did:jwk`, and claims `aud` (the Registry base URL), `iat` and `nonce`. It rejects headers containing `jwk`, `x5c`, `jku` or `d`.
- The Registry's offer link has the form `openid-credential-offer://?credential_offer=<url-encoded JSON>` and carries `credential_issuer` and a `pre-authorized_code`.
- The Registry's test helpers (`createApp`, `loadConfig`, `InMemoryStore`, `test-wallet.ts`) live in `apps/registry/src` and are not exported from its package. The end-to-end test in Requirement 17 needs a supported way to reach them, which must be settled at design time.
- The Seal revocation list is an immutable, sorted, unique list of credential ids, with `serializeRevocationList` and `parseRevocationList`.
- The Seal bundles for browsers after the `seal-browser-compat` fix. The Wallet depends on that fix.

## Glossary

- **Wallet**: The `apps/wallet` PWA described in this document.
- **Owner**: The human who uses the Wallet on their phone.
- **Owner_Key**: The ES256 (P-256) key pair of the Owner. In PRF_Mode the private key exists in storage only as the Wrapped_Key. In Policy_Mode it is stored as a non-extractable private `CryptoKey`.
- **Owner_Did**: The `did:jwk` identifier derived from the public key of the Owner_Key.
- **Key_Store**: The IndexedDB database where the Wallet persists the public JWK, the Wrapped_Key or stored key, the Passkey record, credentials and revocation state.
- **Passkey**: A WebAuthn platform credential with user verification (fingerprint or face) registered by the Wallet.
- **Unlock_Gate**: The Wallet component that requires a successful user-verified Passkey assertion before each use of the Owner_Key for signing. In PRF_Mode a successful grant also carries the Unlocked_Key.
- **PRF_Mode**: Unlock_Gate mode, available when the Passkey supports the PRF extension. The PRF output derives an AES-GCM key that wraps and unwraps the Owner_Key private part.
- **Policy_Mode**: Unlock_Gate mode used when the Passkey does not support the PRF extension. A fresh user-verified Passkey assertion is a device-local policy check before each use of the stored key.
- **Wrapped_Key**: The ES256 private key (PKCS#8) encrypted with AES-GCM under a key derived from the PRF output, stored with its IV. It is the only form of the private key that PRF_Mode writes to the Key_Store.
- **Unlocked_Key**: The non-extractable private `CryptoKey` that results from unwrapping the Wrapped_Key for one operation. It lives in memory only and is discarded when the operation ends.
- **Assertion_Check**: The local checks the Wallet makes on a WebAuthn assertion: credential id, challenge, origin, relying party id hash and user-verified flag.
- **Signer**: The Seal `Signer` object (`{ publicJwk, sign }`) that the Wallet creates for one signing operation. Its `sign` function uses the Unlocked_Key (PRF_Mode) or the stored non-extractable key (Policy_Mode) and works only once, after the Unlock_Gate succeeds. The Wallet passes it to the Seal wherever the Seal asks for a signing key.
- **Seal**: The `@trick-or-trust/seal` package. Issues, signs and verifies credentials, challenges and revocation lists.
- **Registry**: The issuer service in `apps/registry` that issues the Person_Credential through OID4VCI.
- **Credential_Offer**: An OID4VCI offer received as a QR code or an `openid-credential-offer://` link.
- **Proof_JWT**: A JWT with `typ` `openid4vci-proof+jwt`, signed with the Owner_Key, that proves possession of the Owner_Key to the Registry.
- **Person_Credential**: The SD-JWT VC that the Registry issues to the Owner, with the claims name, issuer and expiry.
- **Agent_Did**: The `did:jwk` of an agent, shown by the agent as a QR code.
- **Binding_Credential**: The credential signed by the Owner that states that an agent key belongs to the Owner, valid for at most 30 days.
- **Mandate_Credential**: The credential signed by the Owner that gives an agent explicit limits (action, counterparty, maximum duration in minutes, not-before date, not-after date).
- **Owner_Challenge**: A Seal challenge with a nonce, an audience, a purpose and an expiry that asks the Owner to approve an agent action.
- **Challenge_Response**: The JWS that the Seal produces when the Owner approves an Owner_Challenge.
- **Revocation_List**: The Seal revocation list of revoked Binding_Credential and Mandate_Credential ids.
- **Counterparty_Host**: A host the Owner configured as a counterparty, for example a Gatekeeper.
- **Configured_Hosts**: The set made of the Registry origin and the Counterparty_Hosts.
- **Service_Worker**: The PWA service worker that caches the Wallet application shell.

## Requirements

### Requirement 1: Owner key creation and storage

**User Story:** As an Owner, I want the Wallet to create my signing key on my phone and protect it with my passkey, so that nobody else can sign in my name.

#### Acceptance Criteria

1. WHEN the Owner starts the first-run setup, THE Wallet SHALL register the Passkey (Requirement 2) before it generates the Owner_Key, so that the unlock mode is known before any key material is stored.
2. WHERE the unlock mode is PRF_Mode, THE Wallet SHALL derive an AES-GCM key from the PRF output with HKDF (SHA-256) using WebCrypto, generate the ES256 (P-256) key pair with WebCrypto, wrap the private key (PKCS#8) with the AES-GCM key and a fresh random 12-byte IV, and store only the Wrapped_Key, the IV and the public JWK.
3. WHERE the unlock mode is PRF_Mode, THE Wallet SHALL complete the wrap in the same setup step as the key generation, SHALL drop every reference to the generated private key and to the derived AES-GCM key when the step ends, and SHALL NOT write the private key in unwrapped form to the Key_Store, to any log, to any URL or to any network request.
4. WHERE the unlock mode is Policy_Mode, THE Wallet SHALL generate the ES256 (P-256) key pair with the private `CryptoKey` marked `extractable: false` and `usages` containing only `sign`, and SHALL store that `CryptoKey` object and the public JWK in the Key_Store.
5. WHEN the Owner_Key is stored, THE Wallet SHALL derive the Owner_Did from the public JWK with the Seal, and the derived value SHALL begin with `did:jwk:`.
6. WHEN the Owner_Did is derived, THE Wallet SHALL display the full Owner_Did on the identity screen within 1 second.
7. IF a call to export the private Owner_Key through `crypto.subtle.exportKey` is made on the stored key (Policy_Mode) or on an Unlocked_Key (PRF_Mode), THEN THE call SHALL be rejected by the browser, because the `CryptoKey` has `extractable` equal to `false`.
8. IF the Key_Store already contains an Owner_Key, THEN THE Wallet SHALL keep the existing Owner_Key unchanged, SHALL NOT overwrite it during setup, and SHALL display the existing Owner_Did.
9. IF the browser lacks WebCrypto ES256, AES-GCM or HKDF support, IndexedDB, or WebAuthn with a user-verifying platform authenticator, THEN THE Wallet SHALL show a message that names the missing capability, SHALL NOT create an Owner_Key or register a Passkey, and SHALL leave the Key_Store unchanged.
10. IF key generation, wrapping or storing in the Key_Store fails, THEN THE Wallet SHALL show an error message indicating that setup failed, SHALL NOT keep a partially stored setup (a private key without the public JWK, the reverse, a Wrapped_Key without its IV, or a Passkey record without an Owner_Key), and SHALL allow the Owner to retry the setup.

### Requirement 2: Passkey registration and unlock

**User Story:** As an Owner, I want to unlock my key with my fingerprint or face, so that only I can approve things.

#### Acceptance Criteria

1. WHEN the Owner starts the first-run setup, THE Wallet SHALL register a Passkey with WebAuthn using `userVerification` set to `required`, the platform authenticator attachment and the PRF extension requested.
2. WHEN the Wallet registers the Passkey, THE Wallet SHALL decide whether the unlock mode is PRF_Mode or Policy_Mode by performing a user-verified assertion with a PRF evaluation on a random 32-byte salt, SHALL select PRF_Mode only if that evaluation returns a PRF output, SHALL select Policy_Mode otherwise, and SHALL record the mode, the salt and whether PRF was supported in the Key_Store before the registration flow reports success.
3. WHERE the unlock mode is PRF_Mode, THE Unlock_Gate SHALL require, before each use of the Signer, a user-verified Passkey assertion with a PRF evaluation on the stored salt, SHALL derive the AES-GCM key from the PRF output, SHALL unwrap the Wrapped_Key to a non-extractable Unlocked_Key with `usages` equal to `["sign"]`, and SHALL keep the Unlocked_Key only in memory for that operation.
4. WHERE the unlock mode is Policy_Mode, THE Unlock_Gate SHALL require a fresh Passkey assertion with `userVerification` set to `required` before each use of the Signer.
5. WHEN the Wallet starts a Passkey registration or a Passkey assertion, THE Wallet SHALL generate a new random WebAuthn challenge of at least 32 bytes that differs from every challenge previously issued by that Wallet instance.
6. WHEN the Wallet obtains a Passkey assertion, THE Wallet SHALL run the Assertion_Check and SHALL accept the assertion only if the credential id equals the registered one, the client data type is `webauthn.get`, the client data challenge equals the issued challenge, the client data origin equals the Wallet origin, the authenticator data relying party id hash equals the SHA-256 of the Wallet relying party id, and the user-verified flag is set.
7. WHEN an Unlock_Gate result is successful, THE Wallet SHALL allow exactly the signing operations that the result names and nothing else: one signing operation, or, for an Owner_Challenge that requests a mandate, exactly two (the Challenge_Response first, the Mandate_Credential second). THE Wallet SHALL reject any further signing operation, any operation out of that order, and any reuse of the result after its last operation.
8. IF the Owner cancels the Passkey prompt, user verification fails, the Assertion_Check fails, the PRF output is missing in PRF_Mode, the unwrap fails in PRF_Mode, or the Passkey prompt returns no result within 60 seconds, THEN THE Unlock_Gate SHALL deny the signing operation, THE Wallet SHALL show a message that the action was not approved, and THE Wallet SHALL leave the Key_Store and the registered Passkey unchanged.
9. WHILE the Wallet has no registered Passkey, THE Wallet SHALL disable every function that uses the Signer.
10. WHILE the settings screen is displayed, THE Wallet SHALL display the active unlock mode (PRF_Mode or Policy_Mode).
11. WHILE the unlock mode is Policy_Mode, THE Wallet SHALL show a persistent notice on the identity screen and on every approval, binding, mandate and revocation screen that states that this device protects the key with a device check only and not with passkey encryption. THE Wallet SHALL also show this notice during setup before the Owner continues.
12. THE Wallet SHALL keep the unlock mode fixed after setup, and the Owner SHALL change it only by deleting all Wallet data and running the setup again.
13. IF the Passkey registration fails or is cancelled during setup, THEN THE Wallet SHALL report that the Passkey was not registered, SHALL create no Owner_Key, SHALL keep every Signer function disabled, and SHALL allow the Owner to retry registration.
14. WHILE the unlock mode is PRF_Mode, THE Wallet SHALL show a clear notice during setup before the Owner continues, and on the settings screen, that the key is locked by this passkey, that losing PRF support (a new device, a lost or removed passkey, or an authenticator that stops returning the PRF output) means the Wallet can no longer unlock the key, and that the only remedy is to reset the Wallet and connect the agents again. THE notice SHALL NOT exceed 30 words.
15. IF the Unlock_Gate fails in PRF_Mode because the PRF output is missing or the unwrap fails, THEN THE Wallet SHALL show a message that the key cannot be unlocked and that the Wallet must be reset, SHALL offer a reset that follows the delete-all confirmation of Requirement 3, and SHALL NOT delete any data before the Owner confirms.
### Requirement 3: No secret leaves the device

**User Story:** As an Owner, I want my private key and secrets to stay on my phone, so that no service can impersonate me.

#### Acceptance Criteria

1. THE Wallet SHALL send network requests only to hosts in the Configured_Hosts.
2. IF a network request targets a host that is not in the Configured_Hosts, THEN THE Wallet SHALL block the request before it leaves the device, SHALL NOT retry it, and SHALL show the Owner a message indicating that the host is not allowed.
3. THE Wallet SHALL NOT include the private Owner_Key, the Passkey secret or the PRF output in any network request, log line, URL or storage outside the Key_Store.
4. THE Wallet SHALL load all scripts, styles, fonts and images from its own origin.
5. THE Wallet SHALL serve a Content-Security-Policy whose `connect-src` directive lists only the Wallet origin and the Configured_Hosts, and whose `script-src` directive lists only the Wallet origin.
6. WHEN the Owner adds a Counterparty_Host, THE Wallet SHALL accept only an absolute `https` origin, or an `http` origin on `localhost` during development, and SHALL store the origin in the Key_Store.
7. IF the Owner enters a Counterparty_Host that is not an absolute origin, uses a scheme other than `https` (or `http` on `localhost` during development), contains a path, query, fragment or credentials, or is longer than 253 characters, THEN THE Wallet SHALL reject the entry, SHALL show the Owner an error message indicating why the entry is invalid, and SHALL leave the stored Configured_Hosts unchanged.
8. WHEN the Owner deletes all Wallet data, THE Wallet SHALL remove the Owner_Key (the Wrapped_Key or the stored key), the Passkey record, the credentials and the Revocation_List from the Key_Store after the Owner confirms.
9. IF the Owner cancels the delete-all confirmation, or the removal fails before completing, THEN THE Wallet SHALL keep all Key_Store contents unchanged and SHALL show the Owner a message indicating that no data was deleted.

### Requirement 4: Signing through the Seal without exporting the key

**User Story:** As a developer, I want every signature to go through the Seal and a non-extractable key, so that the Wallet needs no custom cryptography.

#### Acceptance Criteria

1. WHEN the Seal calls `sign` on the Signer with a signing input, THE Signer SHALL produce a raw ES256 (IEEE P1363, 64-byte) signature over the UTF-8 bytes of that signing input with `crypto.subtle.sign`, on the Unlocked_Key in PRF_Mode or on the stored non-extractable Owner_Key in Policy_Mode, and SHALL return it as an unpadded base64url string. `crypto.subtle.sign` SHALL be invoked only by the Signer.
2. THE Wallet SHALL use a Signer for every signature it makes: issuing Binding_Credentials (`issueBinding`), issuing Mandate_Credentials (`issueMandate`), signing Owner_Challenges (`signChallenge`) and signing Proof_JWTs (`signProofJwt`). THE Signer SHALL expose as `publicJwk` the public JWK stored with the Owner_Key.
3. THE Wallet SHALL create Binding_Credentials, Mandate_Credentials, Challenge_Responses and revocation records only through Seal functions.
4. THE Wallet SHALL NOT implement hashing of credentials, SD-JWT or JWS construction, and SHALL NOT hold or build a `PrivateJwk`. The only cryptographic operations the Wallet performs itself are the WebCrypto calls for key generation, HKDF, AES-GCM wrap and unwrap, the SHA-256 of the relying party id and the ES256 signing in the Signer. The only encoding the Wallet performs is base64url, and it SHALL do this with `jose`.
5. WHEN the Unlock_Gate grants a pending signing operation, THE Signer SHALL produce exactly one signature for each step that the grant names, in the order the grant names them, and SHALL consume each step, so that a repeated call for the same step is rejected. A grant for one operation names one step. A grant for an approved challenge that requests a mandate names two steps, `challenge` then `mandate`.
6. IF the Signer is called without a granted Unlock_Gate result, with a grant whose steps are all used, with a step that is not the next step the grant names, with a grant that the Unlock_Gate did not issue, or with a grant older than 60 seconds, THEN THE Signer SHALL reject the call, SHALL NOT produce a signature, and SHALL leave the Owner_Key unchanged.
7. IF `crypto.subtle.sign` fails, the Owner_Key is missing from storage, or the grant holds no Unlocked_Key in PRF_Mode, THEN THE Signer SHALL reject the call with an error indicating that signing failed, SHALL NOT return a partial signature, and SHALL NOT cause the Wallet to create or substitute another key.
8. IF the Seal returns `invalid_signature` for an operation that used the Signer, THEN THE Wallet SHALL treat the operation as failed, SHALL store no credential, challenge response or revocation record from it, and SHALL show a message that signing failed.
9. WHEN a signing operation ends, whether it succeeded or failed, THE Wallet SHALL drop every reference to the Unlocked_Key and to the derived AES-GCM key when the last step of the grant ends or any step fails, so that the next operation needs a new Unlock_Gate result.
### Requirement 5: Receive a credential offer

**User Story:** As an Owner, I want to scan a QR code or open a link from the Registry, so that I can get my person credential.

#### Acceptance Criteria

1. WHEN the Owner opens the scan screen, THE Wallet SHALL request camera access and decode QR codes from the camera stream.
2. WHEN the camera stream shows a QR code that encodes an offer link, THE Wallet SHALL open the offer review screen with that offer within 2 seconds of the QR code being fully visible in the camera frame.
3. WHEN the Owner opens an `openid-credential-offer://` link registered to the Wallet, THE Wallet SHALL open the offer review screen with the offer from the link.
4. WHEN the Owner pastes an offer link into the offer field, THE Wallet SHALL open the offer review screen with that offer.
5. WHEN the Wallet reads an offer, THE Wallet SHALL parse it with a parser that accepts the form `openid-credential-offer://?credential_offer=<url-encoded JSON>` and the pre-authorized code grant `urn:ietf:params:oauth:grant-type:pre-authorized_code`.
6. THE Wallet SHALL provide a printer that serializes a parsed Credential_Offer back to an offer link, and FOR ALL valid Credential_Offers, parsing then printing then parsing SHALL produce an equal Credential_Offer (round-trip property).
7. IF the offer is malformed, lacks a `pre-authorized_code`, or requests a configuration id other than `PersonCredential`, THEN THE Wallet SHALL reject the offer, SHALL show a message that the offer is not valid, and SHALL make no network request and store no credential.
8. IF the offer link is longer than 8,192 characters, THEN THE Wallet SHALL reject the offer without parsing it and SHALL show a message that the offer is not valid.
9. IF the `credential_issuer` of the offer is not an origin in the Configured_Hosts, THEN THE Wallet SHALL reject the offer before any network request to that issuer and SHALL show the issuer origin in the message.
10. IF the camera permission is denied or no camera is available, THEN THE Wallet SHALL show the paste-a-link option on the scan screen and SHALL keep the paste-a-link option usable.

### Requirement 6: Issuer metadata

**User Story:** As an Owner, I want the Wallet to read the Registry's metadata, so that it calls the right endpoints.

#### Acceptance Criteria

1. WHEN the Owner accepts an offer, THE Wallet SHALL fetch the credential issuer metadata from `<credential_issuer>/.well-known/openid-credential-issuer`, where `<credential_issuer>` is the value in the offer.
2. WHEN the Wallet receives the issuer metadata, THE Wallet SHALL read the `credential_endpoint`, the `nonce_endpoint` and the authorization server location.
3. WHEN the Wallet has read the authorization server location, THE Wallet SHALL fetch the authorization server metadata and read the `token_endpoint`.
4. IF the `credential_issuer` value in the metadata differs from the `credential_issuer` of the offer, THEN THE Wallet SHALL abort the issuance before making any further request to the Registry, SHALL show a message indicating that the issuer does not match, and SHALL NOT store any credential or key material from this attempt.
5. IF the `credential_endpoint`, the `nonce_endpoint`, the authorization server location or the `token_endpoint` is on an origin outside the Configured_Hosts, THEN THE Wallet SHALL abort the issuance without sending any request to that origin and SHALL show a message indicating that the endpoint is not allowed.
6. IF the issuer metadata or authorization server metadata request fails, does not complete within 10 seconds, or returns a body that is not valid JSON, THEN THE Wallet SHALL abort the issuance, SHALL show a message indicating the cause of the failure, and SHALL show a retry option.
7. IF the issuer metadata or authorization server metadata is valid JSON but lacks the `credential_endpoint`, the `nonce_endpoint`, the authorization server location or the `token_endpoint`, THEN THE Wallet SHALL abort the issuance and SHALL show a message indicating which required value is missing.
8. WHEN the Owner selects the retry option, THE Wallet SHALL restart the issuance from the metadata fetch using the same offer, and SHALL allow at most 3 retries per offer.

### Requirement 7: OID4VCI pre-authorized code issuance

**User Story:** As an Owner, I want the Wallet to complete the issuance for me, so that I only confirm and unlock.

#### Acceptance Criteria

1. WHEN the Owner confirms the offer review screen, THE Wallet SHALL call the token endpoint with `grant_type` `urn:ietf:params:oauth:grant-type:pre-authorized_code` and the `pre-authorized_code` from the offer.
2. WHEN the token endpoint returns an access token, THE Wallet SHALL request a fresh nonce from the nonce endpoint with an HTTP POST.
3. WHEN the Wallet has an access token and a nonce, THE Wallet SHALL build the Proof_JWT with the Seal function `signProofJwt`, passing the Signer, the credential issuer as `audience` and the fetched nonce, so that the Proof_JWT has header `typ` `openid4vci-proof+jwt`, `alg` `ES256` and `kid` equal to the Owner_Did, and claims `aud`, `nonce` and `iat` equal to the current time in seconds.
4. WHEN the Wallet is about to call `signProofJwt`, THE Wallet SHALL first request an Unlock_Gate result and SHALL create the Signer for that call only after the Unlock_Gate returns success.
5. IF the Unlock_Gate returns a failure, is cancelled by the Owner, or returns no result within 60 seconds, THEN THE Wallet SHALL abort the issuance without signing, SHALL NOT call the credential endpoint, SHALL NOT store a credential and SHALL show an error indicating that unlock failed.
6. THE Wallet SHALL send the Proof_JWT exactly as `signProofJwt` returned it, without adding or changing any header or claim, so that it contains no `jwk`, `x5c`, `jku` or private key member.
7. WHEN the Wallet has a signed Proof_JWT, THE Wallet SHALL call the credential endpoint with the access token as a bearer token, `credential_configuration_id` `PersonCredential` and the Proof_JWT.
8. WHEN the credential endpoint returns a credential, THE Wallet SHALL store exactly one credential and SHALL show a success confirmation to the Owner.
9. IF the token endpoint, the nonce endpoint or the credential endpoint returns an error status, THEN THE Wallet SHALL abort the issuance, SHALL NOT store a credential and SHALL show the error code from the response.
10. IF the token endpoint, the nonce endpoint or the credential endpoint does not answer within 30 seconds or the network connection fails, THEN THE Wallet SHALL abort the issuance, SHALL NOT store a credential and SHALL show an error indicating that the issuer could not be reached.
11. IF the credential endpoint answers with a `use_fresh_nonce` or `invalid_nonce` error, THEN THE Wallet SHALL fetch a new nonce, create a new Signer after a new Unlock_Gate success, build a new Proof_JWT with `signProofJwt` and repeat the credential request at most one time.
12. IF the repeated credential request also returns an error, THEN THE Wallet SHALL abort the issuance, SHALL NOT store a credential and SHALL show the error code from the second response.
13. THE Wallet SHALL use each nonce in at most one Proof_JWT.
14. THE Wallet SHALL never reuse a pre-authorized code after the token endpoint answered the first request for it, whether the answer was a success or an error. A new issuance attempt SHALL require a new offer.

### Requirement 8: Verify and store the Person_Credential

**User Story:** As an Owner, I want the Wallet to check the credential before keeping it, so that I never store a forged one.

#### Acceptance Criteria

1. WHEN the credential endpoint returns a credential, THE Wallet SHALL verify it with the Seal against the Registry's public key, the Owner_Did as holder and the current time before storing it.
2. WHEN the Wallet verifies the Person_Credential, THE Wallet SHALL obtain the Registry's public key from the Registry's public key document within 10 seconds, and SHALL accept the key only if its `did:jwk` equals the Registry identifier pinned in the Wallet configuration.
3. WHEN verification succeeds and no stored Person_Credential exists for the same issuer, THE Wallet SHALL store the Person_Credential in the Key_Store and SHALL show a confirmation that the credential was stored.
4. IF the Seal verification fails for any reason (bad signature, wrong holder, expired, malformed), THEN THE Wallet SHALL discard the credential, SHALL NOT store it, SHALL leave any previously stored Person_Credential unchanged and SHALL show a message that names the Seal failure reason.
5. IF the Wallet cannot fetch the Registry's public key within 10 seconds, or the fetched key's `did:jwk` does not equal the pinned Registry identifier, THEN THE Wallet SHALL fail closed, SHALL NOT store the credential, SHALL leave any previously stored Person_Credential unchanged and SHALL show a message that names the failure (unreachable, timed out or identifier mismatch) with a retry option.
6. WHEN verification succeeds and a stored Person_Credential for the same issuer already exists, THE Wallet SHALL ask the Owner to confirm the replacement before changing the Key_Store.
7. IF the Owner declines the replacement, or does not respond to the confirmation within 60 seconds, THEN THE Wallet SHALL discard the new credential and SHALL keep the existing Person_Credential unchanged.
8. WHEN the Owner confirms the replacement, THE Wallet SHALL replace the older Person_Credential with the new one in a single operation, so that exactly one Person_Credential for that issuer remains in the Key_Store.

### Requirement 9: Show and delete the credential

**User Story:** As an Owner, I want to see my credential and remove it, so that I stay in control of my data.

#### Acceptance Criteria

1. WHILE a Person_Credential is stored, THE Wallet SHALL display on the credentials screen the name, the issuer and the expiry date of the Person_Credential, each as a separate labeled text field.
2. WHEN the Owner opens the credentials screen without a network connection, THE Wallet SHALL display the stored credentials from the Key_Store within 1000 ms and SHALL make no network request to render them.
3. IF the current time is later than the expiry of the Person_Credential, THEN THE Wallet SHALL mark the credential as expired on the credentials screen with a visible text label "expired" and SHALL keep the credential visible and deletable.
4. WHEN the Owner chooses to delete a credential and confirms in a dialog that names the credential, THE Wallet SHALL remove the credential from the Key_Store and, within 1000 ms, stop displaying it on the credentials screen.
5. IF the Owner dismisses the delete dialog, THEN THE Wallet SHALL keep the credential unchanged in the Key_Store and on the credentials screen.
6. WHILE no Person_Credential is stored, THE Wallet SHALL show an empty-state message with a button that opens the scan screen.
7. IF removing the credential from the Key_Store fails, THEN THE Wallet SHALL keep the credential displayed and stored, and SHALL show an error message indicating that the credential was not deleted.
8. IF the Key_Store cannot be read when the Owner opens the credentials screen, THEN THE Wallet SHALL show an error message indicating that credentials could not be loaded and SHALL NOT show the empty-state message.

### Requirement 10: Bind an agent

**User Story:** As an Owner, I want to scan my agent's QR code and bind it to me, so that third parties can tell it works for me.

#### Acceptance Criteria

1. WHEN the Owner opens the bind screen, THE Wallet SHALL start decoding QR codes from the camera stream and SHALL provide a text field that accepts a pasted Agent_Did of at most 2,048 characters as an alternative.
2. IF camera access is denied or no camera is available, THEN THE Wallet SHALL show a message indicating that the camera cannot be used and SHALL keep the pasted Agent_Did field available.
3. WHEN the Wallet reads an Agent_Did from a QR code or from pasted text, THE Wallet SHALL validate it with the Seal as a `did:jwk` with an ES256 P-256 public key and SHALL complete the validation within 1 second.
4. WHEN the Agent_Did is valid, THE Wallet SHALL show a confirmation screen titled "Bind this agent?" that displays the first 12 and last 6 characters of the Agent_Did separated by an ellipsis, the Owner's name from the Person_Credential, the expiry date of the binding, a Bind button and a Cancel button.
5. WHEN the Owner presses Bind, THE Unlock_Gate SHALL require a successful Passkey check before the Wallet issues the Binding_Credential.
6. IF the Passkey check fails or is cancelled, THEN THE Wallet SHALL issue no Binding_Credential, SHALL store nothing in the Key_Store, and SHALL show a message indicating that the binding was not confirmed while keeping the confirmation screen open.
7. WHEN the Unlock_Gate succeeds, THE Wallet SHALL issue the Binding_Credential with the Seal, signed with the Owner's key, with an expiry equal to the current time plus the validity chosen by the Owner.
8. WHEN the confirmation screen is shown, THE Wallet SHALL offer validity choices of exactly 1, 7 and 30 days and SHALL preselect 30 days, so that no Binding_Credential expires later than 30 days after the current time.
9. WHEN the Wallet issues a Binding_Credential, THE Wallet SHALL store it with its credential id, Agent_Did and expiry in the Key_Store and SHALL show it with a Copy action and a Share action so that the Owner can pass it to the agent.
10. IF storing the Binding_Credential in the Key_Store fails, THEN THE Wallet SHALL show a message indicating that the binding was not saved and SHALL NOT present the credential as bound.
11. IF the Agent_Did equals the Owner_Did, THEN THE Wallet SHALL reject the binding, SHALL issue no credential, and SHALL show a message that the Owner cannot bind their own key as an agent.
12. IF the Agent_Did is malformed or is not an ES256 P-256 `did:jwk`, THEN THE Wallet SHALL reject it, SHALL issue no credential, and SHALL show a message that the QR code is not an agent.
13. WHEN the Owner presses Cancel, THE Wallet SHALL issue no credential, SHALL store nothing in the Key_Store, and SHALL return to the previous screen.
14. IF the Wallet holds no Person_Credential, THEN THE Wallet SHALL still allow the binding and SHALL show the Owner name as "unknown" on the confirmation screen.

### Requirement 11: Approve or deny an owner challenge

**User Story:** As an Owner, I want to see what my agent wants to do and approve it with my fingerprint, so that a thief with my chat account cannot act as me.

#### Acceptance Criteria

1. WHEN the Wallet receives an Owner_Challenge through a QR code, a link or the configured challenge channel, THE Wallet SHALL validate it and, if valid, show it in the list of pending challenges within 1 second of receipt.
2. WHILE an Owner_Challenge is pending, THE Wallet SHALL display its audience, its purpose, the action the agent wants to do and the time remaining before its expiry, and SHALL update the remaining time at least once per second.
3. WHEN the Owner presses Approve on a pending, unexpired Owner_Challenge, THE Unlock_Gate SHALL require a successful Passkey check before the Wallet signs the Owner_Challenge. IF the Owner_Challenge requests a mandate, the Owner SHALL have confirmed the mandate limits first (Requirement 12), and the Unlock_Gate SHALL run one Passkey check that covers both signatures.
4. IF the Passkey check fails, is cancelled by the Owner, or does not complete within 60 seconds, THEN THE Wallet SHALL produce no signature, SHALL keep the challenge pending if it has not expired, and SHALL show a message that the approval did not complete.
5. WHEN the Unlock_Gate succeeds, THE Wallet SHALL produce the Challenge_Response with the Seal, SHALL mark the challenge as approved, and SHALL make the response available to the requester as specified by the challenge transport.
6. WHEN the Owner presses Deny, THE Wallet SHALL mark the challenge as denied, SHALL produce no signature and SHALL notify the requester of the denial if the challenge transport allows it.
7. WHEN the Owner_Challenge reaches its expiry while pending, THE Wallet SHALL mark it as expired and SHALL disable Approve within 1 second.
8. IF the Owner_Challenge is expired at the moment the Owner presses Approve, THEN THE Wallet SHALL refuse to sign, SHALL not start a Passkey check, and SHALL show a message that the challenge expired.
9. IF the nonce of an Owner_Challenge was already approved, denied or expired in this Wallet, THEN THE Wallet SHALL refuse to sign it, SHALL refuse to list it as pending again, and SHALL show a message that the challenge was already used.
10. IF the Owner_Challenge is malformed, or lacks a nonce, an audience, a purpose or an expiry, THEN THE Wallet SHALL reject it, SHALL not list it as pending, SHALL produce no signature, and SHALL show a message that the challenge is not valid.
11. IF the Key_Store cannot record the outcome of an approval, THEN THE Wallet SHALL not release the Challenge_Response and SHALL show a message that the approval could not be saved.
12. THE Wallet SHALL record every approved, denied and expired challenge with time, audience and purpose in the activity log in the Key_Store.

### Requirement 12: Issue a mandate on approval

**User Story:** As an Owner, I want to give my agent a mandate with clear limits when I approve, so that it can only do what I allowed.

#### Acceptance Criteria

1. WHEN the Owner opens a pending Owner_Challenge that requests a mandate, THE Wallet SHALL show the mandate limit form on the same decision screen as the challenge, with the action, the counterparty, the maximum duration in minutes, the not-before date and the not-after date, filled from the challenge for each value the challenge provides and left empty for each value it does not provide.
2. THE Wallet SHALL keep the Approve control disabled until the Owner has explicitly confirmed each of the five mandate limit fields, including fields prefilled from the challenge.
3. WHEN the Owner has confirmed the limits and presses Approve, THE Unlock_Gate SHALL run a single Passkey check that grants exactly two signatures and nothing else: the Challenge_Response first, the Mandate_Credential second. WHEN that check succeeds, THE Wallet SHALL sign the Owner_Challenge with the Seal, then issue the Mandate_Credential with the Seal for the Agent_Did of the requesting agent.
4. IF the maximum duration is not an integer from 1 to 1440 minutes inclusive, THEN THE Wallet SHALL reject the form, SHALL issue no Mandate_Credential, and SHALL show that the maximum duration field is invalid.
5. WHEN the Wallet issues a Mandate_Credential, THE Wallet SHALL set the mandate expiry to a time that is not later than the not-after date.
6. WHEN the Wallet issues a Mandate_Credential, THE Wallet SHALL store it in the Key_Store with its credential id, limits and expiry, and SHALL show the Owner a confirmation that the mandate was issued.
7. IF the not-after date is not later than the not-before date, or the not-after date is not in the future, THEN THE Wallet SHALL reject the form, SHALL issue no Mandate_Credential, and SHALL show which date field is invalid.
8. IF the Seal rejects the limits or the issuance, THEN THE Wallet SHALL issue no Mandate_Credential, SHALL store nothing in the Key_Store, and SHALL show the Seal failure reason.
9. IF the requesting agent has no stored Binding_Credential in the Wallet, THEN THE Wallet SHALL warn the Owner that the agent is not bound and SHALL keep the Approve control disabled until the Owner gives a second explicit confirmation, separate from the confirmations in criterion 2.
10. IF the Unlock_Gate fails or is cancelled, THEN THE Wallet SHALL issue no Mandate_Credential, SHALL store nothing in the Key_Store, and SHALL keep the form open with the Owner's entered values so the Owner can retry.
11. THE Wallet SHALL release the Challenge_Response and store the Mandate_Credential together, in one Key_Store transaction, only if both signatures succeed. IF either signature fails, THEN THE Wallet SHALL release no Challenge_Response, store no Mandate_Credential, and keep the Owner_Challenge pending if it has not expired.

### Requirement 13: Revoke a binding or a mandate

**User Story:** As an Owner, I want to revoke an agent or a mandate at any time, so that a lost or misbehaving agent stops working.

#### Acceptance Criteria

1. WHILE Binding_Credentials or Mandate_Credentials are stored, THE Wallet SHALL list every one of them on the agents screen with its id, kind, Agent_Did, expiry timestamp and a status of exactly one of active, expired or revoked.
2. WHEN the Owner chooses Revoke and confirms in a dialog that names the credential by id and kind, THE Unlock_Gate SHALL require a Passkey check before the Wallet changes the Revocation_List.
3. WHEN the Unlock_Gate succeeds, THE Wallet SHALL add the credential id to the Revocation_List with the Seal, SHALL store the updated Revocation_List in the Key_Store, and SHALL change the status of that credential on the agents screen to revoked.
4. IF the Passkey check fails, is cancelled or does not complete within 60 seconds, THEN THE Wallet SHALL keep the Revocation_List unchanged and SHALL show a message that the revocation was not applied.
5. WHEN the Wallet updates the Revocation_List, THE Wallet SHALL display the serialized Revocation_List so that the Owner can copy or export it.
6. WHEN the Wallet changes the Revocation_List, THE Wallet SHALL produce the updated list with the Seal and SHALL store it in the Key_Store as the Owner's local revocation record. Publishing the list belongs to the future Gatekeeper spec and is outside the Wallet.
7. THE Wallet SHALL NOT send the Revocation_List to any host.
8. WHEN the Owner revokes a Binding_Credential, THE Wallet SHALL offer to also revoke every stored Mandate_Credential issued for the same Agent_Did, and SHALL add those mandate ids to the Revocation_List only after the Owner accepts the offer.
9. THE Wallet SHALL serialize and parse the Revocation_List with the Seal, and FOR ALL Revocation_Lists, serializing then parsing then serializing SHALL produce an equal list (round-trip property).
10. WHEN the same credential id is revoked a second time, THE Wallet SHALL leave the Revocation_List unchanged (idempotence).
11. WHEN the Wallet adds an id to the Revocation_List, THE Wallet SHALL keep every id that was already in the list.
12. IF the Owner dismisses the revoke dialog, THEN THE Wallet SHALL keep the Revocation_List unchanged and SHALL not request a Passkey check.
13. IF the stored Revocation_List cannot be parsed, THEN THE Wallet SHALL keep the damaged data untouched, SHALL show a message that the list is damaged and SHALL disable revocation until the Owner chooses to reset it after a confirmation.

### Requirement 14: Halloween look and mobile layout

**User Story:** As an Owner, I want a friendly, playful Wallet that is easy to use with one thumb, so that approvals feel simple.

#### Acceptance Criteria

1. THE Wallet SHALL render every screen without horizontal scrolling at every viewport width from 360 to 1920 CSS pixels.
2. THE Wallet SHALL give every interactive control a touch target of at least 48 by 48 CSS pixels.
3. THE Wallet SHALL show at least one ghost, pumpkin or mask illustration on each of the following screens: onboarding, approval, binding, mandate and revocation. THE Wallet SHALL apply a Halloween color theme in the style defined by the product steering.
4. THE Wallet SHALL NOT use demonic or occult imagery or wording, including the terms "pact", "possession", "summoning", "witchcraft", "ritual", "curse" and "spell", in any screen, label or message.
5. THE Wallet SHALL label the agent binding step with the word "binding" on every screen, button and message that refers to that step.
6. THE Wallet SHALL limit each UI text element to at most 20 words, with the exception of error and explanation messages, which are limited to 30 words, and SHALL write all UI text in English.
7. THE Wallet SHALL keep a text contrast ratio of at least 4.5 to 1 for body text and at least 3 to 1 for large text (at least 24 CSS pixels, or at least 18.66 CSS pixels in bold), measured against the background it is drawn on.
8. THE Wallet SHALL provide a non-empty accessible name for every button, every image that carries meaning and every form field. THE Wallet SHALL mark purely decorative images as hidden from assistive technology.
9. WHILE a request or a Passkey prompt is in progress, THE Wallet SHALL show a progress indicator and SHALL disable the button that started it until the request or prompt succeeds, fails or is cancelled.
10. WHEN the Wallet shows a decision to Approve, Bind or Revoke, THE Wallet SHALL present a primary button labeled with the specific action ("Approve", "Bind" or "Revoke") and a separate secondary button labeled "Cancel" or "Deny". THE Wallet SHALL give the two buttons different labels.
11. IF a request or a Passkey prompt fails or is cancelled, THEN THE Wallet SHALL remove the progress indicator, re-enable the button that started it within 500 milliseconds, keep the data already entered, and show a message that states the failure reason.

### Requirement 15: Installable PWA and offline use

**User Story:** As an Owner, I want to install the Wallet and open it without a connection, so that I can always see my credentials.

#### Acceptance Criteria

1. THE Wallet SHALL serve a web app manifest with a name of 1 to 45 characters, a short name of 1 to 12 characters, a start URL within the Wallet's own origin, `display` set to `standalone`, a theme color, and icons of 192x192 and 512x512 pixels, including at least one icon with the maskable purpose.
2. WHEN the Wallet completes its first successful load, THE Wallet SHALL register a Service_Worker that precaches the application shell, so that the shell is available offline within 10 seconds of the Service_Worker activating.
3. WHEN the Wallet loads without a network connection after a first successful load, THE Wallet SHALL start within 3 seconds and SHALL show the stored credentials, bindings and mandates from the Key_Store.
4. WHILE the Wallet has no network connection, THE Wallet SHALL show an offline indicator and SHALL disable functions that need the network (issuance).
5. WHEN the network connection returns, THE Wallet SHALL hide the offline indicator and SHALL re-enable the disabled functions within 2 seconds.
6. THE Service_Worker SHALL NOT cache responses from the Registry or the Counterparty_Hosts.
7. WHEN a new version of the Wallet is available, THE Wallet SHALL tell the Owner and SHALL apply the update only after the Owner accepts.
8. IF the Owner dismisses the update notice, THEN THE Wallet SHALL keep running the current version, SHALL NOT reload the page, and SHALL show the notice again on the next load.
9. WHEN the Wallet runs in a browser that allows installation, THE Wallet SHALL offer an install button.
10. WHEN the Wallet is already installed or is running in standalone display mode, THE Wallet SHALL hide the install button.

### Requirement 16: Property-based security tests

**User Story:** As a developer, I want the security rules of the Wallet expressed as properties, so that regressions are caught automatically.

#### Acceptance Criteria

1. THE Wallet test suite SHALL include a property test with fast-check, in a file named `*.property.test.ts`, that checks FOR ALL generated Owner_Keys that the private `CryptoKey` available to the Signer (the stored key in Policy_Mode, the Unlocked_Key in PRF_Mode) has `extractable` equal to `false`, that `exportKey` on it rejects, and that its usages are exactly `["sign"]`.
2. THE Wallet test suite SHALL include a property test that checks FOR ALL generated audiences, nonces and issue times that a Proof_JWT built by the Wallet verifies against the public key of the stored Owner_Key, contains the given nonce and the given audience, has the given issue time as its issued-at claim, and has `kid` equal to the Owner_Did.
3. THE Wallet test suite SHALL include a property test that checks FOR ALL Proof_JWTs built by the Wallet and FOR ALL generated public keys that differ from the public key of the stored Owner_Key that verification fails.
4. THE Wallet test suite SHALL include a property test that checks FOR ALL Revocation_Lists of 0 to 100 entries and FOR ALL credential ids that serializing, then parsing, then serializing the list yields an equal list, that adding an id twice yields a list equal to adding it once, and that adding an id keeps every earlier id in the list.
5. THE Wallet test suite SHALL include a property test that checks FOR ALL generated credential offers that parsing, then printing, then parsing yields an equal offer, and that FOR ALL generated malformed offer strings (including empty strings and strings of up to 10,000 characters) parsing returns a rejection result and does not throw.
6. THE Wallet test suite SHALL include a property test that checks FOR ALL generated sequences of 0 to 50 Signer calls, each either preceded by a granted Unlock_Gate result, preceded by a denied Unlock_Gate result, or preceded by no Unlock_Gate result, that a signature is produced only for calls preceded by a granted result, and that each granted result allows exactly one signature, so a second signing call after the same grant is rejected, and that a grant for an approved challenge that requests a mandate allows exactly two signatures, the challenge first and the mandate second, and rejects a third signature, a repeated step and any other order.
7. THE Wallet test suite SHALL include a property test that checks FOR ALL generated Owner_Challenges that are expired (current time at or after the expiry time) or already used that the Wallet produces no Challenge_Response, returns a rejection result, and does not invoke the Unlock_Gate.
8. THE Wallet test suite SHALL include a property test that checks FOR ALL generated Agent_Dids and validity durations from 1 second to 30 days that a Binding_Credential issued by the Wallet passes Seal verification, binds the given Agent_Did, and has an expiry no later than 30 days after the issue time.
9. THE Wallet test suite SHALL include a property test that checks FOR ALL generated validity durations greater than 30 days that the Wallet refuses to issue a Binding_Credential and returns a rejection result.
10. THE Wallet test suite SHALL include a unit test, with the WebAuthn API replaced by a test double, that checks that the Unlock_Gate selects PRF_Mode when the authenticator returns a PRF output and selects Policy_Mode when it does not, and that the Policy_Mode notice is shown only in Policy_Mode.
11. THE Wallet test suite SHALL include a property test that checks FOR ALL generated PRF outputs, that a key wrapped under a key derived from the PRF output unwraps under the same PRF output to a non-extractable key whose signatures verify under the stored public JWK, that unwrapping with any different PRF output fails, that the Key_Store record written in PRF_Mode contains no `CryptoKey` of type `private` and no bytes that import as a private key (`pkcs8` or JWK with `d`), and that the Wrapped_Key differs for two wraps of the same key (fresh IV).
12. WHEN `pnpm --filter @trick-or-trust/wallet test` is run, THE Wallet test suite SHALL execute every property test with at least 100 generated cases and SHALL exit with a non-zero status if any property test fails.

### Requirement 17: End-to-end test against the real Registry

**User Story:** As a developer, I want a test that runs the Wallet's issuance code against the real Registry, so that I know the two agree.

#### Acceptance Criteria

1. THE Wallet test suite SHALL include an end-to-end test that starts the real `apps/registry` application in process with its in-memory store, a stubbed GitHub client and a fixed clock, using the Registry's test helpers.
2. WHEN the end-to-end test runs the nominal issuance flow, THE Wallet issuance code SHALL read the Registry's metadata, redeem a pre-authorized code, fetch a nonce, send a Proof_JWT signed through the Signer with a non-extractable Owner_Key (the Unlocked_Key in PRF_Mode, the stored key in Policy_Mode) and receive a Person_Credential, with every Registry call made through the Registry's HTTP interface and with no direct calls into Registry internals.
3. WHEN the end-to-end test receives the Person_Credential, THE test SHALL verify it with the Seal, SHALL check that the holder equals the Owner_Did, and SHALL check that the name equals the stubbed GitHub name.
4. WHEN the end-to-end test redeems a pre-authorized code a second time, THE test SHALL check that the Registry rejects the second redemption and that the Wallet stores no additional Person_Credential.
5. WHEN the end-to-end test sends a Proof_JWT containing a nonce that was already used, THE test SHALL check that the Registry rejects the request and that the Wallet stores no Person_Credential from it.
6. IF the Registry returns a Person_Credential with an invalid signature, THEN THE test SHALL check that the Wallet rejects it, stores no Person_Credential, and reports an issuance failure to the caller.
7. WHERE WebAuthn is replaced by a test double, THE end-to-end test SHALL configure the double to grant the Unlock_Gate in the nominal flow, and SHALL check that the nominal flow then produces a Proof_JWT and a stored Person_Credential. THE test SHALL run the nominal flow once in PRF_Mode (the double returns a PRF output) and once in Policy_Mode (the double returns none).
8. IF the test double denies the Unlock_Gate, THEN THE end-to-end test SHALL check that the Wallet produces no Proof_JWT, sends no credential request to the Registry, and stores no Person_Credential.
9. THE end-to-end test SHALL run with all outbound network connections to hosts outside the test process blocked or absent, and SHALL pass without any such connection being attempted.

### Requirement 18: Project integration and documentation

**User Story:** As a maintainer, I want the Wallet to follow the repository conventions, so that the monorepo stays consistent.

#### Acceptance Criteria

1. THE Wallet SHALL live in `apps/wallet` as the pnpm workspace package `@trick-or-trust/wallet`, with scripts `build`, `typecheck` and `test`.
2. WHEN `pnpm --filter @trick-or-trust/wallet typecheck` is run, THE Wallet SHALL compile with TypeScript `strict` mode and report 0 type errors.
3. WHEN `pnpm --filter @trick-or-trust/wallet build` is run on a clean checkout, THE Wallet SHALL finish with exit code 0 and produce an installable PWA build output.
4. WHEN `pnpm --filter @trick-or-trust/wallet test` is run, THE Wallet SHALL run all `*.test.ts` and `*.property.test.ts` files in the package once (no watch mode) and exit with code 0 only if every test passes.
5. THE Wallet SHALL import credential logic only from `@trick-or-trust/seal`, and THE Seal SHALL import 0 modules from the Wallet.
6. THE Wallet SHALL keep unit tests next to the code as `*.test.ts` and property-based tests as `*.property.test.ts`.
7. THE Wallet SHALL read all configuration (Registry origin, pinned Registry identifier, Counterparty_Hosts) from build-time or runtime configuration, and THE Wallet repository SHALL contain 0 committed secrets.
8. IF a required configuration value (Registry origin or pinned Registry identifier) is missing or malformed at startup, THEN THE Wallet SHALL refuse to start the affected flow, preserve existing stored keys and credentials unchanged, and show an error indicating which value is missing or invalid.
9. THE Wallet README SHALL describe 3 topics: how to run the Wallet locally, how to install it on a phone, and how to configure the Registry origin.
10. THE Wallet project SHALL record each Kiro feature used for the Wallet (spec, steering, hooks, property-based tests) in `docs/kiro-usage.md`, with at least one line per feature naming what it was used for.
11. THE Wallet SHALL declare every library dependency in `package.json` with an exact version (no `^`, `~` or range operators), and each package name and version SHALL be verified against the package registry before it is added.
