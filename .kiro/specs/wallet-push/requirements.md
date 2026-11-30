# Requirements Document

## Introduction

Today the Guard tells the Owner about an approval request with a Telegram message. This feature delivers that alert as a Web Push notification on the phone where the Wallet is installed. Telegram stays required in the Guard configuration and becomes the fallback and a history channel.

Findings from reading the code that shape these requirements:

- `publish` in `packages/guard/src/owner-approval.ts` is the single place that sends the approval alert. The Guard hook and the Pay tool both reach it through `askOwner`.
- `ttt-pay connect` already posts two Relay offers and shows one Connect_Payload (`trickortrust://connect?v=1&...`). The payload parser ignores unknown fields, so new optional fields fit version 1.
- The Relay delivers each `/v1/bindings` offer exactly once, so a third offer is needed for the subscription. The Relay does not change.
- The Wallet service worker comes from VitePWA `generateSW` and has no push handler today.
- The Wallet may be unable to subscribe (permission denied, browser without push). Connecting must still work.

The production build rejects localhost hosts, so push is tested on a PC with the Vite dev server and its dev service worker. Unchanged files are checked by the user with `git diff`, not by a test.

Out of scope: making Telegram optional, the installer, a Settings alerts card and visual redesign.

## Glossary

- **Pay_CLI**: The command `ttt-pay` of the package `packages/pay`.
- **Connect_Command**: The Pay_CLI subcommand `ttt-pay connect`.
- **Agent_Store**: The agent key store directory (`TTT_AGENT_STORE`), whose secret files are owner-only.
- **Guard**: The package `packages/guard`, including `publish` in `owner-approval.ts`.
- **Wallet**: The PWA in `apps/wallet`.
- **Connect_Screen**: The Wallet screen that opens from a scanned Connect_Payload.
- **Relay**: The service in `apps/relay`. Each offer delivers its content exactly once.
- **Owner**: The human who approves in the Wallet.
- **Connect_Payload**: The text `trickortrust://connect?v=1&...` shown as a QR code.
- **Push_Offer**: The third Relay offer that carries the encrypted Push_Subscription from the Wallet to the agent.
- **Push_Subscription**: The Web Push subscription JSON of the Wallet on the Owner's phone.
- **VAPID_Keys**: The VAPID key pair of the agent. The private key never leaves the Agent_Store.
- **Push_Secret**: A fresh 32-byte random secret per Connect_Command run, carried in the Connect_Payload only.
- **Alert_Text**: The fixed text "Your agent is waiting for your signature".
- **Approval_Link**: The link to the Wallet approval screen that `buildApprovalLink` builds.
- **Approval_Window**: The seconds between now and the earlier of the challenge expiry and the caller deadline, as computed in `publish`.
- **Wallet_Origin**: The origin the Wallet is served from.
- **Fallback_Notice**: The Telegram line "Wallet alerts stopped. Run ttt-pay connect again to turn them back on."
- **Telegram_Notifier**: The Guard module `notifier.ts` that sends Telegram messages.
- **Decision**: The outcome of an approval request: approved, denied or no answer.
- **Push_Sender**: The production function that sends a Web Push with the `web-push` package.
- **Guard_Hook_Bin**: The Guard hook executable that builds the dependencies for `askOwner`.
- **Pay_Tool**: The MCP server `ttt-pay` in `packages/pay`, which builds the dependencies for `askOwner`.
- **Dev_Server**: The Vite dev server of the Wallet at `http://localhost:5173`.
- **Binding_Post**: The Wallet request in `deliverConnect` (`apps/wallet/src/flows/connect.ts`) that posts the binding to the Relay.
- **Unreachable**: The outcome of a Binding_Post that ends in a network error or a timeout, with no HTTP status.

## Requirements

### Requirement 1: Agent keys for push

**User Story:** As a developer, I want the agent to hold its own push keys, so that only my agent can send alerts to my phone.

#### Acceptance Criteria

1. WHEN the Connect_Command runs and the Agent_Store holds no VAPID_Keys, THE Connect_Command SHALL create the VAPID_Keys and store them in an owner-only file in the Agent_Store.
2. WHEN the Connect_Command runs and the Agent_Store holds VAPID_Keys, THE Connect_Command SHALL reuse them unchanged.
3. WHEN the Connect_Command runs, THE Connect_Command SHALL draw a fresh Push_Secret of 32 random bytes.
4. THE Connect_Command SHALL keep the Push_Secret in memory only.

### Requirement 2: Push offer and QR fields

**User Story:** As a developer, I want the same QR code to carry what the Wallet needs for alerts, so that the Owner scans once.

#### Acceptance Criteria

1. WHEN both existing offers are accepted, THE Connect_Command SHALL post a third Relay offer, the Push_Offer, with its own Pairing_Code drawn from 32 random bytes.
2. THE Connect_Command SHALL add three optional fields to the Connect_Payload: the Push_Offer id, the VAPID public key and the Push_Secret.
3. WHEN a Connect_Payload has none of the three push fields, THE Wallet SHALL parse it as before and connect without alerts.
4. IF the Push_Offer is not accepted, THEN THE Connect_Command SHALL omit the three push fields, continue the connect and print that alerts go to Telegram.
5. FOR ALL valid Connect_Payload values with push fields, parsing then printing then parsing SHALL produce an equivalent value (round-trip property).

### Requirement 3: Turn on alerts in the Wallet

**User Story:** As an Owner, I want to allow alerts with one tap while connecting, so that approval requests reach my phone.

#### Acceptance Criteria

1. WHILE the notification permission is not granted and the Connect_Payload carries push fields, THE Connect_Screen SHALL show a "Turn on alerts" button above the Connect button.
2. WHEN the Owner taps "Turn on alerts", THE Connect_Screen SHALL request the notification permission.
3. WHEN the Owner connects and the permission is granted, THE Wallet SHALL subscribe with the VAPID public key from the Connect_Payload, encrypt the Push_Subscription with AES-GCM using the Push_Secret and post the result to the Push_Offer.
4. IF the permission is not granted or the subscription fails, THEN THE Wallet SHALL post an encrypted "none" to the Push_Offer.
5. IF posting to the Push_Offer fails, THEN THE Wallet SHALL complete the connect.
6. THE Wallet SHALL complete the connect whatever the result of the alert steps.
7. THE Wallet SHALL send the Push_Secret to no network endpoint.

### Requirement 4: Agent receives the subscription

**User Story:** As a developer, I want the agent to store the subscription after the mandate arrives, so that approval alerts can use it.

#### Acceptance Criteria

1. WHEN the mandate is stored, THE Connect_Command SHALL poll the Push_Offer until the same deadline that applies to the mandate.
2. WHEN a Push_Subscription arrives, THE Connect_Command SHALL decrypt it with the Push_Secret and store it in an owner-only file in the Agent_Store.
3. IF the decrypted content is "none", THEN THE Connect_Command SHALL stay connected and print that alerts go to Telegram.
4. IF the Push_Offer times out, fails to decrypt or holds an invalid Push_Subscription, THEN THE Connect_Command SHALL stay connected, keep any earlier stored subscription unchanged and print that alerts go to Telegram.
5. WHEN a new Push_Subscription is stored, THE Connect_Command SHALL replace the earlier one.

### Requirement 5: Sending the approval alert

**User Story:** As an Owner, I want the approval alert on my phone, so that I can sign without opening Telegram.

#### Acceptance Criteria

1. WHEN `publish` runs and a Push_Subscription is stored, THE Guard SHALL send one Web Push with the `web-push` package, with the Alert_Text as visible text, the Approval_Link as data, a TTL equal to the Approval_Window in seconds and urgency high.
2. WHEN the Web Push is accepted, THE Guard SHALL skip the Telegram approval message.
3. IF no Push_Subscription is stored, THEN THE Guard SHALL send the Telegram approval message.
4. IF the push service answers 404 or 410, THEN THE Guard SHALL send the Telegram approval message and the Fallback_Notice once, and delete `push-subscription.json` from the Agent_Store.
5. IF the Web Push fails for any reason other than 404 or 410, or exceeds its timeout, THEN THE Guard SHALL send the Telegram approval message, send no Fallback_Notice and keep the stored Push_Subscription.
6. THE Guard SHALL put the Alert_Text only as fixed text in the push, with no purpose, amount or counterparty.
7. IF the Telegram approval message cannot be sent after a failed Web Push, THEN THE Guard SHALL deny with the same code as today.
8. THE Guard_Hook_Bin SHALL pass the production Push_Sender in the dependencies it builds for `askOwner`.
9. THE Pay_Tool SHALL pass the production Push_Sender in the dependencies it builds for `askOwner`.
10. WHEN a later approval runs after the Push_Subscription was deleted, THE Guard SHALL send the Telegram approval message only, with no Fallback_Notice.

### Requirement 6: Decision history in Telegram

**User Story:** As an Owner, I want a short Telegram line after each decision, so that I keep a history.

#### Acceptance Criteria

1. WHEN a Decision is reached, THE Telegram_Notifier SHALL send one short line with the outcome and the purpose.
2. IF sending the history line fails, THEN THE Guard SHALL keep the Decision unchanged.
3. THE Guard SHALL wait for the history line before it returns, so no request is in flight when the hook process exits, and the history line delays the result by at most 3 s.

### Requirement 7: Wallet service worker

**User Story:** As an Owner, I want a tap on the alert to open the approval, so that I sign in one step.

#### Acceptance Criteria

1. THE Wallet SHALL include a small static push script in the service worker through workbox `importScripts`.
2. WHEN a push event arrives, THE service worker SHALL show a notification with the Alert_Text.
3. WHEN the Owner taps the notification, THE service worker SHALL open or focus the URL from the push data.
4. IF the URL from the push data is not on the Wallet_Origin or is not a valid URL, THEN THE service worker SHALL ignore the URL and open the Wallet root.
5. THE service worker SHALL show only the Alert_Text and never text taken from the push data.
6. THE Wallet SHALL enable the `vite-plugin-pwa` 2.0.0 dev service worker through `devOptions`, so that the push script also runs on the Dev_Server.
7. WHILE the Wallet is served by the Dev_Server, THE Wallet SHALL register the service worker, subscribe to push and show the alert notification, so that push can be tested on a PC.

### Requirement 8: Privacy

**User Story:** As an Owner, I want push secrets kept private, so that nobody else can alert or track my phone.

#### Acceptance Criteria

1. THE Pay_CLI, THE Guard and THE Wallet SHALL write no Push_Subscription, VAPID private key or Push_Secret to any terminal output, log or error message.
2. THE Agent_Store SHALL hold the VAPID private key and the Push_Subscription only in owner-only files.

### Requirement 9: Compatibility

**User Story:** As a maintainer, I want existing flows untouched, so that nothing regresses.

#### Acceptance Criteria

1. THE feature SHALL leave unchanged `bind.ts`, `mandate-receive.ts`, `mandate-offer.ts`, `bind-agent.ts`, the old payload modules, `apps/relay` and the validation in `guard-config.ts`.
2. THE feature SHALL keep the existing tests of all packages and apps passing.
3. THE Guard SHALL keep Telegram bot token and chat id required in its configuration.

### Requirement 10: Binding post keeps the binding when unreachable

**User Story:** As an Owner, I want my stored binding kept when the Relay might have accepted it, so that a network glitch does not lose a binding the agent may already have received.

#### Acceptance Criteria

1. IF the Binding_Post is Unreachable, THEN THE Wallet SHALL keep the stored binding.
2. IF the Binding_Post ends with an HTTP status other than 202, THEN THE Wallet SHALL delete the stored binding.
3. WHEN the Binding_Post ends with status 202, THE Wallet SHALL keep the stored binding.
4. THE Wallet SHALL update the existing tests of `deliverConnect` to match criteria 1 to 3.
