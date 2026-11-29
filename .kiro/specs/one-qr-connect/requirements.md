# Requirements Document

## Introduction

Today an Owner connects an agent in two rounds. `ttt-agent bind` shows one QR code (`trickortrust://bind?`) and the Owner signs a binding with one passkey check. Then `ttt-pay mandate receive` shows a second QR code (`trickortrust://mandate?`) and the Owner types the limits, ticks "I checked" boxes and signs a mandate with a second passkey check.

This feature lets the Owner connect an agent and set its spending limits with **one QR code and one passkey check**. A new command `ttt-pay connect` posts two offers to the existing Relay endpoint and shows one QR code that carries a new payload, `trickortrust://connect?v=1&...`. The payload also carries the proposed limits. A new Wallet Connect screen shows the agent fingerprint and the proposed limits, and one tap signs the binding and the mandate under one grant.

Findings from reading the code that shape these requirements:

- The Relay delivers each `/v1/bindings` offer exactly once (`apps/relay/src/app.ts`). A Connect therefore needs two offers, one for the binding and one for the mandate. The Relay does not change.
- `issueOwnerBinding` in `apps/wallet/src/flows/binding.ts` always calls `gate.request(['binding'])`. The gate in `apps/wallet/src/unlock/gate.ts` accepts only single steps and three pairs (`validSteps`). The `GrantSteps` type in `apps/wallet/src/unlock/grant-ledger.ts` lists the same shapes.
- `MAX_BINDING_MS` in `packages/seal/src/binding.ts` is 30 days (2,592,000,000 ms). Only `issueBinding` enforces it. `verifyBinding`, the Guard, Pay and the Gatekeeper do not cap the binding lifetime. The Wallet accepts 1, 7 and 30 days only. A 90-day Connect needs the Seal cap and the Wallet list to change.
- No Person_Credential means no binding today (`apps/wallet/src/flows/bind-agent.ts`, Requirement 18.11 of the wallet spec). The Connect_Screen therefore connects only an Owner who has a verified name, and the "Share my name" switch is always shown on a Connect_Screen that can connect.
- `prepareBindOffer` in `bind-agent.ts` checks that the relay origin is in the Owner's allowed hosts and that the agent DID differs from the Owner DID. Connect applies the same checks.
- `issueOwnerBinding` stores the binding in the Wallet before delivery and releases its Grant in a `finally` block. Connect passes in its own Grant, so the Connect caller owns and releases that Grant, and a failed Connect delivery must remove the stored binding.
- There is no Library origin in the Pay configuration today. Connect adds the optional setting `TTT_SHOP_ORIGIN`.
- No rule today in the Seal, Pay or the Gatekeeper makes a mandate expire no later than its binding. Connect adds that rule in the Wallet.
- The proposed limits in a QR code come from the agent's machine. The Wallet treats them as untrusted input, validates them with `validateMandateForm` and shows them to the Owner before anything is signed.
- Pairing codes, credentials and keys never reach logs or terminal output. The existing commands already follow this rule and the new command follows it too.

Note for the design phase: the design phase must read `mandate-intake.ts`, `scan-input.ts` and `revocation-triggers.ts` before deciding anything.

Out of scope: push notifications, the installer, renaming words across the app, visual redesign and the Registry button. A later spec adds optional push-notification fields to the Connect payload.

## Glossary

- **Seal**: The package `packages/seal`. Pure, deterministic, no network or UI code.
- **Guard**: The `ttt-guard` hook program and the `ttt-agent` commands in `packages/guard`.
- **Pay_CLI**: The command `ttt-pay` of the package `packages/pay`.
- **Connect_Command**: The new Pay_CLI subcommand `ttt-pay connect`.
- **Bind_Command**: The existing command `ttt-agent bind`.
- **Receive_Command**: The existing command `ttt-pay mandate receive`.
- **Wallet**: The PWA in `apps/wallet`.
- **Relay**: The service in `apps/relay`. Each offer posted to `/v1/bindings` delivers one credential exactly once.
- **Owner**: The human who approves in the Wallet.
- **Agent_Store**: The agent key store directory (`TTT_AGENT_STORE`).
- **Binding_Offer**: A Relay offer that carries the Binding_Credential back to the agent.
- **Mandate_Offer**: A Relay offer that carries the Payment_Mandate back to the agent.
- **Pairing_Code**: The secret that the agent sends with an offer and presents when it polls for the credential.
- **Connect_Payload**: The text `trickortrust://connect?v=1&...` shown as one QR code and as one line of text.
- **Proposed_Limits**: The counterparty, the maximum per payment, the maximum per day, the validity in days and the payer address that the Connect_Payload carries.
- **Library_Origin**: The Canonical_Origin of the Lab Library shop, read from the setting `TTT_SHOP_ORIGIN`, used as the default counterparty. No default value exists in the Pay configuration.
- **TTT_SHOP_ORIGIN**: An optional Pay setting, read from the environment or the Guard_Env_File, that holds the Library_Origin in Canonical_Origin form.
- **Guard_Env_File**: The existing environment file from which the Pay configuration reads settings.
- **Canonical_Origin**: An origin in the normalized `scheme://host[:port]` form that the Pay configuration already uses.
- **Allowed_Hosts**: The list of relay hosts that the Owner allows in the Wallet, which `prepareBindOffer` checks today.
- **Owner_DID**: The `did:jwk` identifier of the Owner key.
- **sharePerson**: The boolean option of `deliverMandate` in `apps/wallet/src/flows/mandate-offer.ts` that says whether the mandate discloses the Owner's name.
- **Base_Units**: Integer USDC base units (6 decimals). 20000 is 0.02 USDC.
- **Connect_Screen**: The new Wallet screen that opens from a scanned Connect_Payload.
- **Limits_Form**: On the Connect path, the Connect Edit sheet that the Edit button opens: the amounts, the counterparty and a validity choice of 7, 30 or 90 days. It has no free number input for days and no end-date input. The old Mandate screen keeps its own form (`MandateForm.tsx`) unchanged.
- **Unlock_Gate**: The Wallet module in `apps/wallet/src/unlock/gate.ts` that requests one passkey check and mints a grant.
- **Grant**: The object minted after one passkey check. Its time to live is 60 seconds.
- **Connect_Grant**: A Grant minted for the steps `['binding','mandate']` or `['binding','mandate','revocation-list']`.
- **First_List_Due**: The state in which `firstListDue` in `apps/wallet/src/flows/revocation-triggers.ts` says the Wallet owes its first revocation list publication.
- **Binding_Credential**: The signed credential that says an agent key belongs to an Owner.
- **Payment_Mandate**: A mandate whose action is `x402.pay`.
- **Owner_Fingerprint**: The short fingerprint (`XXXX-XXXX-XXXX-XXXX`) of the Owner key.
- **Agent_Fingerprint**: The short fingerprint of the agent key, in the same format.
- **Person_Credential**: The credential the Registry issues to the Owner.

## Requirements

### Requirement 1: The Connect command starts one pairing

**User Story:** As a developer who runs an agent, I want one command that shows one QR code, so that I connect the agent and its limits in one scan.

#### Acceptance Criteria

1. WHEN the Connect_Command starts, THE Connect_Command SHALL check the agent key, the relay origin, the payer address and the Proposed_Limits before any network call.
2. IF the agent key is missing, unreadable or undecryptable, THEN THE Connect_Command SHALL write a message that names the problem to the error output and exit with code 1.
3. IF the relay origin is missing or invalid, THEN THE Connect_Command SHALL write a message that names the problem to the error output and exit with code 1.
4. WHEN all checks pass, THE Connect_Command SHALL post one Binding_Offer and one Mandate_Offer to the Relay endpoint `POST /v1/bindings`, each with its own Pairing_Code drawn from 32 random bytes.
5. IF either offer is not accepted with status 201 and a valid offer id, THEN THE Connect_Command SHALL write a message to the error output and exit with code 1.
6. WHEN both offers are accepted, THE Connect_Command SHALL write one terminal QR code of the Connect_Payload, the same Connect_Payload text on one line and the Agent_Fingerprint.
7. IF the terminal QR code cannot be drawn, THEN THE Connect_Command SHALL still write the Connect_Payload text on one line.
8. THE Connect_Command SHALL keep both Pairing_Codes in memory only and SHALL write neither of them to the terminal or to any log.

### Requirement 2: Proposed limits and their defaults

**User Story:** As a developer, I want sensible default limits that I can change with flags, so that the Owner sees a ready proposal without the command asking me questions.

#### Acceptance Criteria

1. THE Connect_Command SHALL propose these defaults when no flag and no configuration value overrides them: counterparty equal to the Library_Origin (`TTT_SHOP_ORIGIN`), maximum per payment of 20000 Base_Units (0.02 USDC), maximum per day of 100000 Base_Units (0.10 USDC) and validity of 90 days.
2. THE Connect_Command SHALL take the payer address from the agent's Pay_Key, as the Receive_Command does.
3. WHERE the flag `--counterparty <origin>` is given, THE Connect_Command SHALL use that origin, in Canonical_Origin form, as the counterparty.
4. WHERE the flag `--max-per-payment <usdc>` is given, THE Connect_Command SHALL use that amount as the maximum per payment.
5. WHERE the flag `--max-per-day <usdc>` is given, THE Connect_Command SHALL use that amount as the maximum per day.
6. WHERE the flag `--days <n>` is given, THE Connect_Command SHALL accept only the values 7, 30 and 90 and SHALL use that number as the validity in days.
7. IF a flag value is malformed, including a `--days` value other than 7, 30 or 90, THEN THE Connect_Command SHALL write a usage message to the error output and exit with code 2 before any network call.
8. IF the maximum per payment is greater than the maximum per day, or any amount is zero, THEN THE Connect_Command SHALL write a message that names the offending value and exit with code 1 before any network call.
9. THE Connect_Command SHALL convert every USDC amount to integer Base_Units without floating-point arithmetic.
10. THE Connect_Command SHALL ask no interactive question about limits.
11. THE Pay configuration SHALL accept the optional setting `TTT_SHOP_ORIGIN` from the environment or the Guard_Env_File and SHALL normalize it to Canonical_Origin form. A value that is not a valid Canonical_Origin SHALL NOT make the Pay configuration load fail.
12. IF neither the flag `--counterparty` nor `TTT_SHOP_ORIGIN` is set, THEN THE Connect_Command SHALL write a message that names the missing setting to the error output and exit with code 1 before any network call.
13. IF `TTT_SHOP_ORIGIN` is set but is not a valid Canonical_Origin, THEN THE Connect_Command SHALL write a message that names `TTT_SHOP_ORIGIN` and says to use an origin like `https://shop.example` to the error output and exit with code 1 before any network call. Only the Connect_Command fails for this reason.
14. THE pay tool and THE Receive_Command SHALL ignore `TTT_SHOP_ORIGIN` entirely, whether it is unset, empty or invalid.

### Requirement 3: The Connect payload

**User Story:** As a maintainer, I want a versioned wire format for the Connect text, so that the Wallet and the agent agree on it and a later spec can add fields without breaking v=1.

#### Acceptance Criteria

1. THE Guard wire module SHALL encode a Connect_Payload as `trickortrust://connect?v=1&` followed by percent-encoded fields: the agent DID, the relay origin, the Binding_Offer id, the Mandate_Offer id, the payer address, the counterparty, the maximum per payment, the maximum per day and the validity in days.
2. THE Guard wire module SHALL decode a Connect_Payload back into its fields and SHALL validate each field with the same rules as the Bind payload and the Mandate payload (DID, relay origin, offer id, payer address).
3. FOR ALL valid Connect payload values, decoding the encoded text SHALL return a value equal to the original (round-trip property).
4. FOR ALL valid Connect payload values, encoding the decoded text SHALL return the same text (round-trip property).
5. WHEN a Connect_Payload contains a field that this version does not define, THE Guard wire module SHALL ignore that field and decode the defined fields.
6. IF the Connect_Payload has a `v` other than 1, a missing required field, a repeated field, a malformed field or a text longer than the maximum payload length, THEN THE Guard wire module SHALL return a decode error.
7. FOR ALL arbitrary text input, THE Guard wire module SHALL return a decoded value or a decode error and SHALL NOT throw.
8. THE Guard wire module SHALL leave the encoding and decoding of the Bind payload and the Mandate payload unchanged.
9. THE Wallet scan routing in `apps/wallet/src/ui/scan-input.ts` SHALL route a text that starts with `trickortrust://connect?` to the Connect_Screen and SHALL route Bind and Mandate texts as before.

### Requirement 4: The agent waits for the binding, then the mandate

**User Story:** As a developer, I want the Connect_Command to verify the binding exactly as `ttt-agent bind` does, so that connecting in one scan is as safe as connecting in two.

#### Acceptance Criteria

1. WHEN the Connect_Command has shown the QR code, THE Connect_Command SHALL poll the Binding_Offer every 2 seconds with its Pairing_Code in the header `X-Pairing-Code`, for at most 300 seconds counted from the moment the offers were posted.
2. WHEN a Binding_Credential arrives, THE Connect_Command SHALL verify it with the Seal, check that its subject and key binding equal the agent DID, and show the Owner_Fingerprint.
3. IF verification fails or the subject does not match the agent DID, THEN THE Connect_Command SHALL write a message that names the reason to the error output, store nothing and exit with code 1.
4. WHERE the flag `--owner <did:jwk>` is given, THE Connect_Command SHALL accept the binding only when its issuer equals the pinned Owner, and SHALL otherwise write the pinned and the received fingerprints to the error output and exit with code 1.
5. IF the flag `--owner` is not given, THEN THE Connect_Command SHALL ask the Owner to type `y` within 60 seconds and SHALL treat any other answer, end of input or a timeout as "not confirmed" with exit code 1.
6. IF the flag `--owner` is not given and the terminal is not interactive, THEN THE Connect_Command SHALL write a message that asks for `--owner` and exit with code 1.
7. WHEN the binding is confirmed, THE Connect_Command SHALL store `binding.json` in the Agent_Store with owner-only permissions, using the same file format as the Bind_Command.
8. WHEN `binding.json` is stored, THE Connect_Command SHALL poll the Mandate_Offer with the same 2-second interval and the same 300-second deadline counted from the moment the offers were posted.
9. WHEN a mandate credential arrives, THE Connect_Command SHALL run the same acceptance checks as the Receive_Command, store the mandate in the Mandate_Store and exit with code 0.
10. IF the 300-second deadline passes before the binding arrives, THEN THE Connect_Command SHALL write a timeout message to the error output and exit with code 1.
11. THE Connect_Command SHALL exit with code 0 only after the binding and the mandate are both stored.

### Requirement 5: Partial failure on the agent side

**User Story:** As a developer, I want a clear message when the agent is connected but the limits did not arrive, so that I know what to run next.

#### Acceptance Criteria

1. IF the binding is stored and the mandate does not arrive before the 300-second deadline, THEN THE Connect_Command SHALL write a message that says the agent is connected, that the limits were not received, and that `ttt-pay mandate receive` retries the limits, and SHALL exit with code 1.
2. IF the binding is stored and the mandate credential fails the acceptance checks, THEN THE Connect_Command SHALL write the reason from the Receive_Command checks, the same retry message and exit with code 1.
3. IF the binding is not stored, THEN THE Connect_Command SHALL store no mandate, whatever the Mandate_Offer holds.
4. THE Connect_Command SHALL leave the stored `binding.json` in place after a mandate failure.

### Requirement 6: The Wallet Connect screen

**User Story:** As an Owner, I want one screen that shows who is knocking and which limits are proposed, so that I decide with one tap.

#### Acceptance Criteria

1. WHEN the Wallet scans a valid Connect_Payload, THE Connect_Screen SHALL show, from top to bottom: the title "Who's knocking at your door?", the Agent_Fingerprint in a large size, a spending limits card, the "Share my name" switch, and the button "Connect · up to {max per day} a day".
2. THE Connect_Screen SHALL fill {max per day} with the maximum per day of the limits currently shown, formatted in USDC.
3. THE spending limits card SHALL show the counterparty, the maximum per payment, the maximum per day and the validity in days, and SHALL offer an Edit button.
4. WHEN the Owner taps Edit, THE Connect_Screen SHALL open the Limits_Form filled with the proposed values, with the validity shown as three buttons (7, 30 and 90 days) and the proposed validity selected.
5. WHEN the Owner saves the Limits_Form, THE Connect_Screen SHALL show the saved values in the spending limits card and SHALL use them for the mandate and the binding.
6. THE Connect_Screen SHALL show no "I checked" box.
7. WHEN the Wallet decodes a Connect_Payload, THE Wallet SHALL validate the Proposed_Limits with `validateMandateForm` as if the Owner had typed them.
8. IF the Proposed_Limits fail `validateMandateForm`, THEN THE Connect_Screen SHALL show which field is invalid, SHALL disable the Connect button until the Owner fixes the values in the Limits_Form (for a validity other than 7, 30 or 90, the Owner picks one of the three buttons), and SHALL never sign the invalid values.
9. IF the scanned text is not a valid Connect_Payload, THEN THE Wallet SHALL show a message that the code could not be read and SHALL sign nothing.
10. IF the Wallet has no Owner key, THEN THE Connect_Screen SHALL tell the Owner to set up the Wallet first and SHALL sign nothing.
11. THE Wallet SHALL treat the Connect_Payload as untrusted input and SHALL take no value from it into a signed credential without validation.
12. IF the relay origin in the Connect_Payload is not in the Allowed_Hosts, THEN THE Connect_Screen SHALL show the message "host not allowed" and THE Wallet SHALL sign nothing.
13. IF the agent DID in the Connect_Payload equals the Owner_DID, THEN THE Connect_Screen SHALL refuse the Connect and THE Wallet SHALL sign nothing.
14. THE Connect_Screen SHALL run the checks of criteria 12 and 13 before it enables the Connect button, and THE Wallet SHALL run them again on the "Try again" path of Requirement 9.
15. THE Connect_Screen SHALL accept only a validity of 7, 30 or 90 days (default 90), all within the binding lifetime cap of Requirement 10. IF the `days` value of the Connect_Payload is not 7, 30 or 90, THEN THE Connect_Screen SHALL count it as invalid limits, SHALL name the field "validity", and SHALL keep the Connect button disabled until the Owner picks one of the three choices in the Limits_Form. THE Connect_Screen SHALL offer no free number input and no end-date input for the validity.

### Requirement 7: Share my name

**User Story:** As an Owner, I want to choose whether the agent shows my name, so that I keep control of what is disclosed.

#### Acceptance Criteria

1. WHILE a valid Person_Credential exists in the Wallet, THE Connect_Screen SHALL show a "Share my name" switch that is ON by default.
2. WHILE no valid Person_Credential exists in the Wallet, THE Connect_Screen SHALL tell the Owner to get their verified name first and THE Wallet SHALL sign nothing.
3. WHEN the Owner turns the switch OFF, THE Wallet SHALL call `deliverMandate` with `sharePerson` set to false.
4. WHEN the switch is ON, THE Wallet SHALL call `deliverMandate` with `sharePerson` set to true.
5. THE Connect_Screen SHALL show the "Share my name" switch on every Connect_Screen state in which the Connect button can be enabled.

### Requirement 8: One passkey check

**User Story:** As an Owner, I want one biometric check for the whole Connect, so that connecting is quick and still deliberate.

#### Acceptance Criteria

1. THE Unlock_Gate SHALL accept the step sequences `['binding','mandate']` and `['binding','mandate','revocation-list']` in addition to the sequences it accepts today.
2. THE GrantSteps type SHALL include both new sequences.
3. THE Unlock_Gate SHALL keep rejecting every other sequence with the denial `invalid_steps`.
4. WHEN the Owner taps the Connect button and the limits are valid, THE Wallet SHALL request one Connect_Grant with one passkey prompt.
5. WHEN First_List_Due is true, THE Wallet SHALL request the sequence `['binding','mandate','revocation-list']`.
6. WHEN First_List_Due is false, THE Wallet SHALL request the sequence `['binding','mandate']`.
7. WHEN `issueOwnerBinding` receives an existing Grant, THE Wallet SHALL use that Grant, SHALL NOT call `gate.request` and SHALL NOT release that Grant, because the caller owns it.
8. WHEN `issueOwnerBinding` receives no Grant, THE Wallet SHALL behave as before and request `['binding']`.
9. WHEN the Wallet holds a Connect_Grant, THE Wallet SHALL perform these steps in this order: sign the binding, post the binding to its Binding_Offer, sign the mandate, post the mandate to its Mandate_Offer, publish the first revocation list when First_List_Due is true.
10. THE Wallet SHALL keep the Grant time to live at 60 seconds.
11. WHEN a Connect ends in success or in any failure, THE Connect caller in the Wallet SHALL release the Connect_Grant exactly once, since `issueOwnerBinding` does not release a Grant it received (criterion 7).
12. IF the Connect_Grant is expired, used for a different step, or already spent, THEN THE Wallet SHALL refuse to sign and SHALL report that the passkey check must be repeated.
13. THE Wallet SHALL use the validity shown on the Connect_Screen (7, 30 or 90 days, 90 by default) as the lifetime of the binding created by Connect and as the lifetime of the mandate created by Connect.
14. WHEN `issueOwnerBinding` receives no Grant, THE Wallet SHALL keep releasing the Grant it requested, as before.

### Requirement 9: Partial failure in the Wallet

**User Story:** As an Owner, I want to know exactly what arrived when something fails, so that I can retry safely.

#### Acceptance Criteria

1. IF signing or posting the binding fails, THEN THE Wallet SHALL sign no mandate, post nothing more, release the Connect_Grant and show an error message that names the cause.
2. IF the binding was delivered and signing or posting the mandate fails, THEN THE Wallet SHALL show the message "Connected, but your limits didn't arrive." and a "Try again" button.
3. WHEN the Owner taps "Try again", THE Wallet SHALL run the Allowed_Hosts check and the agent-DID check of Requirement 6, request a new passkey check, sign and post a mandate for the same Mandate_Offer, and SHALL NOT sign or post the binding again.
4. IF the Mandate_Offer has expired or was already used, THEN THE Wallet SHALL tell the Owner to run `ttt-pay mandate receive` on the agent machine.
5. IF the first revocation list publication fails after both credentials were delivered, THEN THE Wallet SHALL keep the binding and the mandate as delivered and SHALL report the publication failure in the same way as the existing Mandate flow does.
6. WHEN both credentials were delivered, THE Wallet SHALL show the message "Sent! Now type y on your PC to finish connecting {agent}. It can pay up to {maxPerDay} a day.", because the agent is connected only after the Owner confirms on the PC.
7. IF the delivery of the Connect binding fails, THEN THE Wallet SHALL delete the binding it stored in the Wallet for that Connect, so that the Agents list shows no agent that was not connected.
8. THE Wallet SHALL keep the current behavior of the old Bind path, which does not delete the stored binding when delivery fails.
9. WHEN the Connect succeeds, THE Wallet SHALL show the binding and the mandate in the Wallet exactly as they appear after the old Bind flow and the old Mandate flow.
10. IF the post of the binding to the Binding_Offer returns status 404 or 409 (the Relay offer has expired or was already used; offers live 5 minutes), THEN THE Connect_Screen SHALL show the message "This QR code expired. Run ttt-pay connect again on your PC and scan the new one. Nothing was signed for the agent." and THE Wallet SHALL send nothing more. For any other binding failure, THE Connect_Screen SHALL keep the existing error message of criterion 1. THE Wallet function `deliverConnect` SHALL expose the HTTP status of a failed binding post, so that the Connect_Screen can tell 404 and 409 apart from other failures.

### Requirement 10: Binding lifetime of 90 days

**User Story:** As an Owner, I want the connection to last 90 days, so that I do not reconnect every month.

#### Acceptance Criteria

1. THE Seal SHALL set `MAX_BINDING_MS` to 7,776,000,000 ms (90 days).
2. THE Seal SHALL accept a binding whose lifetime is at most 90 days and SHALL reject one longer than 90 days with the reason `invalid_expiry`.
3. THE Wallet `issueOwnerBinding` SHALL accept the validity values 1, 7, 30 and 90 days.
4. IF the validity is not one of 1, 7, 30 or 90 days, THEN THE Wallet `issueOwnerBinding` SHALL return the error `invalid_validity` and SHALL request no Grant.
5. THE existing Bind screen SHALL keep its choices of 1, 7 and 30 days, with 30 days as its default, unless a later spec changes them.
6. A test SHALL prove that `verifyBinding`, the Guard `loadBinding`, THE Pay_CLI and THE Gatekeeper accept a valid binding with a lifetime of 90 days, because only `issueBinding` caps the lifetime today.
7. THE mandate that Connect creates SHALL expire no later than the binding that Connect creates.
8. FOR ALL binding lifetimes from 1 second to 90 days, signing then verifying a binding SHALL succeed, and FOR ALL lifetimes above 90 days it SHALL fail.
9. THE Wallet SHALL compute `notBefore`, the binding expiry and the mandate expiry (`notAfter`) of a Connect from the same single clock reading, using the same number of days for both, because no rule in the Seal, Pay or the Gatekeeper enforces criterion 7.
10. THE Limits_Form opened from the Connect_Screen SHALL offer no end-date input. THE Wallet SHALL derive the mandate end date as `notAfter = now + days` and SHALL set `notBefore = now`, so that the mandate end date is never after the binding expiry.
11. THE validity shown and validated on the Connect_Screen SHALL be one of 7, 30 or 90 days, which respects the 90-day cap of criterion 2, and the mandate end date SHALL follow the derivation rule of criterion 10.

### Requirement 11: Existing flows keep working

**User Story:** As a current user, I want the old commands and screens to work as before, so that this feature breaks nothing.

#### Acceptance Criteria

1. THE Bind_Command SHALL keep its behavior, output and exit codes unchanged.
2. THE Receive_Command SHALL keep its behavior, output and exit codes unchanged.
3. THE Wallet Bind screen and Mandate screen SHALL keep their behavior unchanged, including the "I checked" boxes of the Mandate screen.
4. THE Relay SHALL keep its endpoints, limits and behavior unchanged.
5. WHEN the existing test suites run, THE test suites of the Seal, the Guard, the Pay_CLI, the Wallet, the Relay and the Gatekeeper SHALL pass.

### Requirement 12: Messages and privacy

**User Story:** As a user, I want clear friendly text and no leaked secrets, so that I understand each step and stay safe.

#### Acceptance Criteria

1. THE Wallet SHALL define every new user-facing text in English in `apps/wallet/src/ui/messages.ts`.
2. THE Pay_CLI SHALL define every new user-facing text in English in the Pay messages file.
3. THE Connect_Command and THE Wallet SHALL write no Pairing_Code, credential, private key or payer key to any log, console output or error message.
4. THE Connect_Command SHALL write the Connect_Payload text, which holds public values only, and no other offer secret.
5. IF an error message must name a failed value, THEN THE Connect_Command and THE Wallet SHALL name the field and SHALL NOT repeat a secret value.

### Requirement 13: Security properties

**User Story:** As a maintainer, I want the new paths covered by properties, so that a regression is caught by tests.

#### Acceptance Criteria

1. FOR ALL Proposed_Limits that `validateMandateForm` rejects, THE Wallet SHALL sign no mandate.
2. FOR ALL Connect_Payloads whose counterparty, amounts or validity are outside the Wallet's rules, THE Wallet SHALL show an error and SHALL sign nothing.
3. FOR ALL failure points in the Connect sequence, THE Wallet SHALL release the Connect_Grant exactly once.
4. FOR ALL Connect_Grants, THE Wallet SHALL sign each credential kind at most once per grant.
5. FOR ALL binding credentials whose issuer, subject or key binding does not match the expectation, THE Connect_Command SHALL store no `binding.json`.
6. FOR ALL runs of the Connect_Command, no Pairing_Code SHALL appear in the terminal output or the logs.
7. FOR ALL Connect_Payloads whose relay origin is not in the Allowed_Hosts, THE Wallet SHALL sign nothing.
8. FOR ALL Connect_Payloads whose agent DID equals the Owner_DID, THE Wallet SHALL sign nothing.
9. FOR ALL Connects whose binding delivery fails, THE Wallet SHALL hold no stored binding for that Connect afterwards.
10. FOR ALL calls of `issueOwnerBinding` that receive an existing Grant, `issueOwnerBinding` SHALL leave that Grant unreleased.
11. FOR ALL Connects, THE Wallet SHALL set the mandate expiry no later than the binding expiry.
