# Requirements Document

## Introduction

The Guard is the "I am your owner" link of the Trick or Trust chain. A Kiro agent (Kiro Crew bot, Kiro CLI or Kiro IDE) must not run a sensitive tool call until its Owner approves that call with a signature made in the Owner's Wallet.

This single combined spec covers four deliverables:

1. `apps/relay`: a small Hono service that carries challenges and responses between the Guard and the Wallet. The Relay is an untrusted transport. Security never depends on it.
2. `packages/guard`: a Kiro `PreToolUse` hook command that classifies tool calls with a configurable policy, asks the Owner to approve sensitive calls, verifies the answer with the Seal, and exits 0 (allow) or 2 (deny). Ready-to-use hook configs for Kiro IDE, Kiro CLI and Kiro Crew are included.
3. Agent identity CLI (in `packages/guard`): creates the agent key pair, shows the agent `did:jwk` as a QR code for binding, and stores the Binding_Credential received through the Relay.
4. Wallet change (in `apps/wallet`): after the Owner approves a challenge that came with a Relay link, the Wallet posts the signed response to that Relay. The Wallet also delivers a Binding_Credential to the agent through the Relay.

For Kiro Crew, the Guard runs as a hook of the Crew Hooks page, which gates every permission request on every backend and every turn that admits tools, including Telegram and WhatsApp channel turns. The Guard covers the calls that reach Crew's permission gate. Tools pre-approved in the running agent's `allowedTools` (and MCP tools with `autoApprove`) never reach that gate, so the spec also ships a custom agent spec with read-only `allowedTools` and documents the remaining gap in the threat model.

All cryptography is done by `@trick-or-trust/seal` (`createChallenge`, `verifyChallengeResponse`, `verifyBinding`). No custom cryptography is written. Verification never calls an LLM. The system fails closed: any error, timeout or invalid response denies the action.

The structure steering asks for one spec per package or app. The user asked for one combined spec named `guard`, so this spec covers `apps/relay`, `packages/guard`, the agent identity CLI and the Wallet change.

## Glossary

- **Seal**: The package `@trick-or-trust/seal`. It creates challenges, signs and verifies challenge responses and credentials, and verifies bindings.
- **Guard**: The hook command in `packages/guard` that decides whether a tool call is allowed. It is a deterministic program and calls no LLM.
- **Hook_Input**: The JSON document Kiro writes to the Guard's standard input for a `PreToolUse` event. It contains `tool_name` and `tool_input`, and optionally a session identifier named `session_key` or `session_id`. Kiro Crew sends `tool_name` as the display title of the call (for example `Write File`; for a shell call, the command text with the prefix `Running: ` removed) and `tool_input` as JSON. The canonical tool id is not part of the Hook_Input under Kiro Crew.
- **Crew_Hooks_File**: The Kiro Crew Hooks-page file `hooks.json`. Its schema (Crew `hooks.py`, class `ScriptHook`) is `{"hooks":[{"id","name","event","matcher","command","timeout","enabled"}]}`, with `timeout` in seconds and a maximum of 300 (`HOOK_TIMEOUT_MAX`). A hook in the Crew_Hooks_File fails closed: any exit code other than 0, a crash or a timeout blocks the tool call.
- **Crew_Permission_Gate**: The point in Kiro Crew where a tool call asks for permission. A `PreToolUse` hook of the Crew_Hooks_File runs at this point for every backend and every turn that admits tools, including Telegram and WhatsApp channel turns, before Crew's own approval and also when `/yolo` auto-approve is on.
- **Pre_Approved_Tool**: A tool that never reaches the Crew_Permission_Gate because it is listed in the `allowedTools` of the running agent, or because it belongs to an MCP server with `autoApprove` while the Crew setting `mcp.honour_auto_approve` is on. Crew's default agent `kirocrew.json` pre-approves `web_fetch`, `web_search` and the whole `@kirocrew-core` server, which includes `send_message`.
- **Agent_Spec**: The custom Crew agent spec `trick-or-trust.json` shipped in `packages/guard`, whose `allowedTools` contains only Read_Only_Tools.
- **Crew_Canonical_Id**: The canonical tool id that a Crew hook matcher is compared with, in addition to the call title and the MCP server name (for example `execute_bash` and `fs_write`).
- **Assume_Sensitive_Flag**: The Guard command-line flag `--assume-sensitive`. WHILE the flag is set, the Guard skips the Policy and treats every call that reaches it as a Sensitive_Call.
- **Guard_Env_File**: The file that holds the Guard environment variables. Its path is given by the variable `TTT_GUARD_ENV_FILE` and defaults to `%USERPROFILE%\.trick-or-trust\guard.env` (`$HOME/.trick-or-trust/guard.env` on POSIX systems).
- **Workspace_Root**: The directory that the Policy treats as the workspace. It comes from the `TTT_WORKSPACE_ROOT` variable, which is read from the Guard_Env_File or the process environment, and falls back to the current working directory of the Guard.
- **Governance_Ceiling**: An administrator-controlled Crew governance setting that limits which agents and tools a Crew user may use. It is the only mechanism that closes the Pre_Approved_Tool gap and the `/agent` switch gap.
- **Policy**: The Guard's configuration that maps a tool call to `sensitive` or `not_sensitive`.
- **Sensitive_Call**: A tool call that the Policy classifies as `sensitive`. Examples: writes outside the workspace, package installs, network commands, sending messages.
- **Owner**: The human who owns the agent and approves Sensitive_Calls on their phone.
- **Wallet**: The PWA in `apps/wallet` that holds the Owner's key and signs challenge responses.
- **Relay**: The Hono service in `apps/relay`. It is an untrusted transport for challenges, responses and Binding_Credentials.
- **Relay_Origin**: The scheme, host and port of a Relay deployment, for example `https://relay.example.com`.
- **Wallet_Host_Allow_List**: The Wallet's existing list of allowed origins (module `apps/wallet/src/hosts.ts`). The Wallet contacts only origins on this list.
- **Challenge**: The Seal `Challenge` object (`nonce`, `audience`, `purpose`, `expiresAt`). Its lifetime is at most 300 seconds.
- **Challenge_Response**: The Seal `ChallengeResponse` object, a JWS signed with the Owner key.
- **Challenge_Id**: An unguessable identifier the Relay assigns to a stored Challenge.
- **Approval_Link**: A URL sent to the Owner that opens the Wallet on a Challenge. It contains the Relay_Origin and the Challenge_Id.
- **Owner_Notifier**: The Guard component that sends the Approval_Link to the Owner through the Telegram Bot API.
- **Binding_Credential**: The SD-JWT VC that binds the agent key to the Owner key, verified with the Seal `verifyBinding`.
- **Owner_Key**: The Owner public key taken from a verified Binding_Credential.
- **Agent_Key_Store**: The file or directory outside the repository where the Agent_CLI keeps the agent private key and the Binding_Credential.
- **Agent_CLI**: The command-line tool in `packages/guard` for agent identity.
- **Agent_Did**: The `did:jwk` identifier of the agent public key.
- **Binding_Offer**: A pairing record on the Relay used to deliver a Binding_Credential to the agent. It is addressed by the Agent_Did and a pairing code.
- **Time_Budget**: The time the Guard may still spend on a Sensitive_Call, computed as the lesser of 280 seconds and (290 seconds minus the seconds elapsed since the Guard started minus a Safety_Margin of 10 seconds). Kiro Crew kills a hook at 300 seconds, so the Guard exits within 290 seconds of starting.
- **Owner_Fingerprint**: A short text derived deterministically from an Owner `did:jwk`: the first 16 hexadecimal characters of the SHA-256 hash of the `did:jwk` string, in upper case, split into 4 groups of 4 characters separated by hyphens (for example `A1B2-C3D4-E5F6-0718`). It is computed by one function exported by the Seal and used by both the Wallet and the Agent_CLI.
- **Person_Credential**: The person credential the Registry issues to the Owner and the Wallet stores. The Wallet must hold one that is not expired (expiresAt later than the current time of the injected clock) before it signs a Binding_Credential.
- **Pinned_Owner**: The Owner `did:jwk` given to the Agent_CLI `bind` command with the optional `--owner <did:jwk>` flag. A Binding_Credential for any other Owner is rejected.
- **Read_Only_Tool**: A tool of Kiro IDE, Kiro CLI or Kiro Crew that only reads or searches and changes nothing. The default Policy lists `readFile`, `readCode`, `grepSearch`, `fileSearch`, `listDirectory`, `getDiagnostics`, `fs_read`, `grep` and `glob`.
- **Nonce_Store**: The Seal nonce store that makes each Challenge single-use.
- **Deny_Reason**: A short human-readable text of at most 160 characters that the Guard writes to standard error when it exits with code 2.
- **Pairing_Code_Header**: The HTTP request header `X-Pairing-Code` that carries the pairing code of a Binding_Offer.

## Requirements

### Requirement 1: Relay challenge submission

**User Story:** As a Guard, I want to post a Challenge to the Relay and get an id back, so that the Wallet can fetch it later.

#### Acceptance Criteria

1. WHEN the Guard posts a valid Challenge to the Relay, THE Relay SHALL store the Challenge and return a Challenge_Id generated with at least 128 bits of randomness, so that two Challenges posted in succession receive different Challenge_Ids.
2. IF a posted Challenge lacks any of the fields `nonce`, `audience`, `purpose` or `expiresAt`, or any of these fields does not match its Seal field type, THEN THE Relay SHALL reject the request with status 400, SHALL NOT store the Challenge, and SHALL return an error indicating that the Challenge is malformed.
3. IF a posted Challenge has an `expiresAt` more than 300 seconds after the Relay's current time, THEN THE Relay SHALL reject the request with status 400, SHALL NOT store the Challenge, and SHALL return an error indicating that the expiry is too far in the future.
4. IF a posted Challenge has an `expiresAt` at or before the Relay's current time, THEN THE Relay SHALL reject the request with status 400, SHALL NOT store the Challenge, and SHALL return an error indicating that the Challenge is already expired.
5. THE Relay SHALL store the Challenge exactly as received, with no fields added, removed or modified, and SHALL NOT store private keys, tokens or other secrets.
6. WHEN the Relay stores a Challenge, THE Relay SHALL make the stored entry unavailable for retrieval from the Challenge `expiresAt` onward.
7. IF a posted Challenge is rejected, THEN THE Relay SHALL leave previously stored Challenges unchanged and SHALL NOT return a Challenge_Id.

### Requirement 2: Relay challenge retrieval by the Wallet

**User Story:** As an Owner, I want my Wallet to fetch the pending Challenge through a link, so that I can see what the agent wants to do before approving.

#### Acceptance Criteria

1. WHEN the Wallet requests a Challenge by Challenge_Id and the current time is earlier than the Challenge's `expiresAt`, THE Relay SHALL return the stored Challenge unchanged, with every field identical to the value stored at creation.
2. IF the Challenge_Id is unknown, THEN THE Relay SHALL return status 404 and an error body that does not reveal whether the Challenge_Id ever existed.
3. IF the current time is equal to or later than the Challenge's `expiresAt`, THEN THE Relay SHALL return status 404, delete the stored entry, and return the same error body as for an unknown Challenge_Id.
4. WHILE a Challenge has not expired and no response has been accepted for it, THE Relay SHALL return the same Challenge for every retrieval, with no limit on the number of retrievals.
5. IF a response has been accepted for the Challenge, THEN THE Relay SHALL return status 404 for every later retrieval of that Challenge_Id, with the same error body as for an unknown Challenge_Id.
6. WHEN the Relay returns a response to a Challenge retrieval, whether the Challenge or an error, THE Relay SHALL include the header `Cache-Control: no-store`.
7. IF the Relay cannot read the Challenge store, THEN THE Relay SHALL fail closed by returning an error status other than 2xx and no Challenge content, and SHALL leave the stored entry unchanged.

### Requirement 3: Relay response submission and single use

**User Story:** As a Wallet, I want to post my signed response to the Relay, so that the Guard can receive it.

#### Acceptance Criteria

1. WHEN the Wallet posts a Challenge_Response for a stored Challenge_Id before the Challenge `expiresAt`, THE Relay SHALL store the Challenge_Response and return status 202.
2. IF a Challenge_Response has already been stored for the Challenge_Id, THEN THE Relay SHALL reject any further response for that Challenge_Id with status 409 and keep the first stored response unchanged.
3. IF the Challenge_Id is unknown, or the current time is at or after the Challenge `expiresAt`, THEN THE Relay SHALL reject the response with status 404 and store nothing.
4. IF the posted Challenge_Response body is empty or is not well-formed, THEN THE Relay SHALL reject it with status 400, store nothing, and leave the stored Challenge unchanged so the Wallet can post a corrected response before `expiresAt`. A body larger than 8 KiB is rejected with status 413 under Requirement 5.
5. THE Relay SHALL NOT verify signatures and SHALL NOT decide whether an action is allowed.
6. WHEN a stored Challenge_Response is delivered to the Guard, THE Relay SHALL delete the stored Challenge and the stored Challenge_Response, so that any later post or fetch for the same Challenge_Id is treated as unknown (status 404).
7. IF the Relay cannot store the Challenge_Response, THEN THE Relay SHALL return status 500 or 503, keep no partial response, and leave the stored Challenge unchanged.

### Requirement 4: Relay long-poll for the Guard

**User Story:** As a Guard, I want to long-poll the Relay for the response, so that I learn the Owner's decision without busy waiting.

#### Acceptance Criteria

1. WHEN the Guard polls for a known Challenge_Id and a Challenge_Response is stored, THE Relay SHALL return the Challenge_Response with status 200 within 1 second of receiving the poll.
2. WHEN the Guard polls for a known, unexpired Challenge_Id and no Challenge_Response is stored, THE Relay SHALL hold the request open until a Challenge_Response is stored, the Challenge expires, or 25 seconds pass, whichever happens first.
3. WHEN a Challenge_Response is stored while a poll for its Challenge_Id is being held open, THE Relay SHALL return that Challenge_Response with status 200 to the held request within 1 second of storing it.
4. IF 25 seconds pass without a Challenge_Response and the Challenge has not expired, THEN THE Relay SHALL return status 204 with an empty body so that the Guard polls again.
5. IF the Challenge expires before a Challenge_Response arrives, THEN THE Relay SHALL return status 410 within 1 second of the expiry time, including for a poll that was being held open at the moment of expiry.
6. IF the Challenge_Id is unknown, THEN THE Relay SHALL return status 404 immediately and SHALL NOT hold the request open.
7. IF the Guard disconnects while its poll is held open, THEN THE Relay SHALL release that held request and SHALL keep any stored Challenge_Response available for the next poll.
8. WHEN the Relay returns a Challenge_Response, THE Relay SHALL include the header `Cache-Control: no-store`.

### Requirement 5: Relay limits and hardening

**User Story:** As a Relay operator, I want size limits and rate limits, so that the public service cannot be abused cheaply.

#### Acceptance Criteria

1. IF a request body is larger than 8 KiB (8,192 bytes), THEN THE Relay SHALL reject the request with status 413, SHALL NOT store any data from that request, and SHALL NOT parse the body beyond the first 8,192 bytes.
2. IF a request body is not valid JSON or does not match the expected shape, THEN THE Relay SHALL reject the request with status 400 and SHALL NOT store any data from that request.
3. IF a client address sends more than the configured number of requests per minute (configurable integer from 1 to 10,000), THEN THE Relay SHALL reject further requests from that address with status 429 and a response header stating the number of seconds until the window ends, until the 60-second window ends.
4. IF the number of stored Challenges equals the configured maximum (configurable integer from 1 to 100,000) WHEN a request to create a new Challenge arrives, THEN THE Relay SHALL reject the request with status 503 and SHALL NOT evict or modify any existing Challenge.
5. IF the number of simultaneous long-poll requests equals the configured maximum (configurable integer from 1 to 10,000) WHEN a new long-poll request arrives, THEN THE Relay SHALL reject the new poll with status 503 and SHALL NOT affect polls already in progress.
6. THE Relay SHALL keep all state in memory only and SHALL remove every entry, including Challenges, responses and rate-limit counters, no later than 300 seconds after its creation.
7. IF an internal error occurs while handling a request, THEN THE Relay SHALL return status 500 with a generic body that contains no stack trace, no stored data and no configuration values, and SHALL continue serving subsequent requests.
8. WHEN a cross-origin request arrives with an Origin value that exactly matches an entry in the configured allow-list, THE Relay SHALL answer with the matching CORS headers.
9. IF a cross-origin request arrives with an Origin value that is not in the configured allow-list, or the allow-list is empty, THEN THE Relay SHALL answer without any CORS allow headers.
10. WHEN the Relay starts, THE Relay SHALL read its configuration from environment variables.
11. IF a required configuration value is missing or invalid (not an integer in the allowed range, or an unparsable origin), THEN THE Relay SHALL refuse to start, exit with a non-zero exit code, and print an error naming the offending variable without printing its value.

### Requirement 6: Relay Binding_Credential delivery

**User Story:** As an Owner, I want to deliver a Binding_Credential to my agent through the Relay, so that the agent can prove who it works for.

#### Acceptance Criteria

1. WHEN the Agent_CLI posts a Binding_Offer containing an Agent_Did and a pairing code, THE Relay SHALL store the Binding_Offer for 300 seconds from the time of posting and return a Binding_Offer id.
2. IF a posted Binding_Offer is missing the Agent_Did or the pairing code, or either value is malformed, THEN THE Relay SHALL reject the request with status 400, SHALL NOT store the Binding_Offer, and SHALL NOT return a Binding_Offer id.
3. WHEN the Wallet posts a Binding_Credential for a stored, unexpired Binding_Offer id that has no Binding_Credential, THE Relay SHALL store the Binding_Credential and return status 202.
4. WHEN the Agent_CLI polls for a Binding_Offer id with a Pairing_Code_Header equal to the pairing code of the Binding_Offer and a Binding_Credential is stored, THE Relay SHALL return the Binding_Credential with status 200 exactly once and then delete the Binding_Offer and the Binding_Credential.
5. WHEN the Agent_CLI polls for a Binding_Offer id with a Pairing_Code_Header equal to the pairing code of the Binding_Offer and no Binding_Credential is stored yet, THE Relay SHALL return status 204, SHALL keep the Binding_Offer, and SHALL NOT delete it.
6. IF a Binding_Credential has already been stored for the Binding_Offer id, THEN THE Relay SHALL reject any further delivery for that id with status 409 and SHALL keep the first stored Binding_Credential unchanged.
7. IF the Binding_Offer id is unknown, expired, or already deleted after delivery, THEN THE Relay SHALL return status 404 for both posting a Binding_Credential and polling.
8. THE Relay SHALL apply to Binding_Offers and Binding_Credentials the same size limits, rate limits and `Cache-Control: no-store` rule as for Challenges.
9. IF a poll for a Binding_Offer id has no Pairing_Code_Header, has a malformed Pairing_Code_Header, or has a Pairing_Code_Header that differs from the pairing code of the Binding_Offer, THEN THE Relay SHALL return status 404 with the same error body as for an unknown Binding_Offer id, SHALL keep the Binding_Offer and any stored Binding_Credential unchanged, and SHALL NOT return the Binding_Credential.
10. THE Relay SHALL NOT return the pairing code in any response body, and SHALL NOT accept the pairing code in the URL path or query string of a poll.

### Requirement 7: Relay is untrusted

**User Story:** As an Owner, I want security to hold even if the Relay is malicious or broken, so that a compromised transport can never approve an action.

#### Acceptance Criteria

1. WHEN the Relay returns a Challenge_Response, THE Guard SHALL verify it with the Seal `verifyChallengeResponse` against the Challenge the Guard created and the Owner_Key before taking any further action.
2. IF the Relay returns a Challenge_Response that is forged, replayed (its Nonce was already consumed in the Nonce_Store), expired (its expiry time has passed at verification time), or signed by a key other than the Owner_Key, THEN THE Guard SHALL deny the action, SHALL keep the Nonce_Store state unchanged by this rejected response, and SHALL report the denial to the caller with a reason that identifies the failed check.
3. IF the Relay returns a Challenge_Response made for a Challenge other than the one the Guard created for the pending action, THEN THE Guard SHALL deny the action and SHALL report the denial to the caller with a reason indicating a challenge mismatch.
4. IF the Relay returns a response body that is not a well-formed Challenge_Response, or a response status other than an expected one, THEN THE Guard SHALL deny the action and SHALL report the denial to the caller with a reason indicating an invalid Relay answer.
5. WHEN `verifyChallengeResponse` returns success for a Challenge_Response, THE Guard SHALL allow the action; IF `verifyChallengeResponse` returns any other result or fails to complete, THEN THE Guard SHALL deny the action.
6. THE Guard SHALL hold the Challenge, the Owner_Key and the Nonce_Store in its own process, and SHALL use only values from its own process, never values supplied by the Relay, as inputs to `verifyChallengeResponse` for those three items.
7. IF the Relay is unreachable or the connection fails before a Challenge_Response is received, THEN THE Guard SHALL deny the action and SHALL report the denial to the caller with a reason indicating that the Relay was unavailable.

### Requirement 8: Hook input parsing

**User Story:** As a Kiro user, I want the Guard to read the hook JSON from standard input, so that it works as a `PreToolUse` hook in every Kiro product.

#### Acceptance Criteria

1. WHEN the Guard starts, THE Guard SHALL read the Hook_Input from standard input until end of input and parse `tool_name`, `tool_input` and, when present, the session identifier given as `session_key` or `session_id`.
2. IF the Hook_Input is empty (0 bytes), larger than 1 MiB (1,048,576 bytes), not valid JSON, or lacks a `tool_name` that is a non-empty string, THEN THE Guard SHALL exit with code 2, write a Deny_Reason to standard error, and not run the requested tool action.
3. IF standard input is not closed within 5000 ms of the Guard starting, THEN THE Guard SHALL exit with code 2, write a Deny_Reason indicating an input timeout to standard error, and not run the requested tool action.
4. IF the Hook_Input is valid JSON and `tool_name` is present but `tool_input` is missing or not an object, or a present `session_key` or `session_id` is not a string, THEN THE Guard SHALL exit with code 2 and write a Deny_Reason naming the invalid field to standard error.
5. WHEN the Hook_Input contains neither `session_key` nor `session_id`, THE Guard SHALL continue the decision flow with no session identifier and SHALL NOT deny the call because of the missing identifier.
6. WHEN the Hook_Input contains both `session_key` and `session_id`, THE Guard SHALL use `session_key` as the session identifier.
7. THE Guard SHALL write nothing to standard output except a single optional hook decision JSON document.
8. FOR ALL valid Hook_Input objects, parsing the Hook_Input, serializing the parsed value and parsing again SHALL produce an equivalent value (round-trip property).

### Requirement 9: Sensitivity policy

**User Story:** As a developer, I want a configurable policy, so that only risky tool calls need the Owner's signature.

#### Acceptance Criteria

1. WHERE a Policy file path is given by both a command-line option and an environment variable, THE Guard SHALL load the Policy from the path given by the command-line option.
2. WHERE a Policy file path is given by an environment variable or a command-line option, THE Guard SHALL load the Policy from that JSON file, which has a maximum size of 1 MB.
3. IF no Policy file path is given or the file at the given path does not exist, THEN THE Guard SHALL use the built-in default Policy.
4. THE default Policy SHALL classify as sensitive: file writes whose resolved path is outside the workspace, package installs, shell commands that use the network, and tools that send messages.
5. THE default Policy SHALL classify every call to a Read_Only_Tool as not sensitive, whatever the content of `tool_input`.
6. THE default Policy SHALL classify every tool name that is not a Read_Only_Tool and not named by another default rule as sensitive.
7. WHEN the Policy classifies a tool call, THE Guard SHALL produce the same classification for the same Hook_Input and the same Policy, regardless of time, environment or prior calls (determinism).
8. IF the Policy file exists but is unreadable, larger than 1 MB, malformed JSON, or fails schema validation, THEN THE Guard SHALL exit with code 2, write a Deny_Reason identifying the failure category to standard error, and not classify any call as not sensitive.
9. WHEN a file path in `tool_input` contains `..` segments, symbolic links, or a different drive or root than the workspace, THE Guard SHALL resolve the path to an absolute canonical path before comparing it to the workspace.
10. IF the Guard cannot decide whether a call is sensitive, including when a path cannot be resolved, a tool name is not covered by the Policy, or `tool_input` is missing or malformed, THEN THE Guard SHALL classify the call as sensitive.
11. WHEN the Policy classifies a call as not sensitive, THE Guard SHALL exit with code 0 without contacting the Relay.
12. FOR ALL valid Policy objects, serializing the Policy and parsing it again SHALL produce an equivalent Policy (round-trip property).
13. WHILE the Assume_Sensitive_Flag is set, THE Guard SHALL skip loading and evaluating the Policy and SHALL classify every Hook_Input that passes parsing as sensitive, including a call whose `tool_name` is a Read_Only_Tool name.
14. WHILE the Assume_Sensitive_Flag is set, THE Guard SHALL NOT fail because the Policy file is missing, unreadable or invalid.
15. WHILE the Assume_Sensitive_Flag is not set, THE Guard SHALL classify calls with the Policy under criteria 1 to 12 (the Kiro IDE and Kiro CLI configurations).

### Requirement 10: Challenge creation and Owner notification

**User Story:** As an Owner, I want to be told what my agent wants to do and get a link to approve it, so that I decide on facts.

#### Acceptance Criteria

1. WHEN a Sensitive_Call is detected, THE Guard SHALL create a Challenge with the Seal `createChallenge` whose `purpose` is a text of 1 to 256 characters that contains the tool name followed by a description of the key target of the action.
2. WHEN the Guard creates a Challenge, THE Guard SHALL set the Challenge `audience` to the Agent_Did.
3. WHEN the Guard creates a Challenge, THE Guard SHALL set the Challenge lifetime to the Time_Budget remaining at that moment (greater than 0 seconds and at most 280 seconds), and SHALL set a unique nonce and an expiry on the Challenge.
4. WHEN the Challenge is created, THE Guard SHALL post it to the Relay and receive a Challenge_Id within 5 seconds.
5. WHEN the Challenge_Id is received, THE Owner_Notifier SHALL send the Owner one Telegram message through the Bot API that contains the `purpose` and the Approval_Link, and SHALL complete the send attempt within 5 seconds.
6. THE Owner_Notifier SHALL read the bot token and the Owner chat id from environment variables and SHALL NOT write either value to standard output, standard error or the Relay.
7. IF the `purpose` would exceed 256 characters, THEN THE Guard SHALL truncate the description part so that the `purpose` is at most 256 characters and SHALL keep the full tool name at the start of the `purpose`.
8. IF the Relay rejects the Challenge, cannot be reached, or does not answer within 5 seconds, THEN THE Guard SHALL exit with code 2, write a Deny_Reason that names the Relay failure to standard error, and SHALL NOT send a Telegram message.
9. IF the Telegram message cannot be sent, the Bot API rejects it, or the send does not complete within 5 seconds, THEN THE Guard SHALL exit with code 2 and write a Deny_Reason that names the notification failure to standard error, without including the bot token or Owner chat id.
10. IF the bot token or the Owner chat id environment variable is missing or empty, THEN THE Guard SHALL exit with code 2 and write a Deny_Reason that names the missing variable to standard error, without sending a Challenge to the Relay.
11. IF the Time_Budget is under 10 seconds when the Guard is about to create a Challenge, THEN THE Guard SHALL create no Challenge, send no Telegram message, exit with code 2, and write a Deny_Reason that says too little time is left.

### Requirement 11: Waiting for the Owner and verifying the answer

**User Story:** As an Owner, I want the agent to wait for my approval and accept nothing else, so that a thief with chat access cannot approve.

#### Acceptance Criteria

1. WHEN the Owner_Notifier has sent the message, THE Guard SHALL poll the Relay for the Challenge_Response, issuing a new poll as soon as the previous one returns 204 and pausing 1 second after any other non-final answer, until the Challenge `expiresAt` or until the Time_Budget computed at the moment the message was sent has passed, whichever comes first.
2. WHEN a Challenge_Response is received, THE Guard SHALL verify it with the Seal `verifyChallengeResponse` using the Owner_Key and a Nonce_Store, and SHALL complete the verification within 5 seconds.
3. WHEN `verifyChallengeResponse` succeeds, THE Guard SHALL mark the Challenge nonce as used in the Nonce_Store, stop polling the Relay, and exit with code 0.
4. IF `verifyChallengeResponse` fails for any reason (including a signature from a key other than the Owner_Key, an expired Challenge, a reused nonce, or a malformed response), THEN THE Guard SHALL stop polling the Relay, exit with code 2, and write a Deny_Reason of at most 160 characters that names the failure reason returned by the Seal.
5. IF the Time_Budget passes or the Challenge `expiresAt` is reached without a Challenge_Response, THEN THE Guard SHALL stop polling the Relay, exit with code 2, and write a Deny_Reason that says the Owner did not answer in time.
6. IF the Relay is unreachable or returns an error on every poll attempt during a 10-second period, THEN THE Guard SHALL stop polling, exit with code 2, and write a Deny_Reason that says the Relay could not be reached.
7. IF an unexpected exception occurs at any point after the Guard starts, THEN THE Guard SHALL exit with code 2 and write a Deny_Reason of at most 160 characters that says an internal error occurred and does not include secret key material.
8. IF a Challenge_Response is rejected, THEN THE Guard SHALL NOT accept any later response for the same Challenge, and SHALL deny the action even if a later response for that Challenge is valid.
9. THE Guard SHALL accept each Challenge nonce at most once, so that a Challenge_Response accepted once is rejected on any later use.
10. THE Guard SHALL exit, with code 0 or 2, no later than 290 seconds after the Guard started, in every case.
11. WHEN the Guard starts, THE Guard SHALL register a handler for `uncaughtException` and a handler for `unhandledRejection` before it reads standard input, and each handler SHALL write a Deny_Reason that says an internal error occurred and SHALL exit with code 2.
12. THE Guard SHALL NOT exit with code 0 from the `uncaughtException` handler or from the `unhandledRejection` handler, whatever the error value is.

### Requirement 12: Owner key from the Binding_Credential

**User Story:** As an Owner, I want the Guard to trust only the key in my agent's binding, so that a different person's signature never counts.

#### Acceptance Criteria

1. WHEN a Sensitive_Call is detected, THE Guard SHALL load the Binding_Credential from the Agent_Key_Store and verify it with the Seal `verifyBinding` before creating a Challenge.
2. WHEN `verifyBinding` succeeds, THE Guard SHALL take the Owner_Key from the verified Binding_Credential and use it as the only key accepted for the Challenge_Response of that Sensitive_Call.
3. IF the Binding_Credential is missing, expired, revoked, malformed or bound to a different agent key, THEN THE Guard SHALL create no Challenge, exit with code 2, and write a Deny_Reason that tells the Owner to bind the agent again.
4. IF the Agent_Key_Store cannot be read, THEN THE Guard SHALL create no Challenge, exit with code 2, and write a Deny_Reason that states the Agent_Key_Store could not be read.
5. IF `verifyBinding` does not return a result within 5 seconds or throws an error, THEN THE Guard SHALL create no Challenge, exit with code 2, and write a Deny_Reason that states the binding could not be verified.
6. WHERE a revocation list file is configured, THE Guard SHALL pass it to `verifyBinding`.
7. IF a revocation list file is configured and cannot be read or parsed, THEN THE Guard SHALL create no Challenge, exit with code 2, and write a Deny_Reason that states the revocation list could not be read.
8. IF a Challenge_Response is signed by any key other than the Owner_Key, THEN THE Guard SHALL deny the action, exit with code 2, and write a Deny_Reason that states the signature does not match the Owner_Key.

### Requirement 13: Guard configuration

**User Story:** As a developer, I want the Guard to take its settings from environment variables, so that no secret lives in the repository.

#### Acceptance Criteria

1. THE Guard SHALL read the Relay_Origin, the Telegram bot token, the Telegram chat id, the Wallet base URL, the Agent_Key_Store path and the Workspace_Root from the Guard_Env_File and from process environment variables, and WHEN a variable is set in both places, THE Guard SHALL use the value from the process environment.
2. IF a required environment variable is missing, is an empty string, or fails validation (Relay_Origin and Wallet base URL are not absolute URLs, the Telegram chat id is not an integer, or the Agent_Key_Store path is longer than 4096 characters) when a Sensitive_Call is detected, THEN THE Guard SHALL exit with code 2, write a Deny_Reason that names every missing or invalid variable, and leave the Sensitive_Call unexecuted.
3. IF the Relay_Origin is not an `https` origin and is not `http://localhost` (any port) while the Guard runs in development mode, THEN THE Guard SHALL reject the Relay_Origin, exit with code 2, and write a Deny_Reason indicating that the Relay_Origin must use `https`.
4. IF a Sensitive_Call is not detected, THEN THE Guard SHALL NOT validate the environment variables and SHALL NOT exit with code 2 because of configuration.
5. THE Guard SHALL NOT write the Telegram bot token, any private key, or any Deny_Reason that contains the value of a secret environment variable to the standard output, the standard error, or any log file.
6. WHEN the Guard reaches a decision (allow or deny) for a Sensitive_Call, THE Guard SHALL append one entry to a local log file containing the decision, the tool name, the Challenge_Id (or an empty value if no challenge was created) and the Deny_Reason (or an empty value if the decision is allow), with no secret values.
7. IF the Guard cannot write the log entry, THEN THE Guard SHALL deny the Sensitive_Call, exit with code 2, and write a Deny_Reason indicating that the log is unavailable.
8. THE Guard SHALL take the path of the Guard_Env_File from the variable `TTT_GUARD_ENV_FILE`, and WHEN that variable is not set, THE Guard SHALL use the default path `%USERPROFILE%\.trick-or-trust\guard.env` (`$HOME/.trick-or-trust/guard.env` on POSIX systems).
9. WHEN the Guard_Env_File does not exist, THE Guard SHALL use the process environment variables alone.
10. IF the Guard_Env_File exists and cannot be read or contains a line that is not a `NAME=value` pair, a comment or an empty line, THEN THE Guard SHALL exit with code 2 and write a Deny_Reason that says the Guard environment file is invalid, without printing any line of the file.
11. IF the path of the Guard_Env_File is inside a Git working tree, THEN THE Guard SHALL NOT read the file, SHALL exit with code 2, and SHALL write a Deny_Reason that says the Guard environment file must be outside any Git repository.
12. THE Guard SHALL NOT write any value read from the Guard_Env_File to standard output, standard error or any log file.
13. WHEN `TTT_WORKSPACE_ROOT` is set to an absolute path, THE Guard SHALL use that path as the Workspace_Root, and WHEN it is not set, THE Guard SHALL use the current working directory as the Workspace_Root.
14. IF `TTT_WORKSPACE_ROOT` is set and is not an absolute path or does not name an existing directory, THEN THE Guard SHALL exit with code 2 and write a Deny_Reason that says the workspace root is invalid.

### Requirement 14: Ready-to-use hook configurations

**User Story:** As a developer, I want hook configs I can copy, so that I can protect my agent in a few minutes.

#### Acceptance Criteria

1. THE Guard package SHALL provide a single executable entry point (`bin`) that all three hook configurations (Kiro IDE, Kiro CLI, Kiro Crew) invoke as their Guard command.
2. THE Guard package SHALL provide a Kiro IDE hook file for `.kiro/hooks` that runs the Guard `bin` on `PreToolUse` for every tool invocation.
3. THE Guard package SHALL provide a Kiro CLI hook configuration that runs the Guard `bin` on `PreToolUse` for every tool invocation.
4. THE Guard package SHALL provide a Kiro Crew Crew_Hooks_File that follows the `ScriptHook` schema and contains one `PreToolUse` hook for each of the matchers `execute_bash`, `fs_write` and `*trick-or-trust*`, where each hook runs the Guard `bin` with the Assume_Sensitive_Flag.
5. THE Guard package SHALL document, for each of the three configs, the destination file path relative to the project root, and the name, purpose and required or optional status of every environment variable the Guard reads.
6. THE Guard package SHALL provide a test that parses each of the three configs and fails if the config is not valid in its format, does not name the Guard `bin` command, does not name the `PreToolUse` trigger, or sets a hook timeout of less than 300 seconds.
7. IF a config cannot be parsed, names a trigger other than `PreToolUse`, omits the Guard `bin` command, or sets a hook timeout of less than 300 seconds, THEN THE test SHALL fail and report which of the three configs is at fault.
8. IF a Sensitive_Call is detected and a required environment variable is missing or empty when the Guard `bin` runs, THEN THE Guard `bin` SHALL deny the tool invocation (fail closed), exit with code 2, and write a message to stderr naming the missing variable.
9. WHEN the Guard `bin` is run from any of the three configs with the same tool-call input, the same environment and the same command-line flags, THE Guard `bin` SHALL return the same allow or deny decision.
10. THE Crew_Hooks_File SHALL set the `timeout` of every hook to 300 (seconds, equal to `HOOK_TIMEOUT_MAX`), and THE Kiro IDE hook file and the Kiro CLI hook configuration SHALL each set a hook timeout of 300 seconds, written in the unit of that format.
11. THE Guard package SHALL document, for each of the three configs, the timeout value and the reason for it: Kiro Crew kills a hook at 300 seconds, and the Guard exits within 290 seconds of starting.
12. THE Crew_Hooks_File SHALL give every hook the fields `id`, `name`, `event` with the value `PreToolUse`, `matcher`, `command`, `timeout` and `enabled` with the value `true`, in the shape `{"hooks":[...]}`.
13. THE Crew_Hooks_File SHALL give every hook a `command` that is a plain `node` invocation with an absolute path to `packages/guard/dist/bin/guard.js` in the form `node "<absolute path>/packages/guard/dist/bin/guard.js" --assume-sensitive`, with no shell operators, no redirection and no environment variable assignment, so that the command passes the Crew shell deny list.
14. THE Guard package SHALL provide the Crew configuration as a Crew_Hooks_File for the Crew Hooks page and SHALL NOT provide the Guard for Crew through the `agent.kiro_hooks` setting or through the hooks of an agent spec, because under the kiro-cli contract a crash or a timeout of such a hook logs a warning and lets the tool run (fail open).
15. THE Guard package SHALL document that Kiro Crew runs hook commands with `cmd.exe` from the working directory of the Crew gateway (for example `C:\Windows\system32`) and with an allow-listed environment (`PATH`, `PATHEXT`, `COMSPEC`, `SYSTEMROOT`, `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP`, `KIROCREW_HOME`, locale, proxy and TLS variables), and that the Guard therefore reads its variables from the Guard_Env_File.
16. THE Guard package SHALL document that the Crew_Hooks_File matches the Hook_Input title, the Crew_Canonical_Id and the MCP server name, that `tool_name` carries the call title and not the canonical id, and that the Crew configuration therefore uses one hook for each Crew_Canonical_Id.
17. THE Guard package SHALL document that a hook of the Crew_Hooks_File runs at the Crew_Permission_Gate for every backend and every turn that admits tools, including Telegram and WhatsApp channel turns, before Crew's own approval and also when `/yolo` auto-approve is on, and that any exit code other than 0, a crash or a timeout blocks the call.
18. THE Guard package SHALL document the recommendation to set the Crew approval mode to `auto` on the Owner's channel, and the reason: Crew's own approval prompt goes to the same chat that a thief with a hijacked account controls, so the Guard (a signature from the Owner's device) is the real approval.
19. THE test described in criterion 6 SHALL also fail and name the Crew config as at fault WHEN a Crew_Hooks_File hook lacks any field listed in criterion 12, has a `timeout` above 300, has a `command` that does not match the form in criterion 13, or lacks the `--assume-sensitive` argument.
20. THE Kiro IDE hook file and the Kiro CLI hook configuration SHALL run the Guard `bin` without the Assume_Sensitive_Flag, so that the Policy classifies the calls.

### Requirement 15: Agent key pair creation

**User Story:** As a developer, I want a command that creates my agent's key pair, so that the agent has its own identity.

#### Acceptance Criteria

1. WHEN the Agent_CLI `init` command runs and no agent key exists in the Agent_Key_Store, THE Agent_CLI SHALL create one agent key pair, write it to the Agent_Key_Store, print the resulting Agent_Did, and exit with a success status.
2. THE Agent_CLI SHALL create keys through the Seal and a standard library such as `jose`, and SHALL NOT implement custom cryptography.
3. THE Agent_CLI SHALL create the Agent_Key_Store outside the repository, by default in the user's home directory, with file permissions restricted to the current user (mode 0600 for files and 0700 for directories on POSIX systems).
4. IF the Agent_Key_Store path is inside a Git working tree, THEN THE Agent_CLI SHALL refuse to write the key, print an explanation that names the offending path, leave the file system unchanged, and exit with a failure status.
5. IF the `init` command runs and an agent key already exists in the Agent_Key_Store, THEN THE Agent_CLI SHALL keep the existing key unchanged (same bytes, same modification time), print the existing Agent_Did, and exit with a success status.
6. WHEN the Agent_CLI creates or loads the key, THE Agent_CLI SHALL derive the Agent_Did with the Seal `jwkToDid`.
7. IF the Agent_CLI runs on a system where file permissions cannot be restricted to the current user, THEN THE Agent_CLI SHALL print a warning that names the limitation, and SHALL still complete key creation.
8. THE Agent_CLI SHALL NOT print the private key, and SHALL NOT include any private key material in standard output, standard error, or log output.
9. IF writing the key to the Agent_Key_Store fails (for example, the directory is not writable or the disk is full), THEN THE Agent_CLI SHALL print an error that names the failure cause, leave no partial or empty key file, and exit with a failure status.
10. IF the existing key file in the Agent_Key_Store cannot be parsed as a valid key, THEN THE Agent_CLI SHALL NOT overwrite it, SHALL print an error indicating the file is invalid, and SHALL exit with a failure status.

### Requirement 16: Binding QR and delivery

**User Story:** As an Owner, I want to scan a QR code of my agent's identity and sign the binding in the Wallet, so that the agent gets a Binding_Credential.

#### Acceptance Criteria

1. WHEN the Agent_CLI `bind` command runs, THE Agent_CLI SHALL post a Binding_Offer to the Relay and render a QR code in the terminal that encodes the Agent_Did, the Relay_Origin and the Binding_Offer id.
2. WHEN the Agent_CLI renders the QR code, THE Agent_CLI SHALL also print the Agent_Did, the Relay_Origin and the Binding_Offer id as text in the same output, so that the Owner can paste them when the QR cannot be scanned.
3. IF the Relay is unreachable or rejects the Binding_Offer, THEN THE Agent_CLI SHALL render no QR code, store no Binding_Credential, print an error indicating the offer could not be posted, and exit with a non-zero exit code.
4. WHILE a Binding_Offer is pending, THE Agent_CLI SHALL poll the Relay for a Binding_Credential every 2 seconds and SHALL send the pairing code of the Binding_Offer in the Pairing_Code_Header on every poll.
5. WHEN the Agent_CLI polls the Relay and receives a Binding_Credential, THE Agent_CLI SHALL verify it with the Seal `verifyBinding` against the Agent_Did before storing it.
6. IF the received Binding_Credential fails `verifyBinding`, THEN THE Agent_CLI SHALL discard it, store nothing, print the failure reason and exit with a non-zero exit code.
7. IF `verifyBinding` cannot complete (for example because of an internal error), THEN THE Agent_CLI SHALL treat the Binding_Credential as invalid and apply the behavior of criterion 6.
8. WHEN the received Binding_Credential passes `verifyBinding` and the Owner key is either the Pinned_Owner or confirmed under criterion 9, THE Agent_CLI SHALL store it in the Agent_Key_Store with permissions that allow read and write by the current user only, print a success message that includes the expiry date, and exit with exit code 0.
9. WHERE the `bind` command was given no `--owner` flag, WHEN the received Binding_Credential passes `verifyBinding` and the terminal is interactive, THE Agent_CLI SHALL print the Owner_Fingerprint of the Owner key of the received Binding_Credential, ask the user to type `y` to confirm, and store the Binding_Credential only after the user answers `y` or `Y` within 60 seconds.
10. IF the answer is anything other than `y` or `Y`, the input ends (EOF) before an answer, or no answer arrives within 60 seconds, THEN THE Agent_CLI SHALL discard the Binding_Credential, store nothing, print that the binding was not confirmed, and exit with a non-zero exit code.
11. IF the `bind` command was given no `--owner` flag and the terminal is not interactive, THEN THE Agent_CLI SHALL discard the Binding_Credential, store nothing, print a message that tells the user to run the command again with `--owner`, and exit with a non-zero exit code.
12. WHERE the `bind` command is given `--owner <did:jwk>`, THE Agent_CLI SHALL treat that value as the Pinned_Owner, and WHEN the Owner key of the received Binding_Credential equals the Pinned_Owner, THE Agent_CLI SHALL print the Owner_Fingerprint and store the Binding_Credential without asking for confirmation.
13. IF the Owner key of the received Binding_Credential differs from the Pinned_Owner, THEN THE Agent_CLI SHALL discard the Binding_Credential, store nothing, print the Owner_Fingerprint of the Pinned_Owner and of the received Owner key, and exit with a non-zero exit code.
14. IF the `--owner` value is not a well-formed `did:jwk`, THEN THE Agent_CLI SHALL post no Binding_Offer, render no QR code, print an error that the Owner value is not valid, and exit with a non-zero exit code.
15. IF no Binding_Credential arrives within 300 seconds of the Binding_Offer being posted, THEN THE Agent_CLI SHALL stop polling, store nothing, print that the pairing timed out, and exit with a non-zero exit code.
16. WHEN the Agent_CLI `status` command runs, THE Agent_CLI SHALL print the Agent_Did, the binding expiry date and whether the binding is currently valid, where valid means the stored Binding_Credential passes `verifyBinding` at the current time.
17. IF the Agent_Key_Store contains no Binding_Credential, THEN THE Agent_CLI `status` command SHALL print the Agent_Did and a message that no binding exists, and report the binding as not valid.
18. FOR ALL valid Agent_Did values, encoding the QR payload and decoding it again SHALL produce the same Agent_Did, Relay_Origin and Binding_Offer id (round-trip property).

### Requirement 17: Wallet posts the approval to the Relay

**User Story:** As an Owner, I want my Wallet to send my approval to the Relay after I confirm with my biometrics, so that my agent can continue.

#### Acceptance Criteria

1. WHEN the Wallet opens an Approval_Link whose Challenge_Id is well formed and whose Relay_Origin is in the Wallet_Host_Allow_List, THE Wallet SHALL fetch the Challenge from the Relay and, within 1 second of receiving it, show the `purpose`, the `audience` and the time left until expiry, with the time left shown in whole seconds and updated at least once per second.
2. IF the Relay_Origin of the Approval_Link is not in the Wallet_Host_Allow_List, THEN THE Wallet SHALL send no request to that origin and SHALL show a message telling the Owner that the host is not allowed.
3. WHEN the Owner approves the Challenge with the passkey unlock, THE Wallet SHALL sign the Challenge with the Seal `signChallenge` and post the Challenge_Response to the Relay exactly once for that approval.
4. WHEN the Owner declines the Challenge, THE Wallet SHALL send no Challenge_Response to the Relay, SHALL NOT sign the Challenge, and SHALL show a confirmation that the action was not approved.
5. IF the Challenge has expired when the Wallet fetches it or when the Owner approves it, THEN THE Wallet SHALL NOT sign it, SHALL send no Challenge_Response, and SHALL show a message telling the Owner that the request timed out.
6. IF the passkey unlock fails or is cancelled by the Owner, THEN THE Wallet SHALL NOT sign the Challenge, SHALL send no Challenge_Response, and SHALL keep the Challenge on screen until it expires.
7. IF the Relay is unreachable, does not answer within 10 seconds, or rejects the Challenge_Response, THEN THE Wallet SHALL show an error message stating that the approval was not delivered and SHALL keep the Challenge on screen until it expires, allowing the Owner to retry.
8. THE Wallet SHALL send every request to the Relay only through the existing allow-listed fetch wrapper.
9. IF the Challenge_Id of an Approval_Link is not well formed, THEN THE Wallet SHALL send no request to the Relay, SHALL NOT start the approval flow, and SHALL leave the Wallet screen unchanged.

### Requirement 18: Wallet delivers a Binding_Credential

**User Story:** As an Owner, I want to scan my agent's QR in the Wallet and sign the binding, so that the agent becomes mine.

#### Acceptance Criteria

1. WHEN the Owner scans or pastes the agent QR payload, THE Wallet SHALL parse the Agent_Did, the Relay_Origin and the Binding_Offer id from the payload.
2. IF the QR payload is longer than 4096 characters, is not parseable, or lacks the Agent_Did, the Relay_Origin or the Binding_Offer id, THEN THE Wallet SHALL NOT contact the Relay, SHALL NOT request the passkey unlock, and SHALL show a message that the QR code is not valid.
3. IF the Agent_Did is malformed, THEN THE Wallet SHALL NOT request the passkey unlock, SHALL NOT sign, and SHALL show a message that the QR code is not valid.
4. IF the Relay_Origin of the payload is not in the Wallet_Host_Allow_List, THEN THE Wallet SHALL NOT contact the Relay, SHALL NOT request the passkey unlock, and SHALL show a message that the host is not allowed.
5. WHEN the payload is valid and the Relay_Origin is in the Wallet_Host_Allow_List, THE Wallet SHALL show the Agent_Did, the Owner_Fingerprint of the Wallet's own Owner key and a binding lifetime of 30 days, and SHALL ask the Owner to confirm with the passkey unlock, so that the Owner can compare the Owner_Fingerprint with the one the Agent_CLI shows.
6. IF the Owner cancels the confirmation or the passkey unlock fails, THEN THE Wallet SHALL NOT issue the Binding_Credential, SHALL NOT contact the Relay, and SHALL show a message that the binding was not signed.
7. WHEN the Owner confirms with a successful passkey unlock, THE Wallet SHALL issue the Binding_Credential with the Seal `issueBinding` and a 30-day expiry, and SHALL post it to the Relay under the Binding_Offer id.
8. WHEN the Relay accepts the Binding_Credential, THE Wallet SHALL show a message that the binding was delivered and SHALL record the binding as delivered.
9. IF the Relay rejects the Binding_Credential, cannot be reached, or does not answer within 10 seconds, THEN THE Wallet SHALL show an error message that states whether the Relay rejected the binding or could not be reached, and SHALL NOT record the binding as delivered.
10. IF the Wallet holds no Owner key, THEN THE Wallet SHALL NOT request the passkey unlock, SHALL NOT sign, and SHALL show a message that an Owner key must be created first.
11. IF the Wallet holds no Person_Credential that is not expired (expiresAt later than the current time of the injected clock), THEN THE Wallet SHALL NOT request the passkey unlock, SHALL NOT sign, and SHALL show a message that the person credential must be obtained first.

### Requirement 19: Friendly Halloween wording

**User Story:** As a user, I want short and playful wording, so that the product feels friendly and the security meaning stays clear.

#### Acceptance Criteria

1. THE Guard, THE Agent_CLI and THE Wallet SHALL write each user-facing message in English, with a maximum of 120 characters per message, excluding values interpolated at runtime (for example names, dates and identifiers).
2. THE Guard, THE Agent_CLI and THE Wallet SHALL use friendly Halloween vocabulary (ghosts, masks, costumes, pumpkins, "trick or treat") in user-facing messages, and a message that reports a security outcome (allowed, denied, approved, revoked, expired) SHALL state that outcome in plain words without relying on the Halloween vocabulary alone.
3. THE Guard, THE Agent_CLI and THE Wallet SHALL NOT include demonic or occult wording or imagery in any user-facing message or UI element, including the words "demon", "devil", "satan", "possession", "pact", "summon", "spell", "witchcraft", "ritual" and "curse".
4. IF the Guard denies an action, THEN THE Guard SHALL write the Deny_Reason as one plain sentence of at most 160 characters that names the cause and the next step the user can take, and SHALL NOT include a stack trace, a file path, or an internal exception name in it.
5. WHEN the Agent_CLI shows a message, a command name, a help text or a prompt about connecting the agent to its owner, THE Agent_CLI SHALL call that step "binding" and SHALL NOT call it "ritual", "pact" or "ceremony".
6. IF a message cannot be shortened to its limit without losing the cause, the next step or the security outcome, THEN THE Guard, THE Agent_CLI and THE Wallet SHALL keep the cause, the next step and the security outcome and drop the Halloween vocabulary from that message.

### Requirement 20: Property-based tests for the security guarantees

**User Story:** As a security reviewer, I want the guarantees expressed as properties, so that they are tested against many inputs.

#### Acceptance Criteria

1. THE Guard test suite SHALL include a property test, run with at least 100 generated cases, showing that, FOR ALL Challenge_Responses signed by a key other than the Owner_Key, the Guard decision is deny and the Guard exit code is 2.
2. THE Guard test suite SHALL include a property test, run with at least 100 generated cases, showing that, FOR ALL forged Challenge_Responses (arbitrary byte strings of 0 to 4096 bytes, payloads with at least one altered byte, signatures with at least one altered byte), the Guard decision is deny and the Guard exit code is 2.
3. THE Guard test suite SHALL include a property test, run with at least 100 generated cases, showing that, FOR ALL Challenge_Responses replayed after a first accepted use (1 to 10 replays per case), the Guard decision is deny on every replay.
4. THE Guard test suite SHALL include a property test, run with at least 100 generated cases, showing that, FOR ALL Challenge_Responses received at or after the Challenge `expiresAt` (arrival times from `expiresAt` to `expiresAt` + 86,400 seconds), the Guard decision is deny, including the case where arrival time equals `expiresAt` exactly.
5. THE Guard test suite SHALL include a property test, run with at least 100 generated cases, showing that, FOR ALL Challenge_Responses made for a different Challenge (a different nonce, a different audience, or a different purpose, each varied independently and in combination), the Guard decision is deny.
6. THE Guard test suite SHALL include a property test, run with at least 100 generated cases, showing that, FOR ALL Relay behaviors (arbitrary HTTP status codes from 100 to 599, bodies of 0 to 16 KiB including malformed content, delays of 0 to 120 seconds, dropped connections), the Guard decision is allow only when the Owner_Key signed a valid response for the current Challenge, and is deny in every other case.
7. THE Guard test suite SHALL include a property test, run with at least 100 generated cases, showing that, FOR ALL Hook_Input values for which the Policy returns sensitive, the Guard exits with code 0 only when a Challenge_Response verified against the Owner_Key and the current Challenge was received.
8. THE Guard test suite SHALL include a property test, run with at least 100 generated cases, showing that, IF an error is injected at any single step (Binding_Credential load, Relay call, Telegram call, or parsing), THEN the Guard exit code is 2 and no sensitive action proceeds.
9. THE Relay test suite SHALL include property tests, each run with at least 100 generated cases, showing that (a) a Challenge_Id accepts at most one response and every later response for it is rejected, (b) no stored entry remains retrievable 300 seconds or more after its creation, and (c) a request body larger than 8 KiB (8,192 bytes) is rejected and not stored, while a body of 8,192 bytes or fewer is not rejected for size.
10. THE test suites SHALL use Vitest and fast-check, with property tests in files named `*.property.test.ts`, and each property test SHALL run to completion without a failing counterexample when executed with `pnpm --filter <package> test`, where `<package>` is `@trick-or-trust/guard`, `@trick-or-trust/relay` or `@trick-or-trust/seal`.
11. THE Guard test suite SHALL include a property test, run with at least 100 generated cases, showing that, FOR ALL start times, elapsed times from 0 to 290 seconds and Relay behaviors, the Guard exits no later than 290 seconds after starting, the Challenge lifetime never exceeds the Time_Budget at creation or 280 seconds, and the Guard decision is deny when the Time_Budget is under 10 seconds.
12. THE Guard test suite SHALL include a property test, run with at least 100 generated cases, showing that, FOR ALL tool names outside the Read_Only_Tool list, the default Policy classifies the call as sensitive, and FOR ALL Read_Only_Tool names it classifies the call as not sensitive.
13. THE Agent_CLI test suite SHALL include a property test, run with at least 100 generated cases, showing that, FOR ALL Binding_Credentials signed by any key other than the Pinned_Owner, or, without a Pinned_Owner, by any key whose Owner_Fingerprint was not confirmed with `y`, the Agent_CLI stores nothing and exits with a non-zero exit code.
14. THE Agent_CLI test suite SHALL include a property test, run with at least 100 generated cases, showing that, FOR ALL answers other than `y` and `Y` (including empty input and EOF) and FOR ALL non-interactive runs without `--owner`, the Agent_CLI stores nothing.
15. THE Guard test suite SHALL include a property test, run with at least 100 generated cases, showing that, WHILE the Assume_Sensitive_Flag is set, FOR ALL valid Hook_Input values (including Read_Only_Tool names and Crew display titles), the Guard classifies the call as sensitive and exits with code 0 only when a Challenge_Response verified against the Owner_Key and the current Challenge was received.
16. THE Guard test suite SHALL include a property test, run with at least 100 generated cases, showing that, FOR ALL valid Hook_Input values with or without `session_key` and `session_id`, the decision does not depend on the presence or the value of the session identifier.
17. THE Guard test suite SHALL include a property test, run with at least 100 generated cases, showing that, FOR ALL values thrown as an uncaught exception or rejected as an unhandled rejection (including non-Error values), the Guard exit code is 2 and the Deny_Reason is at most 160 characters.
18. THE Relay test suite SHALL include a property test, run with at least 100 generated cases, showing that, FOR ALL polls of a Binding_Offer with a missing, malformed or wrong Pairing_Code_Header, the Relay returns status 404 and returns no Binding_Credential.

### Requirement 21: End-to-end test

**User Story:** As a maintainer, I want one test that runs the whole loop, so that I know the pieces work together.

#### Acceptance Criteria

1. WHEN the end-to-end test runs the approval scenario, THE test suite SHALL execute the hook, the Relay and a Wallet test double in one process, in which the hook posts the Challenge to the Relay, the Wallet test double fetches the Challenge, signs it with the owner key bound to the Agent and posts the response, and the hook receives the response, verifies it and exits with code 0.
2. IF the Wallet test double signs the Challenge with a key other than the bound owner key, THEN THE hook SHALL exit with code 2 in the end-to-end denial scenario, and THE hook SHALL NOT proceed with the sensitive action.
3. IF no response reaches the hook before the Challenge expiry (the Time_Budget, at most 280 seconds, on the controllable Clock), THEN THE hook SHALL exit with code 2 in the end-to-end timeout scenario, and THE hook SHALL NOT proceed with the sensitive action.
4. IF the Relay is replaced by a malicious double that returns a recorded valid response from an earlier Challenge (different nonce), THEN THE hook SHALL reject the response, exit with code 2 in the end-to-end replay scenario, and THE hook SHALL NOT proceed with the sensitive action.
5. THE end-to-end test SHALL replace the Telegram Bot API with a test double, and THE end-to-end test SHALL fail if any network connection is attempted to a destination other than the local process (loopback only).
6. WHEN the end-to-end test runs the binding scenario, THE Agent_CLI SHALL post a Binding_Offer, the Wallet test double SHALL deliver a Binding_Credential, and THE Agent_CLI SHALL store the Binding_Credential only after `verifyBinding` succeeds.
7. IF `verifyBinding` fails in the end-to-end binding scenario (for example, the Binding_Credential is signed by a different key or is expired), THEN THE Agent_CLI SHALL NOT store the Binding_Credential and SHALL report the failure with a non-zero exit code.
8. THE end-to-end test SHALL use a controllable Clock so that the full Time_Budget wait (up to 280 seconds) completes in less than 5 seconds of real time.
9. IF the Wallet test double signs a Binding_Credential with an attacker key in the end-to-end binding scenario, THEN THE Agent_CLI SHALL store nothing both when `--owner` pins a different Owner and when the confirmation answer is `n`, and SHALL exit with a non-zero exit code.
10. WHEN the end-to-end binding scenario runs with the Wallet test double and the Agent_CLI showing the same Owner_Fingerprint and the answer `y`, THE Agent_CLI SHALL store the Binding_Credential and exit with code 0.
11. IF the Time_Budget is exhausted on the controllable Clock, THEN THE hook SHALL exit with code 2 no later than 290 seconds after starting.

### Requirement 22: Architecture and project rules

**User Story:** As a maintainer, I want the new code to follow the repository rules, so that the monorepo stays consistent.

#### Acceptance Criteria

1. THE Relay SHALL be implemented with Hono on Node.js 22 in `apps/relay`, and `pnpm --filter @trick-or-trust/relay build` SHALL complete with exit code 0.
2. THE Guard and THE Agent_CLI SHALL be implemented in TypeScript strict mode in `packages/guard`, and `pnpm --filter @trick-or-trust/guard typecheck` SHALL report 0 errors with `strict` enabled in the package's TypeScript configuration.
3. THE Guard and THE Relay SHALL declare `@trick-or-trust/seal` as a dependency, and THE Seal SHALL NOT declare or import `@trick-or-trust/guard` or `@trick-or-trust/relay` (0 occurrences in the Seal's package manifest and source files).
4. THE Guard SHALL keep decision logic in pure functions of at most 50 lines each, and SHALL access the network, file system, process exit and clock only through injectable interfaces defined at the package edge. Tests for the decision logic SHALL run without real network, file system or clock access.
5. THE Guard SHALL NOT import or call any LLM client or LLM API on the verification path. IF a verification cannot complete, THEN THE Guard SHALL deny the action (fail closed).
6. WHEN this spec's implementation is complete, THE project SHALL list in `docs/kiro-usage.md` each Kiro feature used for this spec (specs, hooks, steering, Crew, property-based tests), with at least one sentence per feature stating how it was used.
7. THE Guard package SHALL provide a README that contains installation steps for the user's own Kiro and a working relative link to the threat model in `docs`.
8. THE project SHALL run tests with `pnpm --filter <package> test` and type checks with `pnpm --filter <package> typecheck` for each of `@trick-or-trust/seal`, `@trick-or-trust/guard` and `@trick-or-trust/relay`, and each command SHALL exit with code 0 when all checks pass and a non-zero code when any check fails.
9. THE project SHALL NOT use `npx` in any package script, README or documentation added for this spec; tools SHALL run via `pnpm exec <tool>` or package scripts.

### Requirement 23: Owner fingerprint

**User Story:** As an Owner, I want to compare a short fingerprint on my phone and on the agent's terminal, so that I notice when an attacker binds my agent to a different key.

#### Acceptance Criteria

1. THE Seal SHALL export one pure function that maps an Owner `did:jwk` to its Owner_Fingerprint, and THE Wallet and THE Agent_CLI SHALL both call that function and no other code to produce an Owner_Fingerprint.
2. THE Owner_Fingerprint function SHALL compute the hash with SHA-256 from an established library and SHALL NOT implement custom cryptography.
3. FOR ALL well-formed `did:jwk` values, THE Owner_Fingerprint function SHALL return 4 groups of 4 upper-case hexadecimal characters separated by hyphens, and the same input SHALL always give the same output (determinism).
4. IF the input is not a well-formed `did:jwk`, THEN THE Owner_Fingerprint function SHALL return an error and SHALL NOT return a fingerprint.
5. THE Seal test suite SHALL include a property test, run with at least 100 generated cases, showing that the Owner_Fingerprint format and determinism criteria hold for all generated well-formed `did:jwk` values.

### Requirement 24: Crew coverage boundary and Agent_Spec

**User Story:** As an Owner running a Kiro Crew bot, I want to know exactly which calls the Guard covers and have an agent spec that keeps the other calls read-only, so that no sensitive call bypasses the Owner's signature.

#### Acceptance Criteria

1. THE Guard package SHALL provide the Agent_Spec as the file `trick-or-trust.json` for Kiro Crew.
2. THE Agent_Spec SHALL list in `allowedTools` only Read_Only_Tools, and SHALL NOT list `web_fetch`, `web_search`, `send_message`, any `@kirocrew-core` server entry or any other tool that changes state or sends data.
3. THE Agent_Spec SHALL declare the Trick or Trust MCP server with no `autoApprove` entry, so that every tool of that server reaches the Crew_Permission_Gate.
4. THE Guard package SHALL provide a test that parses the Agent_Spec and fails if `allowedTools` contains a tool outside the Read_Only_Tool list, or if any MCP server entry of the Agent_Spec has an `autoApprove` entry.
5. THE project SHALL state in `docs/threat-model.md` that the Guard covers the calls that reach the Crew_Permission_Gate (shell commands, file writes, and MCP tools without `autoApprove`).
6. THE project SHALL state in `docs/threat-model.md` that a Pre_Approved_Tool never reaches the Crew_Permission_Gate and so is not covered by the Guard, including the tools `web_fetch`, `web_search` and `send_message` of Crew's default agent `kirocrew.json`, and the MCP tools that are auto-approved while `mcp.honour_auto_approve` is on.
7. THE project SHALL state in `docs/threat-model.md` that switching the running agent with `/agent` to an agent that has a broader `allowedTools` list bypasses the Guard, and that a Governance_Ceiling set by an administrator is the only control that closes the Pre_Approved_Tool gap and the `/agent` gap.
8. THE Guard package README SHALL tell the Owner to run the Crew bot with the Agent_Spec and SHALL link to the gap statements of criteria 5 to 7 in `docs/threat-model.md`.
