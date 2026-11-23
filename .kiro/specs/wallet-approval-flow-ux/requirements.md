# Requirements Document

## Introduction

A real end-to-end run (Registry, Wallet on Edge with a PRF passkey, Relay, Guard, Kiro Crew over Telegram) worked, but the Owner-facing flows were confusing and one of them could hide the dangerous part of a command. This feature makes the Guard approval flow, the binding flow and the Identity screen clear and safe for a real person.

The scope is the flow, the texts and what the Owner sees:

- A dedicated Guard approval screen with a direct Approve / Deny decision.
- A clear final state after Approve or Deny.
- A friendly message for an expired or already answered link.
- Safe display of long and tricky commands: the Owner must never approve text they cannot see.
- A smoother binding flow and a clearer Identity screen.
- A clearer Telegram notification.

Nothing in the security model changes. Signature checks, allow-lists, the Content Security Policy, the Relay protocol, binding verification and the rule that the Wallet imports only `@trick-or-trust/guard/wire` stay as they are, and every failure stays fail closed. The Challenge shape (`nonce`, `audience`, `purpose`, `expiresAt`) does not change, so a shortened purpose and removed hidden characters are signalled inside the signed `purpose` text itself. The Relay keeps returning the same 404 for every unknown, expired or answered id.

No visual redesign is part of this feature. A later spec will style the screens. The new markup is clean, mobile-first and accessible (headings, labelled controls, `role="status"` and `role="alert"` live regions, keyboard operable, no information carried by colour alone). All UI text is English with a short, plain, friendly Halloween tone (ghosts and pumpkins, nothing dark).

## Glossary

- **Wallet**: The installable web app (PWA) in `apps/wallet` that holds the Owner's keys and credentials and signs approvals and bindings.
- **Guard**: The package `packages/guard` that intercepts sensitive agent actions, builds the Challenge, notifies the Owner and waits for the answer.
- **Relay**: The service in `apps/relay` that carries Challenges, responses and binding offers between the Guard, the agent CLI and the Wallet.
- **Seal**: The deterministic core library in `packages/seal` that signs and verifies Challenges and credentials.
- **Wire_Module**: The pure, browser-safe module `@trick-or-trust/guard/wire`. It is the only part of the Guard that the Wallet may import.
- **Owner**: The human who approves or declines requests in the Wallet.
- **Agent**: The Owner's bot, which has its own `did:jwk` identifier.
- **Challenge**: The signed-request object with `nonce`, `audience`, `purpose` and `expiresAt`. The `audience` is the Agent's DID.
- **Purpose**: The text in a Challenge that tells the Owner what the Agent wants to do.
- **Purpose_Builder**: The function `buildPurpose` in the Guard that produces the Purpose from the tool name and the key target.
- **Purpose_Inspector**: A new pure function in the Wire_Module that analyses a Purpose and reports whether it is shortened and whether it contains invisible characters. The Guard and the Wallet both use it.
- **Purpose_Limit**: The maximum Purpose length, 256 UTF-16 code units.
- **Shortened_Marker**: The exact separator ` … ` (space, U+2026, space) that the Purpose_Builder places between the start and the end of a Purpose that was too long. The Wire_Module exports it as a constant.
- **Hidden_Character**: Any Unicode format character (general category Cf), which includes the bidirectional controls U+202A to U+202E and U+2066 to U+2069, zero-width characters such as U+200B to U+200D and U+2060, and the byte order mark U+FEFF.
- **Hidden_Character_Escape**: The visible text `<U+XXXX>` (upper-case hexadecimal, at least four digits) that replaces one Hidden_Character in a Purpose.
- **Cleaned_Text**: The text that the Purpose_Builder produces from a tool name or a target after it removes control characters and replaces each Hidden_Character with its Hidden_Character_Escape, before the length limit is applied.
- **Acknowledgement_Checkbox**: The checkbox on the Approval_Screen labelled "I understand part of this command is hidden or changed, and I still want to approve it." that the Owner must tick before Approve is enabled for a shortened or hidden-character Purpose.
- **Guard_Approval**: A Challenge that reaches the Wallet through an Approval_Link and is answered through the Relay, with no mandate request attached.
- **Approval_Link**: The Wallet URL `#/approve?...` that the Guard sends to the Owner. It carries the Relay origin and the Challenge id.
- **Approval_Screen**: The new dedicated Wallet screen that shows one Guard_Approval and its decision.
- **Manual_Flow**: The existing flow where the Owner opens the Approvals list and the signed response is copied by hand to the requester.
- **Decline**: A signed refusal that the Wallet produces with the Owner's passkey and posts to the Relay.
- **Final_State**: The Approval_Screen after the Owner chose Approve or Deny.
- **Bind_Text**: The single text `trickortrust://bind?v=1&did=…&relay=…&id=…` that the Agent CLI prints and that `decodeBindPayload` parses.
- **Agent_CLI**: The `ttt-agent` command line tool in `packages/guard`, including its `bind` command.
- **Short_Fingerprint**: The value `XXXX-XXXX-XXXX-XXXX` that `ownerFingerprint` in the Seal computes from a `did:jwk`.
- **Registry**: The issuer service in `apps/registry` that issues person credentials.
- **Message_Catalog**: The Wallet's `apps/wallet/src/ui/messages.ts` and the Guard's message files, including `packages/guard/src/agent-cli/bind-messages.ts`, with their existing length and word limits and banned-word lists.

## Requirements

### Requirement 1: Dedicated Guard approval screen

**User Story:** As an Owner, I want a screen made for approving what my agent wants to run, so that I can see the action and decide without reading confusing generic text.

#### Acceptance Criteria

1. WHEN a Guard_Approval is shown, THE Approval_Screen SHALL display the heading "Your agent wants to run:" once.
2. WHEN a Guard_Approval is shown, THE Approval_Screen SHALL display the Purpose in a monospace block that wraps long lines and does not require horizontal scrolling on a 320 CSS pixel wide viewport.
3. WHEN a Guard_Approval is shown, THE Approval_Screen SHALL omit the "Requested action" row and its "Not stated" value.
4. WHEN a Guard_Approval is shown, THE Approval_Screen SHALL omit the generic heading "Is this really you?" and SHALL NOT repeat any heading text inside the screen frame and the card.
5. WHEN the Purpose has the form `X: X` (the same text before and after the first `: `), THE Approval_Screen SHALL display `X` once, so that a Purpose from an older Guard that still repeats the target reads cleanly.
6. WHEN a Guard_Approval is shown, THE Approval_Screen SHALL show "From" with the text "Your agent" followed by the Short_Fingerprint of the Challenge `audience`.
7. WHEN a Guard_Approval is shown, THE Approval_Screen SHALL place the full `audience` DID inside a collapsed "details" disclosure element.
8. IF the `audience` is not a valid `did:jwk`, THEN THE Approval_Screen SHALL show "Your agent" with the text "unknown fingerprint" and SHALL keep the decision available only through the deny path.
9. THE Approval_Screen SHALL show the time left and keep it current at least once per second until the Final_State.
10. WHERE the Challenge arrives with a mandate request or without a Relay target, THE Wallet SHALL keep using the existing Approvals screen unchanged.

### Requirement 2: Direct decision from the approval link

**User Story:** As an Owner, I want the link from Telegram to open Approve and Deny directly, so that I do not need an extra click.

#### Acceptance Criteria

1. WHEN the Owner opens a valid Approval_Link and the Relay returns a Challenge that has not expired, THE Wallet SHALL show the Approve and Deny buttons on the Approval_Screen without any intermediate "Approvals" button or navigation.
2. WHEN the Approval_Screen shows a Challenge, THE Wallet SHALL register the Challenge as pending with the existing `receiveChallenge` flow before the Owner can approve it.
3. IF `receiveChallenge` rejects the Challenge, THEN THE Approval_Screen SHALL show the matching existing error message and SHALL NOT show the Approve button.
4. IF the Challenge has expired, THEN THE Approval_Screen SHALL show "Too slow, ghost! This request expired and was not approved." and SHALL NOT show the Approve and Deny buttons.
5. IF the Approval_Link has an invalid Relay origin, THEN THE Wallet SHALL send no request and SHALL show the existing "Host not allowed" message.
6. WHEN the Owner opens the Approvals list without an Approval_Link, THE Wallet SHALL show the existing Approvals screen.

### Requirement 3: Deny asks for the passkey, and says why

**User Story:** As an Owner, I want to know why Deny asks for my passkey, so that the prompt does not feel like a bug.

#### Acceptance Criteria

1. WHILE the Approval_Screen offers the Deny button, THE Approval_Screen SHALL show the line "Confirm with your passkey so nobody else can say no for you." next to it.
2. WHEN the Owner presses Deny, THE Wallet SHALL request the passkey and SHALL sign the Decline with the existing `denyChallenge` flow.
3. IF the passkey check fails or is cancelled during Deny, THEN THE Approval_Screen SHALL show a short message that the request was declined on this device but the agent was not told, and SHALL keep the request from being approved.
4. THE Wallet SHALL mark a Challenge as decided exactly once, so a Challenge that was approved or declined cannot be answered again.

### Requirement 4: Clear Final_State after Approve or Deny

**User Story:** As an Owner, I want a clear end state after I decide, so that I know what happened and cannot press the buttons again.

#### Acceptance Criteria

1. WHEN the Owner has approved and the Relay confirmed delivery of the response, THE Approval_Screen SHALL show "✅ Approved. Your agent can go on." in a `role="status"` region.
2. WHEN the Owner has declined and the Relay confirmed delivery of the Decline, THE Approval_Screen SHALL show "🚫 Declined. Your agent was told not to retry." in a `role="status"` region.
3. WHEN the Owner has chosen Approve or Deny, THE Approval_Screen SHALL stop the countdown and hide the Approve and Deny buttons.
4. WHEN the Approval_Screen is in the Final_State, THE Approval_Screen SHALL show a Close button as its only button, except for the Retry button defined in criterion 6, which appears only for a retryable delivery failure.
5. WHEN the Owner presses Close, THE Wallet SHALL remove the Challenge from the incoming list and SHALL navigate to the Identity screen.
6. IF delivery to the Relay fails because of a network error, a timeout or an HTTP 5xx status while the Challenge has not expired, THEN THE Approval_Screen SHALL show the existing "not delivered" message in a `role="alert"` region and a Retry button that resends the same signed response without signing again.
7. IF delivery to the Relay fails with a network error, a timeout or an HTTP 5xx status and the Challenge has expired, THEN THE Approval_Screen SHALL show the expiry message and SHALL NOT show the Retry button.
8. WHILE delivery to the Relay is in progress, THE Approval_Screen SHALL NOT show the final "Approved" or "Declined" message.
9. WHEN a Guard_Approval is in the Final_State, THE Approval_Screen SHALL NOT show the response JWS or the label "Response to give to the requester" outside the technical details disclosure.
10. WHERE the Wallet shows a response that the Owner must pass to the requester by hand (the Manual_Flow), THE Wallet SHALL show it inside a collapsed "technical details" disclosure element.
11. IF the Relay answers the response post with HTTP status 404, THEN THE Approval_Screen SHALL show the `not_found` message defined in Requirement 5 criterion 2 in a `role="alert"` region and SHALL NOT show the Retry button, because the Challenge no longer exists and a retry can only fail again.
12. IF the Relay answers the response post with an HTTP status other than 2xx, 404 and 5xx, THEN THE Approval_Screen SHALL show the existing "not delivered" message in a `role="alert"` region and SHALL NOT show the Retry button.

### Requirement 5: Friendly message for an expired or answered link

**User Story:** As an Owner, I want a clear message when an approval link no longer works, so that I know to ask my agent again.

#### Acceptance Criteria

1. WHEN the Relay answers a Challenge fetch or a response post with HTTP status 404, THE Wallet SHALL report a distinct `not_found` error code from the Relay transport (`apps/wallet/src/flows/relay.ts`).
2. WHEN the Approval_Screen receives the `not_found` code from a Challenge fetch or from a response post, THE Approval_Screen SHALL show "⏰ This request expired or was already answered. If it was you, ask your agent to try again." in a `role="alert"` region and SHALL NOT show a Retry button.
3. WHEN the Relay answers a Challenge fetch with a status other than 200 and 404, THE Wallet SHALL keep the code `rejected` and the existing message "The Relay turned this away. Nothing was delivered."
4. THE Relay SHALL keep returning the same status and the same body for an unknown, expired and already answered Challenge id.
5. THE Wallet SHALL show one message for the `not_found` code and SHALL NOT state or imply which of the two causes (expired or answered) applies.
6. WHEN the Relay answers a response post with HTTP status 404, THE Wallet SHALL show the same message as in criterion 2 and SHALL NOT offer a Retry.

### Requirement 6: Long commands are never hidden from the Owner

**User Story:** As an Owner, I want to see both the start and the end of a long command, so that I never approve text I cannot see.

#### Acceptance Criteria

1. WHEN the cleaned Purpose is at most the Purpose_Limit, THE Purpose_Builder SHALL return it complete and without the Shortened_Marker.
2. WHEN the cleaned Purpose is longer than the Purpose_Limit, THE Purpose_Builder SHALL return the start of the text, the Shortened_Marker and the end of the text, with a total length of at most the Purpose_Limit.
3. WHEN the Purpose_Builder shortens a Purpose, THE Purpose_Builder SHALL split the available length so that the end part is at least 64 UTF-16 code units, or the whole remaining text if that is shorter.
4. WHEN the Purpose_Builder cuts a Purpose, THE Purpose_Builder SHALL cut on code point boundaries and SHALL NOT leave a lone surrogate at either cut.
5. WHEN the Purpose_Builder shortens a Purpose, THE Purpose_Builder SHALL end the returned text with the last characters of the cleaned input.
6. WHEN the tool name alone is as long as the Purpose_Limit or longer, THE Purpose_Builder SHALL apply the same start, Shortened_Marker and end shortening to the tool name.
7. THE Purpose_Builder SHALL NOT end a shortened Purpose with a bare `…` that hides the end of the command.
8. WHEN the Purpose contains the Shortened_Marker, THE Purpose_Inspector SHALL report the Purpose as shortened.
9. WHEN the Approval_Screen shows a Purpose that the Purpose_Inspector reports as shortened, THE Approval_Screen SHALL show "⚠️ Long command: part of it is hidden. Only approve if you expected this." directly above the Purpose block in a `role="alert"` region.
10. WHEN the Purpose already contains the Shortened_Marker because the original command contained it, THE Wallet SHALL show the same warning, so that a false warning is the worst outcome.
11. WHEN the Guard builds the Telegram message, THE Guard SHALL include the Purpose with the start, the Shortened_Marker and the end intact, and SHALL NOT cut it again.
12. THE Purpose_Builder SHALL leave the Challenge shape, the Seal's Challenge validation and the Relay protocol unchanged.
13. WHEN the Cleaned_Text of the tool name equals the Cleaned_Text of the target, THE Purpose_Builder SHALL return that text once and SHALL NOT return the form `X: X`.
14. WHEN the Purpose_Builder returns the text once under criterion 13, THE Purpose_Builder SHALL apply the Purpose_Limit and the shortening rules of criteria 1 to 7 to that single text.

### Requirement 7: Hidden characters are made visible

**User Story:** As an Owner, I want invisible and direction-changing characters made visible, so that a command cannot look harmless while it does something else (Trojan Source).

#### Acceptance Criteria

1. WHEN the input of the Purpose_Builder contains a Hidden_Character, THE Purpose_Builder SHALL replace each Hidden_Character with its Hidden_Character_Escape before the length limit is applied.
2. THE Purpose_Builder SHALL keep removing control characters, as it does today.
3. THE Purpose_Builder SHALL return a Purpose that contains no Hidden_Character.
4. WHEN the Purpose contains a Hidden_Character_Escape, THE Purpose_Inspector SHALL report that hidden characters were found.
5. WHEN the Purpose contains a Hidden_Character itself (from an older or hostile Guard), THE Wallet SHALL render each Hidden_Character as its Hidden_Character_Escape and SHALL report that hidden characters were found.
6. WHEN hidden characters were found, THE Approval_Screen SHALL show "⚠️ Hidden characters were made visible in this command. Only approve if you expected this." directly above the Purpose block in a `role="alert"` region.
7. WHEN the Purpose is both shortened and contains hidden characters, THE Approval_Screen SHALL show both warnings.
8. THE Purpose_Inspector SHALL be a pure function in the Wire_Module, SHALL use no Node.js API, and SHALL be total (it returns a result for any string input and never throws).
9. WHEN the Guard builds the Telegram message, THE Guard SHALL ensure the text sent contains no Hidden_Character.
10. WHEN the Purpose is shortened or contains a Hidden_Character_Escape, THE Approval_Screen SHALL keep the Approve button disabled until the Owner ticks the Acknowledgement_Checkbox, because a start and end view can still hide a dangerous middle and a warning alone does not stop a habitual approve.
11. WHEN the Purpose_Inspector reports the Purpose as shortened or as containing hidden characters, THE Approval_Screen SHALL show the Acknowledgement_Checkbox directly below the warnings and above the Approve and Deny buttons, labelled exactly "I understand part of this command is hidden or changed, and I still want to approve it."
12. WHEN the Purpose_Inspector reports the Purpose as neither shortened nor containing hidden characters, THE Approval_Screen SHALL NOT show the Acknowledgement_Checkbox and SHALL enable Approve without it.
13. WHILE the Acknowledgement_Checkbox is shown and not ticked, THE Approval_Screen SHALL keep the Deny button enabled.
14. WHEN the Approval_Screen shows a different Challenge, THE Approval_Screen SHALL show the Acknowledgement_Checkbox unticked.
15. WHEN the Owner clears the Acknowledgement_Checkbox before pressing Approve, THE Approval_Screen SHALL disable Approve again.
16. THE Wallet SHALL read the checkbox state only to enable the Approve button and SHALL NOT add the state to the Challenge, the signed response or any request to the Relay.

### Requirement 8: Binding fallback prints one ready-to-copy text

**User Story:** As an Owner without a camera, I want the binding command to print one text I can copy, so that I do not have to assemble three values.

#### Acceptance Criteria

1. WHEN the `ttt-agent bind` command shows the "Cannot scan?" fallback, THE Agent_CLI SHALL print the full Bind_Text on a single line that contains no spaces and no line breaks.
2. WHEN the `ttt-agent bind` command shows the fallback, THE Agent_CLI SHALL print the Short_Fingerprint of the Agent DID on its own line with the label "Agent fingerprint:".
3. THE Agent_CLI SHALL build the Bind_Text with `encodeBindPayload` from the Wire_Module, and SHALL use the same value for the QR code and for the fallback.
4. THE Agent_CLI SHALL replace the fallback intro with a message that tells the Owner to copy the one line below and paste it into the Wallet, within the 120 character limit of the Message_Catalog.
5. THE Agent_CLI SHALL stop printing the separate `DID:`, `Relay:` and `Offer:` lines.
6. FOR ALL valid `BindPayload` values, `decodeBindPayload` of the printed Bind_Text SHALL return the same `did`, `relay` and `id` (round-trip property).
7. WHERE the Agent_CLI prints the Short_Fingerprint of the Owner DID, THE Agent_CLI SHALL label that line "Owner fingerprint:", so that the Agent fingerprint and the Owner fingerprint are never confused.

### Requirement 9: Bind a new agent from the Bindings screen

**User Story:** As an Owner, I want a visible button to start a binding, so that I do not have to type a URL.

#### Acceptance Criteria

1. THE Bindings screen SHALL show a button labelled "Bind a new agent" that is always visible, including when the list of bindings is empty.
2. WHEN the Owner presses "Bind a new agent", THE Wallet SHALL navigate to the `bind` route.
3. THE Wallet SHALL keep the `#/bind` route reachable by URL.
4. WHEN the Bindings list is empty, THE Bindings screen SHALL show the empty text together with the "Bind a new agent" button.
5. WHEN the Owner has no Owner key yet, THE Wallet SHALL keep the existing gating that sends the Owner to onboarding before the `bind` route.

### Requirement 10: The scan screen accepts a pasted binding text

**User Story:** As an Owner, I want to paste the binding text anywhere I would paste an offer, so that I reach the binding screen from the Scan screen.

#### Acceptance Criteria

1. WHEN the Owner submits a pasted text that starts with `trickortrust://bind?` and `decodeBindPayload` accepts it, THE Scan screen SHALL store the text for the binding screen and navigate to the `bind` route.
2. WHEN the camera decodes a QR code that starts with `trickortrust://bind?` and `decodeBindPayload` accepts it, THE Scan screen SHALL navigate to the `bind` route with the same behaviour as criterion 1.
3. WHEN the binding screen opens with a stored Bind_Text, THE binding screen SHALL fill the "Agent binding QR text" field and SHALL show the review step with the fingerprint, and the Owner SHALL still press "Bind" to sign.
4. IF a pasted text starts with `trickortrust://bind?` and `decodeBindPayload` rejects it, THEN THE Scan screen SHALL show the existing "This QR code is not valid" message and SHALL NOT navigate.
5. WHEN the Owner submits a pasted text that does not start with `trickortrust://bind?`, THE Scan screen SHALL treat it as a credential offer, as it does today.
6. THE Scan screen SHALL clear the stored Bind_Text after the binding screen reads it, so that a reload does not reuse it.
7. THE Wallet SHALL keep the existing binding checks (valid person credential, own-key refusal, Relay host allow-list, expiry) unchanged.
8. WHEN the binding review step is shown, THE Wallet SHALL show "Agent fingerprint: XXXX-XXXX-XXXX-XXXX", computed with `ownerFingerprint` from the agent DID in the Bind_Text, next to "Owner fingerprint: XXXX-XXXX-XXXX-XXXX", each on its own clearly labelled line.
9. WHEN the binding review step is shown, THE Wallet SHALL show the line "Check that the agent fingerprint matches the one in your terminal.", so that the Owner can detect a swapped Bind_Text that points to an attacker's agent.
10. IF the agent DID in the Bind_Text is not a valid `did:jwk`, THEN THE Wallet SHALL reject the Bind_Text with the existing "This QR code is not valid" message and SHALL NOT show the binding review step.

### Requirement 11: Clear Identity screen

**User Story:** As an Owner, I want to copy my own DID and tell it apart from the Registry's DID, so that I paste the right value into `--owner`.

#### Acceptance Criteria

1. THE Identity screen SHALL label the Owner's DID "Your DID (owner)".
2. THE Identity screen SHALL show a Copy button that copies the full Owner DID to the clipboard.
3. WHEN the copy succeeds, THE Identity screen SHALL show "Copied to the clipboard." in a `role="status"` region.
4. IF the clipboard is not available or the copy fails, THEN THE Identity screen SHALL show the existing "Could not copy" style message that tells the Owner to select the text and copy it by hand.
5. THE Identity screen SHALL show the Short_Fingerprint of the Owner DID with the label "Owner fingerprint".
6. WHEN the Credentials list shows a person credential issued by the configured Registry, THE Credentials list SHALL show "Issued by: Trick or Trust Registry" and SHALL place the issuer DID inside a collapsed "details" disclosure element.
7. WHEN the Credentials list shows a person credential whose issuer is not the configured Registry, THE Credentials list SHALL show "Issued by: Unknown issuer" with the issuer DID inside the "details" disclosure element.

### Requirement 12: Clear Telegram notification

**User Story:** As an Owner, I want the Telegram message to say plainly that my agent waits for me, so that I act in time.

#### Acceptance Criteria

1. WHEN the Guard sends an approval request to Telegram, THE Guard SHALL send the text "🔔 Your agent is waiting for your signature (about 4 min): " followed by the Purpose, a line break and the Approval_Link.
2. THE Guard SHALL send the message as plain text without markup.
3. THE Guard SHALL send a Purpose that contains no control character and no Hidden_Character.
4. WHERE the Purpose is shortened, THE Guard SHALL send the shortened Purpose that the Purpose_Builder produced, with the Shortened_Marker.
5. THE Guard SHALL keep the existing behaviour for a failed notification, which denies the action (fail closed).
6. WHEN the Purpose_Builder returns the text once under Requirement 6 criterion 13, THE Guard SHALL send that text once, so that Telegram shows `echo hola` and not `echo hola: echo hola`.

### Requirement 13: Messages follow the catalog rules

**User Story:** As an Owner, I want short, friendly, consistent texts, so that I read them in one glance.

#### Acceptance Criteria

1. THE Wallet SHALL define every new user-facing string in `apps/wallet/src/ui/messages.ts`, and SHALL NOT inline user-facing strings in the screens.
2. THE Guard SHALL define every new Agent_CLI string in `packages/guard/src/agent-cli/bind-messages.ts`, and SHALL define the Telegram text in one named constant in `packages/guard/src/notifier.ts`.
3. THE Message_Catalog SHALL keep each new Wallet label and text string at or below 20 words and each new Wallet error and explanation at or below 30 words.
4. THE Message_Catalog SHALL keep each new Guard approval and binding message at or below 120 characters, excluding interpolated values.
5. THE Message_Catalog SHALL keep every new string free of the banned words in the existing lists and SHALL use "binding" for the agent step.
6. THE Message_Catalog SHALL use ghosts and pumpkins at most as light decoration and SHALL NOT use demonic or occult imagery.

### Requirement 14: Security properties stay unchanged

**User Story:** As the product owner, I want the UX changes to keep every security check, so that clarity never costs safety.

#### Acceptance Criteria

1. THE Wallet SHALL keep verifying signatures, nonces and expiry with the Seal and SHALL NOT sign a Challenge that is expired, already decided or not registered as pending.
2. THE Wallet SHALL keep sending requests only to hosts on the Allowed hosts list.
3. THE Wallet SHALL keep importing only `@trick-or-trust/guard/wire` from the Guard package, and the Wire_Module SHALL import no Node.js module and no network or UI code.
4. THE Wallet SHALL keep the existing Content Security Policy unchanged.
5. THE Relay SHALL keep its protocol, its status codes and its rate limits unchanged.
6. IF any step of the Approval_Screen cannot complete, THEN THE Wallet SHALL deny or leave the request unapproved and SHALL show an error (fail closed).
7. THE Wallet SHALL render the Purpose as text and SHALL NOT interpret it as HTML.

### Requirement 15: Accessible, mobile-first structure

**User Story:** As an Owner on a phone or using assistive technology, I want screens that work with a small screen and a screen reader, so that I can decide safely.

#### Acceptance Criteria

1. THE Approval_Screen SHALL expose one `h1` heading, and the Approve and Deny buttons SHALL be at least 44 by 44 CSS pixels.
2. THE Approval_Screen SHALL announce the Final_State and each warning through `role="status"` or `role="alert"` regions.
3. THE Approval_Screen SHALL render each warning with its text, so that the meaning does not depend on the emoji or on colour.
4. THE Approval_Screen SHALL use native `details` and `summary` elements for the "details" and "technical details" disclosures, which the keyboard can operate.
5. THE Approval_Screen SHALL leave focus on the Final_State message after the decision, so that a screen reader reads it.
6. THE Approval_Screen SHALL NOT add visual styling beyond the existing theme, except a monospace font and wrapping for the Purpose block.
7. THE Approval_Screen SHALL render the Acknowledgement_Checkbox as a native `input` of type `checkbox` with an associated `label` element that holds the full label text.
8. THE Acknowledgement_Checkbox SHALL be operable with the keyboard (focus with Tab, toggle with Space) and SHALL be at least 44 by 44 CSS pixels including its label.
9. WHILE the Acknowledgement_Checkbox is not ticked, THE Approval_Screen SHALL expose the Approve button as disabled to assistive technology through the native `disabled` attribute.
10. WHEN the Acknowledgement_Checkbox is shown, THE Approval_Screen SHALL expose a programmatic relationship between the Approve button and the checkbox, so that a screen reader can tell the Owner why Approve is disabled.

### Requirement 16: Unit and property tests

**User Story:** As a maintainer, I want tests for every change, so that the flow cannot regress.

#### Acceptance Criteria

1. THE Guard test suite SHALL include unit tests for the Purpose_Builder with a Purpose below, at and above the Purpose_Limit, with an astral character at a cut point, and with an empty target.
2. THE Guard test suite SHALL include fast-check property tests in `*.property.test.ts` files for these properties:
   - FOR ALL inputs, the Purpose has a length of 1 to 256 UTF-16 code units, contains no control character and no Hidden_Character.
   - FOR ALL inputs longer than the Purpose_Limit, the Purpose contains the Shortened_Marker, starts with the start of the cleaned input and ends with the end of the cleaned input.
   - FOR ALL inputs, the Purpose_Inspector reports shortened if and only if the Purpose contains the Shortened_Marker.
   - FOR ALL inputs containing a bidirectional control, zero-width character or other Cf character, the Purpose shows the matching Hidden_Character_Escape and the Purpose_Inspector reports hidden characters.
   - FOR ALL strings, the Purpose_Inspector is total and never throws.
3. THE Guard test suite SHALL include a unit test for the Telegram text that checks the exact prefix, the line break and the Approval_Link, and a property test that the text contains no control or Hidden_Character for any Purpose.
4. THE Guard test suite SHALL include a unit test that the `bind` fallback prints the Bind_Text on one line and the Short_Fingerprint, and a property test that for all valid `BindPayload` values `decodeBindPayload` of the printed text returns the same payload.
5. THE Wallet test suite SHALL include unit tests for the Approval_Screen covering: direct Approve and Deny without an extra click, the single heading, no repeated action text, no "Not stated" row, the "From" fingerprint and the DID in "details", the Deny passkey line, and the shortened and hidden-character warnings.
6. THE Wallet test suite SHALL include unit tests for the Final_State after Approve and after Deny: the countdown stops, Approve and Deny are hidden, only Close remains, and no raw JWS is shown in the Guard flow, while the Manual_Flow keeps it inside "technical details".
7. THE Wallet test suite SHALL include unit tests that a Relay 404 maps to the `not_found` code and its message, and that other non-200 statuses keep the `rejected` message, and a property test that every status other than 200 and 404 never yields the `not_found` message.
8. THE Wallet test suite SHALL include unit tests for the "Bind a new agent" button, the Scan screen accepting a pasted Bind_Text, the Identity Copy button with the fingerprint, and the "Issued by" line with its collapsed DID.
9. THE Wallet test suite SHALL include a property test that every Bind_Text accepted by the Scan screen opens the binding screen with the payload that `decodeBindPayload` returns, and that every rejected text does not navigate.
10. THE Wallet test suite SHALL include a property test that for any Purpose the Approval_Screen shows no Hidden_Character, and shows the shortened warning if and only if the Purpose contains the Shortened_Marker.
11. THE message catalog tests of the Wallet and the Guard SHALL cover every new string against the word, length and banned-word rules.
12. THE existing test suites of the Guard, Wallet and Relay SHALL keep passing, with only the assertions that check the changed texts updated.
13. THE test commands SHALL run with `pnpm --filter <package> test` and `pnpm --filter <package> typecheck`, and no test or script SHALL use `npx`.
14. THE Wallet test suite SHALL include unit tests for the Acknowledgement_Checkbox covering: Approve disabled and the checkbox unticked for a shortened Purpose, Approve disabled for a hidden-character Purpose, Approve enabled after the box is ticked, Approve disabled again after the box is cleared, Deny enabled without the box, no checkbox for a plain Purpose, and the box unticked when the Approval_Screen shows a new Challenge.
15. THE Wallet test suite SHALL include fast-check property tests in `*.property.test.ts` files for these properties:
   - FOR ALL Purposes that the Purpose_Inspector reports as shortened or as containing hidden characters, Approve is disabled until the Acknowledgement_Checkbox is ticked and enabled after it is ticked.
   - FOR ALL Purposes that the Purpose_Inspector reports as neither shortened nor containing hidden characters, the Acknowledgement_Checkbox is not shown and Approve is enabled.
   - FOR ALL sequences of Challenges, the Acknowledgement_Checkbox is unticked whenever a new Challenge is shown.
16. THE Wallet test suite SHALL include an accessibility unit test that the Acknowledgement_Checkbox is a labelled `input` of type `checkbox` that a user can toggle with the keyboard, and that the Approve button exposes the `disabled` state until the box is ticked.
17. THE Guard test suite SHALL include a unit test that a tool name and a target with the same Cleaned_Text give the text once (for example `echo hola`), and a unit test that different texts keep the `X: Y` form.
18. THE Guard test suite SHALL include a fast-check property test in a `*.property.test.ts` file: FOR ALL inputs whose tool name and target have the same Cleaned_Text, the Purpose contains that text once and does not contain the form `X: X`, and the properties of criterion 2 still hold.
19. THE Wallet test suite SHALL keep a unit test that the Approval_Screen collapses a Purpose of the form `X: X` from an older Guard to `X`.
20. THE Wallet test suite SHALL include unit tests that a 404 on the response post shows the `not_found` message and no Retry button, that a network error, a timeout or a 5xx before expiry shows the "not delivered" message and a Retry button, and that the same failures after expiry show the expiry message and no Retry button.
21. THE Wallet test suite SHALL include a property test that for every HTTP status other than 404 and 5xx, and for every Challenge state, a failed post never shows the `not_found` message, and that a 404 on the response post never shows a Retry button.
22. THE Wallet test suite SHALL include unit tests that the binding review shows the "Agent fingerprint:" and "Owner fingerprint:" labels and the line "Check that the agent fingerprint matches the one in your terminal.".
23. THE Wallet test suite SHALL include a fast-check property test in a `*.property.test.ts` file: FOR ALL valid Bind_Text values, the Agent fingerprint shown in the binding review equals `ownerFingerprint` of the agent DID in the Bind_Text.
24. THE Guard test suite SHALL include a unit test that the `bind` command labels its fingerprint line "Agent fingerprint:" and, where it prints the Owner fingerprint, "Owner fingerprint:".

### Requirement 17: Documentation

**User Story:** As a developer trying the project, I want the docs to match the new flow, so that I can follow them without surprises.

#### Acceptance Criteria

1. THE project SHALL update `docs/local-e2e.md` so that step 9 describes the single Bind_Text line, the "Bind a new agent" button and pasting into the Scan screen.
2. THE project SHALL update `docs/local-e2e.md` so that the approval step describes the new Telegram text, the direct Approve and Deny screen, the Deny passkey prompt, the final messages, and the message for an expired or answered link.
3. THE project SHALL update `docs/local-e2e.md` with a short note on the long-command and hidden-character warnings.
4. THE project SHALL update the READMEs of `packages/guard`, `apps/wallet` and `apps/relay` where they describe these flows, and the Relay README SHALL state that the 404 stays identical for every case.
5. THE project SHALL update `docs/kiro-usage.md` with this spec and the use of specs and property-based testing for it, as the workspace rules ask.
6. THE project SHALL update `docs/threat-model.md` with the Trojan Source and hidden-tail risks and their mitigation.
7. THE project SHALL use `pnpm` commands in all documentation and SHALL NOT mention `npx`.
