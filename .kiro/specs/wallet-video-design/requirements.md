# Requirements Document

## Introduction

The Wallet screens that appear in the demo video are restyled to match the static mockups in `docs/design/` (`Approve.html`, `Connect.html`, `EditLimits.html`, `Agents.html`). The mockups are reference HTML with inline CSS and fake sample data. This feature changes looks and wording only. Flows, checks, stores, the Relay, the Guard, Pay and all security behavior stay as they are.

Out of scope: onboarding, Registry pages, the Library page, Settings, Scan, Identity beyond the global look, the payment-settled state, and any change to flows, stores, the Relay, the Guard or Pay.

## Glossary

- **Wallet**: The installable PWA in `apps/wallet` that holds the owner's keys and credentials.
- **Theme**: The global stylesheet `apps/wallet/src/ui/theme.css` and the CSS files it imports.
- **Tab_Bar**: The bottom navigation of the Wallet.
- **Approve_Screen**: The Wallet screen built from `GuardApproval.tsx` and `PaymentSummary.tsx`, where the owner approves or denies a request.
- **Connect_Screen**: The Wallet screen in `Connect.tsx` where the owner connects an agent.
- **Limits_Sheet**: The bottom sheet on the Connect_Screen where the owner edits spending limits (mockup `EditLimits.html`).
- **Agents_Screen**: The Wallet screen in `Agents.tsx` that lists connected agents.
- **Binding**: A signed credential stating that an agent key belongs to the owner. One agent can have several active Bindings.
- **Newest_Binding**: The active Binding of an agent with the latest issue time.
- **Older_Connections**: The active Bindings of an agent other than its Newest_Binding.
- **Revocation_Section**: The part of the Agents_Screen that shows the owner-signed revocation list and its publishing state.
- **Inline_Style**: A `style` attribute on a JSX element or an HTML string, or a `style` prop.
- **CSP**: The production Content Security Policy of the Wallet, which allows only `font-src 'self'` and `style-src 'self'`.
- **Mockup**: One of the four HTML files in `docs/design/`.

## Requirements

### Requirement 1: Global look

**User Story:** As an owner, I want every Wallet screen to share the video's look, so that the Wallet feels like one product.

#### Acceptance Criteria

1. THE Theme SHALL set the page background to `#17141C`, the main text color to `#F4F1F8`, and the muted text color to `#B9B2C4`.
2. THE Theme SHALL style cards with background `#241F2B` and a corner radius of 22px.
3. THE Theme SHALL use accent `#FF9A4D` with button text color `#24140A`, and green `#7DF29B` for positive states.
4. THE Theme SHALL style primary buttons with a height of 54px and a corner radius of 18px.
5. THE Theme SHALL center the Wallet content in a single column with a maximum width of 480px.
6. THE Wallet SHALL serve the fonts Plus Jakarta Sans and JetBrains Mono from the Wallet origin through pinned `@fontsource` packages.
7. THE Wallet SHALL load fonts and styles without any request to a third-party origin.
8. THE Wallet SHALL apply all new styling through CSS classes in CSS files.
9. THE Wallet SHALL contain no new Inline_Style.
10. WHEN a screen outside the restyled scope renders, THE Wallet SHALL render it with the new Theme and with its current content and behavior.

### Requirement 2: Tab bar

**User Story:** As an owner, I want a bottom tab bar with five clear tabs, so that I can reach the main areas with my thumb.

#### Acceptance Criteria

1. THE Tab_Bar SHALL show exactly five tabs in this order: Identity, Scan, Requests, Agents, Settings.
2. THE Tab_Bar SHALL replace the tab labelled Approvals with Requests and the tab labelled Bindings with Agents.
3. WHEN the owner selects a tab, THE Wallet SHALL open the screen that the former tab of the same destination opened.
4. WHILE a tab's screen is open, THE Tab_Bar SHALL mark that tab as current with `aria-current="page"` and the accent color.
5. THE Tab_Bar SHALL stay fixed at the bottom of the viewport.

### Requirement 3: Approve screen look

**User Story:** As an owner, I want the approval request to look like the video's glass sheet, so that I can read what I am approving at a glance.

#### Acceptance Criteria

1. THE Approve_Screen SHALL render as a bottom sheet with a blurred translucent background, a drag handle, and a dimmed backdrop, following `Approve.html`.
2. WHEN the request is a payment, THE Approve_Screen SHALL show the amount in a large accent-colored figure with the asset name, and info cards for the reason, the limits, the store, the network and the pay-to address.
3. WHEN the request is a command approval, THE Approve_Screen SHALL show the command in a monospace card in place of the amount.
4. THE Approve_Screen SHALL show the remaining time, the agent's short fingerprint, an Approve button and a Deny button.
5. WHILE the countdown runs, THE Approve_Screen SHALL keep updating the remaining time as it does today.
6. WHEN the countdown reaches zero, THE Approve_Screen SHALL show the same expired state and text as today.
7. WHEN the request contains hidden characters or a long command, THE Approve_Screen SHALL show the same warning as today and require the same acknowledgement checkbox before Approve is enabled.
8. WHEN the owner selects Deny, THE Approve_Screen SHALL ask for the passkey as today.
9. WHEN the owner selects Approve, THE Approve_Screen SHALL ask for the passkey as today.
10. THE Approve_Screen SHALL show every existing result state with its existing text.
11. THE Approve_Screen SHALL show the same data fields as today, with only layout and styling changed.
12. WHERE the Approve_Screen mockup text is clearer than the current text for the same meaning, THE Approve_Screen SHALL use the mockup text.

### Requirement 4: Connect screen look

**User Story:** As an owner, I want the connect screen to show the agent fingerprint and the spending limits clearly, so that I can check them before I connect.

#### Acceptance Criteria

1. THE Connect_Screen SHALL follow the layout of `Connect.html`: agent fingerprint card, spending limits card with an Edit button, name-sharing switch, and a primary connect button.
2. THE Connect_Screen SHALL keep the same connection logic, checks and texts as today, except where the mockup text is clearer for the same meaning.
3. WHEN the owner selects Edit, THE Connect_Screen SHALL open the Limits_Sheet.
4. THE Limits_Sheet SHALL show fields for the shop, the most per payment and the most per day, and the buttons 7 days, 30 days and 90 days.
5. WHEN the owner selects a duration button, THE Limits_Sheet SHALL mark that button as pressed with `aria-pressed="true"` and the accent color.
6. WHEN the owner saves the Limits_Sheet with valid values, THE Connect_Screen SHALL show the saved values.
7. IF the owner enters a value that the current Connect_Screen rejects, THEN THE Limits_Sheet SHALL reject it with the same message as today.
8. WHEN the owner selects Cancel on the Limits_Sheet, THE Connect_Screen SHALL keep the previous values.
9. IF the Wallet does not already hold an alerts setting for the agent, THEN THE Connect_Screen SHALL omit the line "Alerts on for this agent".
10. THE Connect_Screen SHALL keep amounts as integers in USDC base units internally and show them as decimal test USDC.

### Requirement 5: Agents screen look

**User Story:** As an owner, I want one clear card per agent, so that I can see what each agent may do and take back access.

#### Acceptance Criteria

1. THE Agents_Screen SHALL show one card per agent, following the layout of `Agents.html`.
2. THE Agents_Screen SHALL show on each card the agent's fingerprint, a status pill, the end date of the connection, and the spending limits of the agent's Newest_Binding.
3. WHEN an agent has more than one active Binding, THE Agents_Screen SHALL show only the Newest_Binding in the main card area.
4. WHEN an agent has Older_Connections, THE Agents_Screen SHALL list them under a collapsed section titled "Older connections".
5. THE Agents_Screen SHALL give each Older_Connections entry its own "Take back access" button.
6. WHEN an agent's Bindings are all revoked, THE Agents_Screen SHALL show the card dimmed with the status "access taken back".
7. THE Agents_Screen SHALL rename the button "Revoke" to "Take back access".
8. WHEN the owner selects "Take back access", THE Agents_Screen SHALL run the same revocation flow with the same passkey confirmation as today.
9. THE Agents_Screen SHALL place the Revocation_Section under a collapsed element titled "Technical details".
10. THE Agents_Screen SHALL show the list version and the publishing state outside the collapsed element, as in `Agents.html`.
11. THE Agents_Screen SHALL include a "Connect an agent" button that opens the Connect_Screen.

### Requirement 6: Preservation and verification

**User Story:** As a maintainer, I want the restyle to leave behavior untouched, so that the security guarantees still hold.

#### Acceptance Criteria

1. THE Wallet SHALL keep every existing test passing, except tests that check renamed words or changed layout.
2. WHEN a test checks a renamed word or a changed layout, THE test SHALL be updated only to the new word or layout.
3. THE Wallet SHALL pass the typecheck and build scripts of `apps/wallet`.
4. THE Wallet SHALL leave the stores, the Relay, the Guard and Pay packages unchanged.
5. THE Wallet SHALL pin every new dependency to an exact version published at least 7 days before installation.
6. THE Wallet SHALL contain at most 4 new property-based tests in total.
7. FOR ALL lists of active Bindings of one agent, THE Agents_Screen selection function SHALL choose the Binding with the latest issue time as the Newest_Binding, and every other active Binding SHALL appear in Older_Connections exactly once (invariant property).
8. FOR ALL Wallet source files in the restyled scope, THE Wallet SHALL contain zero new Inline_Style occurrences (property over the source file set).
9. FOR ALL approval requests, THE Approve_Screen SHALL keep Approve disabled until the acknowledgement checkbox is checked whenever the request has a hidden-character or long-command warning (behavior-preservation property).
10. FOR ALL lists of Bindings, THE Agents_Screen selection function SHALL give the same result for any input order (confluence property).
