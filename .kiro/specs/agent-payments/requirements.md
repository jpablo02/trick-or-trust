# Requirements Document

## Introduction

The Gatekeeper's use case is now payments with x402 on Base Sepolia, testnet only. This spec covers the **agent side** and the **owner's controls**: the owner signs a mandate with money limits, the agent pays x402 sellers by itself inside those limits, and the owner is asked on the phone for anything outside them. A second spec (`gatekeeper`) covers the shop side and the publishing of a signed revocation list.

Evidence that the approach works is in `tools/x402-spike`: the official `@x402/fetch` hook `onBeforePaymentCreation` runs after the seller's 402 is parsed and before anything is signed, and a pure cap check refused and paid correctly against our own server and a real third-party seller.

This feature adds:

1. Steering updates: payments are testnet only, the shop theme, the pinned x402 stack and the supply-chain rule (already applied to `.kiro/steering/product.md` and `tech.md`; this spec makes them verifiable).
2. Payment limits in the mandate and pure checks in `packages/seal`.
3. A new package `packages/pay`: an MCP server with one tool that pays an x402 URL, the agent's protected Ethereum key, a mandate store and a daily spend ledger.
4. Wallet changes in `apps/wallet`: payment limits in the mandate form and a payment approval screen.
5. Updates to `docs/threat-model.md` and `docs/kiro-usage.md`.

Identity and money decisions stay deterministic code. No LLM is on the payment path. No custom cryptography is added: keys come from `viem`, signing from `@x402/evm`, challenges and mandates from the Seal.

Findings from reading the code that shape these requirements:

- A mandate today never leaves the Wallet. The Guard and the agent do not read mandates. Requirement 8 therefore adds a delivery path, confirmed by the Owner: it reuses the Relay's existing binding delivery endpoints (`POST /v1/bindings`, `POST /v1/bindings/:id/credential`, `GET` with `X-Pairing-Code`), which accept any credential string and hand it over once, so the Relay does not change. Copy and paste with an import command stays as a fallback.
- The Wallet's revocation list is local to the Wallet and is sent to no host. The pay tool reads the file in `TTT_GUARD_REVOCATIONS`. Until the gatekeeper spec publishes signed lists, a revocation reaches the agent only when the owner copies the list into that file (Requirement 16).
- A Challenge `purpose` is signed text of 1 to 256 characters, shown by the Wallet. The payment details the owner sees must travel in that signed text, built by the pay tool from the seller's real 402 requirements (Requirement 11).
- A Crew hook matcher is a glob (exact, `prefix*`, `*suffix`, `*contains*`, `*`) compared with the call title, the canonical tool id and the MCP server name. It has no negation, so `*trick-or-trust*` cannot be narrowed to exclude one server (Requirement 13).

## Glossary

- **Seal**: The package `packages/seal`. Pure, deterministic, no network or UI code.
- **Guard**: The `ttt-guard` hook program in `packages/guard`.
- **Wallet**: The PWA in `apps/wallet`.
- **Relay**: The service in `apps/relay`. It keeps each entry in memory for at most 300 seconds.
- **Owner**: The human who approves in the Wallet.
- **Agent_Store**: The agent key store directory (`TTT_AGENT_STORE`, default `~/.trick-or-trust/agent`).
- **Pay_Package**: The new workspace package `packages/pay`.
- **Pay_Tool**: The one MCP tool exposed by the Pay_Package that pays an x402 URL.
- **Pay_Server**: The MCP server process (stdio) that hosts the Pay_Tool.
- **Pay_Key**: The agent's Ethereum private key, stored in the Agent_Store in `pay-key.json`.
- **Payer_Address**: The Ethereum address derived from the Pay_Key.
- **Payment_Action**: The reserved mandate action string `x402.pay`.
- **Payment_Mandate**: A mandate whose action is the Payment_Action.
- **Base_Units**: Integer USDC base units (6 decimals). 10000 is 0.01 USDC.
- **Allowed_Network**: `eip155:84532` (Base Sepolia).
- **Allowed_Asset**: The test USDC contract `0x036CbD53842c5426634e7929541eC2318f3dCF7e`. Addresses are compared as hex without regard to letter case.
- **Payment_Request**: The facts of one payment taken from the one payment requirement the client selected from the seller's real 402 response: scheme, network, asset, amount, payTo and the seller URL.
- **Counterparty_Key**: The seller's origin (scheme, host and port) in canonical form, taken from the URL the agent asked for. It is compared with the mandate `counterparty`. The payTo is not part of it, but it is always shown in approvals and always logged.
- **Canonical_Origin**: An origin as produced by the WHATWG `URL.origin` of an `http` or `https` URL: lower-case scheme and host, default port removed, no path, no user information.
- **Mandate_Store**: The file `mandates.json` in the Agent_Store that holds the mandates delivered to the agent.
- **Spend_Ledger**: The file `payment-spend.json` in the Agent_Store that records the amounts of signed payments.
- **Spend_Window**: The rolling 24 hours before the instant of a decision. Ledger entries are timestamped.
- **Pay_CLI**: The command `ttt-pay` of the Pay_Package, with the subcommands `serve`, `keygen`, `mandate receive` and `mandate import`.
- **Mandate_Offer**: A binding-style offer on the Relay that the Pay_CLI posts to receive one mandate. The Wallet recognizes it by the text prefix `trickortrust://mandate?`.
- **Payment_Decision**: The outcome of the pre-signature check: `allow`, `ask` or `deny`.
- **Approval_Request**: A Challenge posted to the Relay to ask the Owner about one payment.
- **Untrusted_Body**: The seller's response body.
- **Guard_Env_File**: The `guard.env` file read by the Guard configuration loader.

## Requirements

### Requirement 1: Steering rules for payments

**User Story:** As the project owner, I want the rules for payments, theme and dependencies written in steering, so that every later spec and every agent session follows them.

#### Acceptance Criteria

1. THE file `.kiro/steering/product.md` SHALL NOT list payments as a non-goal.
2. THE file `.kiro/steering/product.md` SHALL state that payments are testnet only, on Base Sepolia `eip155:84532` with test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, and never on mainnet and never with real money.
3. THE file `.kiro/steering/product.md` SHALL describe the Gatekeeper as the verifier in front of an x402 shop, with details left to the gatekeeper spec.
4. THE file `.kiro/steering/product.md` SHALL set the theme as a Frankenstein lab whose pieces are "stitched and signed", with the project's own friendly ghost guide.
5. THE file `.kiro/steering/product.md` SHALL forbid Kiro's ghost mascot and SHALL forbid the Universal Frankenstein monster look (green skin, flat head, neck bolts).
6. THE file `.kiro/steering/tech.md` SHALL pin the x402 stack: `@x402/*` 2.31.0, `viem` 2.58.0 and `hono` 4.13.19.
7. THE file `.kiro/steering/tech.md` SHALL state the supply-chain rule: exact version pins, and a preference for versions published at least 7 days before they are added.
8. THE Pay_Package and every other package changed by this spec SHALL declare every dependency with an exact version and no range, and SHALL list no dependency that a task does not use.
9. IF a dependency version was published less than 7 days before it is added, THEN THE spec task that adds it SHALL record the reason next to the pin or in `minimumReleaseAgeExclude` of `pnpm-workspace.yaml`.

### Requirement 2: Payment limits in the mandate (Seal)

**User Story:** As an Owner, I want a mandate to carry money limits and the agent's payer address, so that a payment mandate says exactly how much may be paid and from which wallet.

#### Acceptance Criteria

1. THE Seal SHALL export the constants for the Payment_Action, the Allowed_Network and the Allowed_Asset from `packages/seal/src/types.ts` or a module it re-exports.
2. THE Seal SHALL keep one mandate as one action and one exact counterparty, compared by exact string equality, and SHALL add no wildcard, pattern or list semantics.
3. A Payment_Mandate SHALL carry `maxAmountPerPayment` and `maxAmountPerDay`, both integers in Base_Units, and `payerAddress`, a `0x` followed by 40 hexadecimal digits.
4. WHEN `issueMandate` receives a Payment_Mandate, THE Seal SHALL accept it only if `maxAmountPerPayment` is at least 1, `maxAmountPerDay` is at least `maxAmountPerPayment`, both are at most 1000000000 Base_Units, and `payerAddress` is well formed; otherwise THE Seal SHALL fail with `invalid_limits`.
5. A Payment_Mandate SHALL NOT carry `maxDurationMinutes`. WHEN `issueMandate` receives a Payment_Mandate with `maxDurationMinutes`, THE Seal SHALL fail with `invalid_limits`.
6. WHEN `issueMandate` receives a mandate whose action is not the Payment_Action and that carries a payment field, THE Seal SHALL fail with `invalid_limits`.
7. FOR a mandate whose action is not the Payment_Action, THE Seal SHALL keep requiring `maxDurationMinutes` as an integer from 1 to 1440, exactly as before.
8. THE Seal SHALL write the payment fields into the signed mandate and `verifyMandate` SHALL return them unchanged, so that issuing and then verifying a Payment_Mandate returns the same limits.
9. WHEN `verifyMandate` receives a mandate that is a Payment_Mandate with a missing, mistyped or out-of-range payment field, or that carries `maxDurationMinutes`, THE Seal SHALL fail with `invalid_input`.
10. THE `notBefore` and `notAfter` limits SHALL stay required for every mandate, including a Payment_Mandate.
11. THE counterparty of a Payment_Mandate SHALL be a Canonical_Origin, and THE Seal SHALL export a pure function that returns the Canonical_Origin of a URL string or fails; WHEN `issueMandate` receives a Payment_Mandate whose counterparty is not a Canonical_Origin, THE Seal SHALL fail with `invalid_limits`, and WHEN `verifyMandate` meets one, THE Seal SHALL fail with `invalid_input`.

### Requirement 3: Pure payment authorization (Seal)

**User Story:** As an Owner, I want a payment to be checked against the mandate by plain code, so that a mandate never authorizes more than it says.

#### Acceptance Criteria

1. THE Seal `authorize` function SHALL accept a payment request made of the action, the counterparty, the instant `start`, and a payment with `network`, `asset`, `amount` and `payer`.
2. THE `authorize` function SHALL stay pure: it SHALL read no clock and no state, and perform no input or output.
3. WHEN the mandate limits are for the Payment_Action, THE `authorize` function SHALL check in this order and return the first failure: `invalid_input`, `action_not_allowed`, `counterparty_not_allowed`, `network_not_allowed`, `asset_not_allowed`, `payer_not_allowed`, `amount_exceeded`, `outside_date_range`.
4. IF the request network is not exactly the Allowed_Network, THEN THE `authorize` function SHALL fail with `network_not_allowed`, whatever the other values are.
5. IF the request asset is not the Allowed_Asset, THEN THE `authorize` function SHALL fail with `asset_not_allowed`.
6. IF the request payer is not the mandate `payerAddress`, THEN THE `authorize` function SHALL fail with `payer_not_allowed`.
7. IF the request amount is not an integer of at least 1 that is a safe integer, THEN THE `authorize` function SHALL fail with `invalid_input`.
8. IF the request amount is greater than `maxAmountPerPayment`, THEN THE `authorize` function SHALL fail with `amount_exceeded`; an amount equal to `maxAmountPerPayment` SHALL pass.
9. IF `start` is before `notBefore` or at or after `notAfter`, THEN THE `authorize` function SHALL fail with `outside_date_range`.
10. IF any input has a wrong shape or type (missing, `NaN`, a float, a negative number, a string, `null`, `undefined`, an array), THEN THE `authorize` function SHALL return `invalid_input` and SHALL NOT throw.
11. THE `authorize` function SHALL NOT authorize a payment request with a non-payment mandate, and SHALL NOT authorize a non-payment request with a Payment_Mandate.
12. THE Seal SHALL add the new failure reasons `amount_exceeded`, `network_not_allowed`, `asset_not_allowed`, `payer_not_allowed` and `daily_limit_exceeded` to its failure model.

### Requirement 4: Pure daily limit check (Seal)

**User Story:** As an Owner, I want the daily limit decided by plain arithmetic, so that the total spent in a day can never pass what I allowed.

#### Acceptance Criteria

1. THE Seal SHALL export a pure function that takes the amount already spent in the Spend_Window, the new amount and `maxAmountPerDay`, and returns success only if all three are non-negative safe integers (the new amount at least 1) and their sum of spent plus new is at most `maxAmountPerDay`.
2. IF the sum is greater than `maxAmountPerDay`, THEN THE function SHALL fail with `daily_limit_exceeded`.
3. IF any input is not a non-negative safe integer, THEN THE function SHALL fail with `invalid_input` and SHALL NOT throw.
4. THE function SHALL be safe against overflow: for any inputs it SHALL return the same result as exact integer arithmetic.
5. THE Seal SHALL export a pure function that takes timestamped ledger entries, an instant and a mandate id, and returns the total of the entries of that mandate that are inside the Spend_Window, counting an entry dated in the future as inside, and failing closed if the total is not a safe integer.
6. THE Seal SHALL export the Spend_Window length as a constant of 24 hours.

### Requirement 5: Existing behavior is preserved

**User Story:** As a maintainer, I want everything that works today to keep working, so that adding payments weakens nothing.

#### Acceptance Criteria

1. THE `verifyChain` function SHALL keep its steps, their order and their failure reasons; the only change SHALL be that the action request and the mandate limits it hands to `authorize` may be of the payment kind.
2. FOR every non-payment mandate and request, THE `authorize`, `issueMandate` and `verifyMandate` functions SHALL return the same results as before this feature.
3. THE existing Seal tests, including the existing property tests, SHALL pass without being weakened or deleted.
4. WHEN the Guard maps a Seal failure to a deny code, THE Guard SHALL handle the new failure reasons without changing the mapping of any existing reason.
5. THE Guard SHALL keep every decision for calls that are not payment calls, and every other Guard hook entry in `crew-hooks.json` SHALL stay byte for byte as it is.
6. THIS feature SHALL NOT change any file under `apps/registry`.

### Requirement 6: The agent's protected Ethereum key

**User Story:** As an Owner, I want the agent's payment key protected like its identity key and never shown, so that a leak of the agent's output cannot leak money.

#### Acceptance Criteria

1. THE Pay_CLI SHALL provide the command `ttt-pay keygen`, which creates the Pay_Key once in the Agent_Store and prints only the Payer_Address, a fixed confirmation line and a fixed hint to fund the address with test USDC on Base Sepolia (no ETH needed).
2. THE command SHALL generate the key with `viem` and SHALL contain no custom cryptography.
3. WHEN the platform is Windows, THE command SHALL store the key in `pay-key.json` as a DPAPI `CurrentUser` blob, and SHALL restrict the Agent_Store with the same ACL steps and read-back verification as the identity key.
4. WHEN the platform is not Windows, THE command SHALL store the key in `pay-key.json` with file mode 0600 inside a directory with mode 0700.
5. IF `pay-key.json` already exists, THEN THE command SHALL print the existing Payer_Address, SHALL NOT change the file and SHALL exit with code 0.
6. IF the Agent_Store is inside a Git work tree, THEN THE command SHALL refuse and create nothing.
7. THE Pay_Key SHALL NOT appear in any standard output, standard error, log file, error message, exception text, tool result or test fixture, in hexadecimal, base64 or any other encoding.
8. THE Pay_Server SHALL decrypt the Pay_Key only at the moment a payment is signed and SHALL NOT keep it after that signing.
9. THE list of Agent_Store files that the ACL step hardens and verifies SHALL include `pay-key.json`, `mandates.json` and `payment-spend.json`.
10. THE `ttt-agent status` command and the Doctor SHALL report the Payer_Address and the protection level of the Pay_Key without printing the key.
11. THE Guard path check and mention check SHALL deny agent file and shell calls that reach or name the new files, as they do for the existing store files.

### Requirement 7: The pay tool

**User Story:** As a developer, I want one MCP tool that pays an x402 URL from Kiro IDE and Kiro Crew, so that an agent can buy from a seller without a custom integration.

#### Acceptance Criteria

1. THE Pay_Server SHALL be an MCP server over standard input and output that exposes exactly one tool, the Pay_Tool, usable from Kiro IDE and Kiro Crew.
2. THE Pay_Tool SHALL take one input, `url`, a string of at most 2048 characters, and SHALL send a GET request.
3. IF `url` is not `https`, or is `http` and its host is not `localhost` or `127.0.0.1`, or it contains user information, THEN THE Pay_Tool SHALL refuse without sending any request.
4. THE Pay_Tool SHALL NOT follow redirects, SHALL stop reading the response after a fixed size limit, and SHALL stop waiting after a fixed time limit.
5. THE Pay_Tool SHALL pay through the official `@x402/fetch` hook `onBeforePaymentCreation` and SHALL register only the exact EVM scheme for the Allowed_Network, so that no other network can be signed.
6. THE Pay_Tool result SHALL report the HTTP status, whether a payment was made, the amount, the network, the settlement transaction hash when the seller returns one, and the Untrusted_Body.
7. WHEN the Pay_Tool refuses or fails, THE Pay_Tool SHALL return a stable error code and a short fixed message that tells the agent not to retry on its own, and SHALL NOT include a key, a path, a stack trace or raw exception text.
8. THE Pay_Server SHALL make no LLM call.
9. THE Pay_Server SHALL read its settings from the same sources as the Guard (process environment and the Guard_Env_File).
10. THE Pay_Server SHALL start with `ttt-pay serve`. THE Pay_Package SHALL be packageable later as a Kiro Power: one entry point, no absolute paths in code, all settings by environment or the Guard_Env_File, and a README that documents the tool, its settings and its limits.
11. THE Pay_Package SHALL depend on the Seal and reuse the Guard's store, binding, revocation, Relay, notifier, cooldown and log code through exports, without changing the Guard's behavior.

### Requirement 8: Mandate delivery and lookup

**User Story:** As an Owner, I want the agent to receive the mandate I sign and to prove it checks it, so that a payment inside my limits goes through and nothing else does.

#### Acceptance Criteria

1. THE Pay_CLI SHALL provide `ttt-pay mandate receive`, which posts a Mandate_Offer to the Relay with `POST /v1/bindings` (the agent DID and a fresh 32-byte pairing code), shows a QR code and the same text, and polls `GET /v1/bindings/:id/credential` with the header `X-Pairing-Code` every 2 seconds for at most 300 seconds, as `ttt-agent bind` does.
2. THE Mandate_Offer text SHALL begin with `trickortrust://mandate?` and SHALL carry the agent DID, the Relay origin, the offer id and the Payer_Address, so that an older Wallet does not take it for a binding offer.
3. THE Relay SHALL NOT change: THE Pay_CLI and the Wallet SHALL use only the existing binding delivery endpoints, which accept any credential string and hand it over once.
4. THE Wallet SHALL recognize a Mandate_Offer, check that the Relay origin is in its allowed hosts and that the agent is bound by this Wallet, show the mandate form with the action fixed to the Payment_Action and the Payer_Address filled in, and sign and post the mandate only after the Owner confirmed every field.
5. THE Wallet SHALL store the mandate before posting it, SHALL remove it again if the Relay does not answer 202, and SHALL leave no mandate that was delivered but is not stored and revocable.
6. THE Pay_CLI SHALL verify the delivered credential with the Seal before storing it, and SHALL store it in the Mandate_Store only if every check passes.
7. THE checks SHALL cover the signature, the expiry, the local revocation list, that the action is the Payment_Action, that the mandate issuer is the issuer of the agent''s binding, that the mandate subject is the agent''s DID, that the mandate `cnf` key is the agent''s key, and that the mandate `payerAddress` is the Payer_Address.
8. IF any check fails, THEN THE Pay_CLI SHALL store nothing and SHALL print a fixed message that names the failed check and contains no credential text.
9. THE Pay_CLI SHALL also provide `ttt-pay mandate import`, which reads a mandate credential from a file or standard input and applies the same checks and storage, as a fallback for the Wallet''s copy action (Requirement 8.10).
10. THE Wallet SHALL let the Owner copy the signed credential of a mandate it holds.
11. THE Mandate_Store SHALL be bounded in file size and in number of mandates, and a mandate that does not fit SHALL be refused.
12. WHEN a payment is decided, THE Pay_Tool SHALL verify every stored mandate again against the current clock and the current local revocation list, and SHALL NOT rely on a check made at receive or import time.
13. THE Pay_Tool SHALL select the mandate whose action is the Payment_Action and whose `counterparty` is exactly the Counterparty_Key of the Payment_Request.
14. WHEN more than one verified mandate matches, THE Pay_Tool SHALL use the one with the latest `iat`, and SHALL break a tie by the smallest mandate id.
15. IF the Mandate_Store is unreadable, malformed or too large, THEN THE Pay_Tool SHALL deny the payment.
### Requirement 9: The pre-signature decision

**User Story:** As an Owner, I want every payment checked by plain code before anything is signed, so that the agent cannot spend outside what I allowed.

#### Acceptance Criteria

1. THE Pay_Tool SHALL take the Payment_Decision inside `onBeforePaymentCreation`, after the seller's 402 is parsed and before anything is signed.
2. THE Pay_Tool SHALL decide on the one payment requirement that will be signed, and the amount, asset, network and payTo that were checked SHALL be the ones signed.
3. IF the scheme is not `exact`, or the network is not the Allowed_Network, or the asset is not the Allowed_Asset, THEN THE Pay_Tool SHALL deny the payment and SHALL NOT ask the Owner.
4. THE Pay_Tool SHALL read the amount only from a decimal string of digits whose value is an integer from 1 to 1000000000, and IF it is anything else THEN THE Pay_Tool SHALL deny the payment and SHALL NOT ask the Owner.
5. IF the agent binding cannot be loaded and verified, or the local revocation list in `TTT_GUARD_REVOCATIONS` cannot be read, THEN THE Pay_Tool SHALL deny the payment.
6. IF the matching mandate's `payerAddress` is not the Payer_Address, THEN THE Pay_Tool SHALL deny the payment.
7. WHEN a verified matching mandate exists and `authorize` accepts the payment and the daily check accepts it, THE Pay_Tool SHALL set the Payment_Decision to `allow` and SHALL pay without asking.
8. WHEN no verified matching mandate exists (none stored, none matching, or the matching one is expired, not yet valid or revoked), THE Pay_Tool SHALL set the Payment_Decision to `ask`.
9. WHEN `authorize` fails with `amount_exceeded` or `outside_date_range`, or the daily check fails with `daily_limit_exceeded`, THE Pay_Tool SHALL set the Payment_Decision to `ask`.
10. IF any step throws, times out, or reads a store it cannot trust, THEN THE Pay_Tool SHALL deny the payment.
11. THE Payment_Decision SHALL be computed by plain code from the Payment_Request, the stored mandates, the Spend_Ledger and the injected clock, and SHALL NOT depend on any text supplied by the agent other than the validated `url`.
12. WHEN the Owner approves a payment, THE Pay_Tool SHALL NOT create, change or extend any mandate.

### Requirement 10: The daily spend ledger

**User Story:** As an Owner, I want the daily total kept by the tool and never lost, so that parallel or repeated payments cannot pass the daily limit.

#### Acceptance Criteria

1. THE Pay_Tool SHALL keep the Spend_Ledger in the Agent_Store, in the same way as `retry-denials.json`: a versioned JSON file, a bounded size, atomic writes and file mode 0600.
2. THE Pay_Tool SHALL timestamp every entry with the injected clock, SHALL count per mandate the amounts of the payments signed in the Spend_Window, SHALL record payments the Owner approved outside a mandate with no mandate id, and MAY drop entries older than the Spend_Window.
3. THE Pay_Tool SHALL record the amount in the Spend_Ledger before the payment is signed, and a failure after signing SHALL NOT remove the record.
4. IF the amount cannot be recorded, THEN THE Pay_Tool SHALL deny the payment and SHALL NOT sign.
5. WHILE two payment calls run at the same time, in one process or in two, THE Pay_Tool SHALL decide and record them one at a time, so that their total never passes `maxAmountPerDay`.
6. IF the Spend_Ledger is unreadable, malformed, too large or of an unknown version, THEN THE Pay_Tool SHALL deny the payment and SHALL NOT start a new ledger.
7. WHEN the Owner approves a payment that is over a limit, THE Pay_Tool SHALL record it in the Spend_Ledger so that it counts toward the day's total, and the limits of the mandate SHALL stay unchanged.
8. THE Spend_Ledger SHALL hold no key, no credential and no seller text.

### Requirement 11: Owner approval through the Relay

**User Story:** As an Owner, I want to be asked on my phone, with the real details of the payment, whenever a payment has no mandate or is over a limit, so that I decide with my biometric and nobody else can.

#### Acceptance Criteria

1. WHEN the Payment_Decision is `ask`, THE Pay_Tool SHALL post an Approval_Request to the Relay as a Challenge, using the same flow as the Guard: the binding's owner key, the agent DID as audience, a nonce and an expiry, and the same Owner notification.
2. THE Pay_Tool SHALL build the Challenge `purpose` itself, in a fixed grammar, from the Payment_Request: the seller origin, the amount in Base_Units, the asset, the network, the payTo address and the reason (`no_mandate`, `over_payment_limit` or `over_daily_limit`), and SHALL use no text supplied by the agent.
3. IF the purpose does not fit in 256 characters, THEN THE Pay_Tool SHALL deny the payment and SHALL NOT shorten any payment field.
4. THE Pay_Tool SHALL verify the Owner's answer with the Seal against its own Challenge, the binding's owner key and a fresh nonce store, as the Guard does.
5. THE approval SHALL be valid for this one payment only: it SHALL be consumed by one signing, SHALL NOT be reused for a second payment, and SHALL NOT raise any limit.
6. IF the Owner does not answer before the Challenge expires, THEN THE Pay_Tool SHALL deny the payment.
7. THE Pay_Tool SHALL return a result before its approval deadline, which is the smaller of 290 seconds and the measured tool timeout of Kiro IDE and Kiro Crew minus 10 seconds, and which the Owner can lower in the settings.
8. THE Pay_Tool SHALL apply the Guard's retry cooldown and burst pause to denied approvals, with the same settings, the same denial codes and the same `retry-denials.json`.
9. WHEN the Owner declines with a signed decline, THE Pay_Tool SHALL verify it with the Seal and deny the payment at once.
10. THE Pay_Tool SHALL append one decision log entry per payment attempt to the Guard log, holding the decision, the seller origin, the payTo, the amount, the network, the reason code and the mandate id, and SHALL hold no key, no response text and no credential.

### Requirement 12: The seller's response is untrusted

**User Story:** As an Owner, I want whatever a seller sends back treated as data, so that a hostile seller cannot give orders to my agent.

#### Acceptance Criteria

1. THE Pay_Tool SHALL return the Untrusted_Body truncated to a fixed maximum length, and SHALL mark it as untrusted in the result with a fixed banner and a field named `untrusted`.
2. THE Pay_Tool SHALL remove control characters and SHALL make hidden Unicode format characters visible in the returned body.
3. THE Pay_Tool SHALL return no response header except the settlement result it parsed.
4. THE Pay_Tool SHALL NOT act on any content of the Untrusted_Body.
5. IF the response is not text, THEN THE Pay_Tool SHALL return its size and type and no content.

### Requirement 13: Hooks

**User Story:** As an Owner, I want the Guard not to ask me to sign every pay call, because the tool enforces its limits itself, while every other protection stays as it is.

#### Acceptance Criteria

1. THE Pay_Server SHALL be registered under the MCP server name `ttt-pay`, which contains neither `trick-or-trust` nor any text matched by another Guard hook entry.
2. THE six Guard hook entries in `packages/guard/hooks/crew-hooks.json` SHALL stay byte for byte as they are.
3. THE design SHALL record the result of a dated live probe in Kiro Crew that shows how Crew names an MCP tool for a hook matcher, what the title of an MCP call contains, and the MCP tool timeout of Kiro IDE and Kiro Crew; THE result SHALL confirm or change the setup before the tasks that depend on it are run.
4. THE Pay_Tool call SHALL NOT trigger a Guard signature request, and no Guard decision SHALL depend on agent-supplied text such as the seller URL.
5. THE other MCP tools of the `trick-or-trust` server SHALL stay covered by the Guard hook, with `--assume-sensitive`.
6. THE hooks checker in `packages/guard/src/hooks-check` and the Doctor SHALL accept a setup in which the Agent_Spec declares the `ttt-pay` server, and SHALL reject a setup in which a server that runs the Pay_Server has a name matched by any Guard hook matcher.
7. THE Agent_Spec SHALL declare `ttt-pay` without `autoApprove`, and SHALL NOT list the Pay_Tool in `allowedTools`.
### Requirement 14: Wallet mandate form

**User Story:** As an Owner, I want to set the money limits and the agent's payer address in the mandate form and confirm each one, so that I sign exactly what I mean.

#### Acceptance Criteria

1. WHEN the mandate action is the Payment_Action, THE Wallet mandate form SHALL show the fields `maxAmountPerPayment`, `maxAmountPerDay` and `payerAddress`, and SHALL NOT show or send `maxDurationMinutes`.
2. WHEN the mandate action is not the Payment_Action, THE Wallet mandate form SHALL show the fields it shows today and SHALL NOT show the payment fields.
3. THE Wallet SHALL ask the Owner to enter amounts in USDC with up to 6 decimals and SHALL convert them to Base_Units with integer arithmetic, with no floating-point number, and SHALL show both forms for confirmation.
4. THE Wallet SHALL require a separate explicit confirmation for each limit field, including the three payment fields, and a change to a field SHALL clear its confirmation, as it does today.
5. THE Wallet SHALL show the `payerAddress` in full and SHALL refuse a value that is not a `0x` address of 40 hexadecimal digits.
6. THE Wallet SHALL show the Allowed_Network and the Allowed_Asset as fixed text of a payment mandate, not as editable fields.
7. THE Wallet SHALL validate the form with the same rules as Requirement 2 and SHALL name every failing field.
8. THE Wallet SHALL NOT sign a mandate if any payment limit field is missing, invalid or unconfirmed.

### Requirement 15: Wallet payment approval screen

**User Story:** As an Owner, I want a clear screen that shows who gets paid, how much and on which network, taken from what the seller really asked, so that I can approve or decline a payment with confidence.

#### Acceptance Criteria

1. WHEN the Wallet receives a challenge whose purpose follows the payment grammar, THE Wallet SHALL show the payment approval screen; otherwise THE Wallet SHALL show the existing screen unchanged.
2. THE payment approval screen SHALL show the store (seller origin), the amount in USDC and in Base_Units, the asset, the network, the payTo address in full and the reason, each parsed from the signed purpose.
3. THE payment approval screen SHALL show no text taken from agent input, such as a tool argument or an explanation.
4. IF the parsed network is not the Allowed_Network or the parsed asset is not the Allowed_Asset, THEN THE payment approval screen SHALL disable approval and SHALL say that the payment is not on the test network.
5. THE payment approval screen SHALL say that approving covers this one payment and raises no limit.
6. THE payment approval screen SHALL offer approve with the Owner's passkey and decline with a signed decline.
7. THE payment approval screen SHALL keep every protection of the existing approval screen: hidden characters made visible, no pre-checked box, an expiry countdown, and a single decision per challenge.
8. THE Wallet SHALL format amounts with integer arithmetic only, and formatting then parsing an amount SHALL return the same Base_Units.
9. THE Wallet UI copy SHALL be short, playful and clear, in English, and any picture SHALL follow the theme rules of Requirement 1.

### Requirement 16: Revocation and the Relay

**User Story:** As an Owner, I want to know how a revoked mandate reaches the agent, so that I do not trust a path that is not there yet.

#### Acceptance Criteria

1. THE Pay_Tool SHALL read revocations only from the local file in `TTT_GUARD_REVOCATIONS`, checked on every payment decision.
2. IF a verified matching mandate is revoked in that file, THEN THE Pay_Tool SHALL treat it as not usable.
3. THE Pay_Tool SHALL NOT treat the Relay as a place where a revocation list lives, because the Relay keeps entries in memory for at most 300 seconds.
4. THE docs SHALL state that, until the gatekeeper spec publishes signed revocation lists, the Owner must copy the Wallet's list into the file for a revocation to reach the agent.
5. THIS feature SHALL NOT publish or fetch a revocation list.

### Requirement 17: Documentation and checks

**User Story:** As a judge or developer, I want the risks and the Kiro features used written down, so that I can trust and reproduce the work.

#### Acceptance Criteria

1. THE file `docs/threat-model.md` SHALL gain a section on agent payments that covers: a hijacked chat account spending inside a mandate, a hostile or changing seller (amount, payTo, a body with instructions), a compromised agent choosing the URL, a race on the daily limit, tampering with the Spend_Ledger or Mandate_Store, theft of the Pay_Key by same-user malware, an untrusted Relay, a stale local revocation list, approval fatigue, the Spend_Window edge, and the testnet-only rule.
2. THE section SHALL list the residual risks and what each layer does not protect.
3. THE file `docs/kiro-usage.md` SHALL record the Kiro features used for this feature: steering, the spec, hooks, MCP with the first MCP server of the project, Crew, the possible Kiro Power, and property-based testing.
4. THE Pay_Package README SHALL explain setup, the commands, the settings, the tool and its limits.
5. THE Doctor SHALL check the Pay_Key, the Pay_Server registration and the hook setup without printing any secret.

### Requirement 18: Testing and safety rules

**User Story:** As a maintainer, I want every limit proven by property tests and no secret anywhere, so that the money rules hold under any input.

#### Acceptance Criteria

1. THE Seal SHALL have property tests, with fast-check and at least 100 runs, stating that: a payment above `maxAmountPerPayment` is always rejected; the sum of spent plus new above `maxAmountPerDay` is always rejected; any network other than the Allowed_Network and any asset other than the Allowed_Asset is always rejected; any payer other than `payerAddress` is always rejected; a payment outside `notBefore` and `notAfter` is always rejected; an expired or revoked Payment_Mandate is always rejected; a counterparty other than the mandate's is always rejected.
2. THE Seal SHALL have a property test that `authorize` never throws and never accepts a malformed request, and a round-trip property for payment limits through `issueMandate` and `verifyMandate`.
3. THE Seal SHALL have preservation properties that non-payment limits and requests give the same results as before.
4. THE Pay_Package SHALL have property tests that: the daily total never passes `maxAmountPerDay` under any sequence of payments; concurrent decisions never pass it; a damaged ledger or store never resets the total and always denies; an approved over-limit payment never changes a limit; one approval authorizes one signing only; the purpose is built only from the Payment_Request and never from agent text.
5. THE Pay_Package SHALL have a property test that no output channel of the command, the tool or the logs ever contains the Pay_Key in any common encoding.
6. THE Wallet SHALL have property tests for the amount conversion and formatting round trip, for the confirmation rule of every payment field, and for the payment grammar parser.
7. THE tests SHALL use no private key from a real wallet and no real funds. Any key in a test SHALL be generated at run time and SHALL NOT be written to any output.
8. THE code and configuration SHALL contain no mainnet network id, RPC URL, facilitator URL or token address, except in tests that assert refusal.
9. THE commands in tasks and docs SHALL use `pnpm` scripts or `pnpm exec`, and SHALL NOT use `npx`.

## Decisions settled by the Owner

1. **Mandate delivery:** through the existing binding delivery endpoints of the Relay, with copy and paste as a fallback (Requirement 8).
2. **Counterparty_Key:** the seller's origin. The payTo is always shown in approvals and logged.
3. **Spend_Window:** a rolling 24 hours.
4. **Hooks:** the Pay_Server is named `ttt-pay`; the six Guard hook entries do not change; a dated live probe confirms it.
5. **Approval deadline:** the smaller of 290 seconds and the measured tool timeout minus 10 seconds.
6. **Commands:** a `ttt-pay` CLI in `packages/pay`, reusing Guard exports without changing the Guard.

### Requirement 19: Owner notification of payments inside a mandate

**User Story:** As an Owner, I want a short message on my phone when my agent has paid inside a mandate, so that I see what was spent without being asked.

#### Acceptance Criteria

1. WHEN a payment whose Payment_Decision was `allow` has settled (the final HTTP status is 2xx and the seller's settlement header reports success), THE Pay_Tool SHALL send one Telegram message to the Owner through the Guard notifier.
2. THE message SHALL be built by a pure function with a fixed template from verified facts only: the amount that was checked and signed, the Counterparty_Key (the origin of the URL the agent asked for), the payTo of the signed requirement, the total spent in the Spend_Window after this payment, and the mandate's `maxAmountPerDay`, with amounts shown in USDC through the Seal's formatter. An example is "Paid 0.01 USDC to https://shop.example within your mandate. Spent in the last 24 h: 0.03 of 0.20 USDC."
3. THE message SHALL NOT contain any part of the Untrusted_Body, any response header, any field of the settlement header (including the transaction hash), any URL path or query, any text supplied by the agent, any key, or any credential.
4. THE notification SHALL NOT delay the tool result and SHALL NOT change it. IF sending fails or times out, THEN THE Pay_Tool SHALL only write a log entry with the code `notify_failed` and SHALL NOT block, retry in a way that delays the tool, or reverse the payment, the Spend_Ledger entry or the result.
5. IF the Owner notification settings are missing, THEN THE Pay_Tool SHALL send nothing, SHALL write a log entry with the code `notify_skipped`, and SHALL NOT change the payment.
6. THE Pay_Tool SHALL send at most one notification per payment, and SHALL send none for a payment the Owner approved, a denied payment, or a payment that did not settle.
7. THE log entry for a notification SHALL hold no bot token, no chat id and no message text beyond the fixed code.

### Requirement 20: Scope boundary

**User Story:** As a maintainer, I want the limits of this feature written down, so that the gatekeeper spec starts from a clean line.

#### Acceptance Criteria

1. THIS feature SHALL NOT implement an OID4VP presentation, the verification of a shop credential by the agent, or any Gatekeeper or shop code; those belong to the gatekeeper spec.
2. THIS feature SHALL NOT publish, sign or fetch a revocation list.
3. THIS feature SHALL NOT change the Relay or the Registry.
