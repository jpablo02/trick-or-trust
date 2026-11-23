# Design Document: wallet-approval-flow-ux

## Overview

This feature makes the Guard approval flow, the binding flow and the Identity screen clear and safe for a real Owner. It changes what the Owner sees and reads. It does not change the security model: signatures, nonces, expiry, the host allow-list, the Content Security Policy, the Relay protocol and the Challenge shape (`nonce`, `audience`, `purpose`, `expiresAt`) stay as they are, and every failure stays fail closed.

The work falls in three packages and one rule:

- **`packages/guard`**: a new `buildPurpose` that shows the start and the end of a long command, makes hidden characters visible and removes the `X: X` repetition. A clearer Telegram text. A one-line binding fallback in `ttt-agent bind`.
- **`packages/guard/src/wire`** (browser-safe): a new pure Purpose_Inspector module that the Guard and the Wallet both use, so both sides agree on what "shortened" and "hidden characters" mean.
- **`apps/wallet`**: a dedicated Approval_Screen with direct Approve and Deny, an Acknowledgement_Checkbox for shortened or altered commands, a clear Final_State, a `not_found` Relay error, a "Bind a new agent" button, a Scan screen that accepts the binding text, and a clearer Identity and Credentials screen.
- **`apps/relay`** is not changed. The same 404 for every unknown, expired or answered id is a regression check only.

The key design choice: the Purpose is still one signed string. The Guard puts the "this was shortened" and "this was changed" signals inside that string (the marker ` … ` and the `<U+XXXX>` escapes). The Wallet recognises the signals with the shared inspector and gates Approve on them. No new field is added to anything that is signed or sent.

### Research summary

- **Trojan Source (CVE-2021-42574).** Bidirectional controls (U+202A to U+202E, U+2066 to U+2069) and zero-width characters change how code or a command displays without changing what it does. Unicode general category `Cf` (format) covers all of them, and also the byte order mark U+FEFF and the tag characters U+E0001 to U+E007F. A regular expression `\p{Cf}` with the `u` flag finds them in Node.js 22 and in current browsers. Source: [Trojan Source paper](https://trojansource.codes/) (content rephrased for compliance with licensing restrictions).
- **Why a head-and-tail view is not enough.** A reader sees the first and last lines of a long command and misses a dangerous middle. A warning alone does not stop a habitual approval, so Requirement 7.10 adds a deliberate tick before Approve.
- **Code point boundaries.** `for...of` on a string iterates code points, so an astral character is never split. A lone surrogate in the input is its own element. The design cuts on those elements.
- **JavaScript `trim()`** removes U+FEFF as white space. Hidden characters must therefore be replaced by their escape before the trim, or a leading BOM would vanish silently.
- **Telegram.** `sendMessage` text without `parse_mode` is plain text, up to 4096 characters. A Purpose is at most 256 UTF-16 units, so no second cut is needed.

## Architecture

```mermaid
flowchart LR
  subgraph Guard["packages/guard"]
    BP["core/purpose.ts<br/>buildPurpose"]
    NT["notifier.ts<br/>buildApprovalText"]
    CLI["agent-cli/bind.ts<br/>runBind"]
  end
  subgraph Wire["guard/wire (browser-safe, pure)"]
    PI["purpose-inspect.ts<br/>inspectPurpose, escapeHidden,<br/>displayPurpose, SHORTENED_MARKER"]
    BPY["bind-payload.ts<br/>encode, decode, prefix"]
  end
  subgraph Wallet["apps/wallet"]
    APR["Approve.tsx<br/>(route #/approve)"]
    GA["GuardApproval.tsx<br/>(new screen body)"]
    GATE["approval-gate.ts<br/>(pure)"]
    RLY["flows/relay.ts<br/>not_found"]
    SCAN["Scan.tsx + scan-input.ts"]
    BND["Bind.tsx + pending-bind.ts"]
    AGT["Agents.tsx<br/>Bind a new agent"]
    ID["Identity.tsx / Credentials.tsx"]
  end
  Relay[("apps/relay<br/>unchanged")]
  TG[("Telegram")]

  BP --> PI
  NT --> PI
  BP -->|"purpose in Challenge"| Relay
  NT -->|"text + link"| TG
  CLI --> BPY
  APR --> GA --> PI
  GA --> GATE
  GA --> RLY --> Relay
  SCAN --> BPY
  SCAN --> BND
  AGT --> BND
```

Dependency rules that stay true:

- The Wallet imports only `@trick-or-trust/guard/wire`. Every new shared function (inspector, bind prefix) goes in that module.
- The Wire_Module imports no Node.js module and no network or UI code. The existing `wire/architecture.test.ts` keeps checking it.
- `core/purpose.ts` may import from `../wire/index.js` (Guard internal import of the Guard's own browser-safe module).
- `packages/seal` is untouched.

### Approval screen flow

```mermaid
stateDiagram-v2
  [*] --> Loading
  Loading --> Error: fetch failed or receiveChallenge rejected
  Loading --> NotFound: Relay 404
  Loading --> Expired: now >= expiresAt
  Loading --> Ready: fetched and registered as pending
  Ready --> Approving: Approve
  Ready --> Denying: Deny
  Ready --> Expired: clock reaches expiresAt
  Approving --> Ready: unlock denied or signing failed (error shown)
  Approving --> Delivering: signed and recorded
  Denying --> Delivering: decline signed
  Denying --> DeclinedLocal: passkey failed or cancelled
  Delivering --> Final: Relay 202
  Delivering --> DeliveryFailed: network error, timeout or 5xx
  Delivering --> NotFoundFinal: Relay 404
  Delivering --> NotDelivered: other non-2xx status
  DeliveryFailed --> Delivering: Retry (same signed response), only before expiresAt
  DeliveryFailed --> Expired: clock reaches expiresAt
  NotFoundFinal --> [*]: Close (no Retry)
  NotDelivered --> [*]: Close (no Retry)
  Final --> [*]: Close
  DeclinedLocal --> [*]: Close
  Expired --> [*]: Close
```

`Ready` shows the countdown. Every state after `Ready` has no countdown and no Approve or Deny. Only `DeliveryFailed` (network error, timeout or HTTP 5xx, before expiry) offers Retry. A 404 on the post ends in `NotFoundFinal` with the `not_found` message, and any other non-2xx status ends in `NotDelivered` with the "not delivered" message. Neither offers Retry (Requirements 4.6, 4.7, 4.11, 4.12).

### Design decisions

1. **Cut on atoms, not on string indexes.** `buildPurpose` first turns the text into an array of atoms: one code point each, except that a hidden character becomes one atom holding its whole escape (`<U+202E>`). Head and tail are whole atoms. This one rule gives Requirement 6.4 (no lone surrogate at a cut) and also guarantees that no cut splits an escape, so a hidden character at the edge is never shown as a confusing `<U+20`.
2. **Tail 96, head the rest.** Total budget 256, the marker takes 3, so head plus tail is at most 253. The tail target is 96 units (Requirement 6.3 asks for at least 64). An atom is at most 10 units, so the tail is always at least 86 units. The head takes the remaining budget (at least 147 units, usually 157).
3. **Order on the screen: warnings, Purpose, checkbox, buttons.** Requirement 6.9 puts the warning directly above the Purpose block. Requirement 7.11 puts the checkbox below the warnings and above the buttons. Reading both together gives this order, so the Owner reads the command before ticking. This ordering is approved (Resolved decision 1).
4. **`X: X` collapse happens twice, by design.** The Guard builds the single text (Requirements 6.13, 12.6). The Wallet also collapses `X: X` for Challenges from an older Guard (Requirement 1.5).
5. **The Approval_Screen does not use the incoming-challenge inbox.** The Challenges screen keeps its inbox for manual flows. `Approve.tsx` fetches, registers and renders the decision itself. Close still calls `removeIncomingChallenge` so Requirement 4.5 holds if the same nonce was queued another way.
6. **No Cancel button during signing.** The existing `useFlow.cancel` frees the button while the unlock and signing continue in the background. On a screen whose job is to prevent a wrong approval, that split is risky. The passkey prompt has its own timeout in the gate.
7. **False warnings are accepted.** If a real command contains the literal text ` … ` or `<U+202E>`, the Wallet shows the warning and asks for the tick. The worst outcome of a false positive is one extra click. A false negative is the dangerous case.
8. **Shared messages for Relay failures.** `relayFailureMessage` and the Challenge error mapping move into `ui/challenge-errors.ts` so `Challenges.tsx` and the new screen share one mapping. The behaviour of Challenges does not change, except that a `not_found` post failure now shows the new message (Requirement 5.6).

## Components and Interfaces

### Guard: wire module `purpose-inspect.ts` (new, pure, browser-safe)

```ts
/** The separator the Purpose_Builder puts between the start and the end of a shortened Purpose. */
export const SHORTENED_MARKER = ' … ';

export interface PurposeInspection {
  /** True when the Purpose contains SHORTENED_MARKER. */
  readonly shortened: boolean;
  /** True when the Purpose has a Hidden_Character or a Hidden_Character_Escape. */
  readonly hiddenFound: boolean;
}

export function isControlCodePoint(ch: string): boolean;   // C0, C1, DEL, U+2028, U+2029
export function isHiddenCodePoint(ch: string): boolean;    // /^\p{Cf}$/u
export function hiddenEscape(ch: string): string;          // "<U+202E>", upper case, at least 4 digits
export function escapeHidden(text: string): string;        // every Cf code point -> its escape
export function stripControls(text: string): string;
export function collapseRepeatedPurpose(purpose: string): string; // "X: X" -> "X"
export function displayPurpose(purpose: string): string;   // collapse, then escape
export function inspectPurpose(purpose: string): PurposeInspection; // total, never throws
```

Rules:

- `inspectPurpose` looks at the raw Purpose. `shortened = purpose.includes(SHORTENED_MARKER)`. `hiddenFound = /\p{Cf}|<U\+[0-9A-F]{4,6}>/u.test(purpose)`.
- `collapseRepeatedPurpose` splits at the first `': '`. If the text before equals the text after (and the text before is not empty), it returns the text before. Otherwise it returns the input.
- `displayPurpose = escapeHidden(collapseRepeatedPurpose(p))`. The Wallet renders only this value, as a React text child, so it is never parsed as HTML (Requirement 14.7).
- All functions use only string methods and regular expressions. They never throw, including for lone surrogates.
- `wire/index.ts` re-exports them. `bind-payload.ts` also exports `BIND_PAYLOAD_PREFIX = 'trickortrust://bind?'` (today a private constant).

### Guard: `core/purpose.ts` (changed)

```ts
export const PURPOSE_MAX_LENGTH = 256;
const TAIL_TARGET = 96;

/** Cleaned text as atoms: one code point each, one whole escape per hidden character. */
export function cleanAtoms(input: string): string[];

export function buildPurpose(toolName: string, target: string): string;
```

Algorithm:

1. `cleanAtoms(input)`: for each code point of `input`: skip it if it is a control character; replace it by one atom `hiddenEscape(cp)` if it is a Cf character; otherwise keep it. Then trim leading and trailing atoms that are white space. (Escape is applied before the trim, so a BOM is not trimmed away.)
2. `tool = cleanAtoms(toolName)`, or the atoms of `'unknown tool'` when empty. `detail = cleanAtoms(target)`.
3. Text atoms: `detail` empty or `detail.join('') === tool.join('')` gives `tool`. Otherwise `tool + [':', ' '] + detail`.
4. If the total length is at most 256, return the joined text.
5. Otherwise shorten. Take atoms from the end while the tail stays at most 96 units. Take atoms from the start while the head stays at most `256 - 3 - tailLength`. Return `head + SHORTENED_MARKER + tail`.

Because the dedupe compares cleaned text, `echo hola` / `echo\u0000 hola` also gives `echo hola`. A tool name of 256 units or more with a distinct, non-empty target goes through the same path, so the Owner sees the end of the target (approved, Resolved decision 2).

`guard.ts` keeps its order: `redact(buildPurpose(...), secrets)`. Redaction only deletes text, so the length limit and the marker survive.

### Guard: `notifier.ts` (changed)

```ts
export const APPROVAL_NOTICE_PREFIX =
  '🔔 Your agent is waiting for your signature (about 4 min): ';

export function buildApprovalText(purpose: string, approvalLink: string): string;
// `${APPROVAL_NOTICE_PREFIX}${escapeHidden(stripControls(purpose))}\n${approvalLink}`
```

The old 256-unit cut with a bare `…` is removed. A Purpose from `buildPurpose` has no control or Cf character, so the sanitising is a no-op for it and the text arrives verbatim (Requirement 6.11). The sanitising is a second line of defence for any other caller. `sendApproval` is unchanged and sends no `parse_mode`.

### Guard: `agent-cli/bind.ts` and `bind-messages.ts` (changed)

- Compute `const bindText = encodeBindPayload({ did, relay, id })` once. Use it for `QRCode.toString` and for the fallback line (Requirement 8.3).
- Compute `const agentFp = await ownerFingerprint(agentDid)` right after the identity is read, before the offer is posted. If it fails, return `keyUnreadable`. No offer is left behind.
- Output: `scanIntro`, QR, `scanFallback`, `bindText` on one line, `agentFingerprint(agentFp)` on its own line, `waiting`. The `DID:`, `Relay:` and `Offer:` lines are removed.
- Labels (Requirements 8.2, 8.7, 16.24): the new line is `Agent fingerprint: XXXX-XXXX-XXXX-XXXX`. The existing `ownerFingerprint` message already prints `Owner fingerprint: …` when the Owner binding arrives, and it keeps that exact label. The `pinnedFingerprint` and `receivedFingerprint` lines keep their "Pinned Owner" and "Received Owner" labels. No line in the CLI uses a bare "Fingerprint:", so the two are never confused.
- New messages (each at most 120 characters):
  - `scanFallback: 'Cannot scan? Copy the one line below and paste it into the Wallet.'`
  - `agentFingerprint: (fp) => \`Agent fingerprint: ${fp}\``

### Wallet: `flows/relay.ts` (changed)

```ts
export type RelayErrorCode =
  'host_not_allowed' | 'unreachable' | 'rejected' | 'malformed' | 'not_found' | 'server_error';

/** Retry is offered only for a transient failure, and only before the Challenge expires. */
export function isRetryable(code: RelayErrorCode): boolean; // 'unreachable' | 'server_error'
```

- `fetchRelayChallenge`: status 404 gives `not_found`. Any other status except 200 gives `rejected` (Requirement 5.3). `server_error` is not used on fetch.
- `postRelayResponse`: status 202 is success. 404 gives `not_found`. A 5xx status gives `server_error`. A network error or timeout gives `unreachable`. Any other status gives `rejected`.
- `isRetryable` is true for `unreachable` and `server_error` only. `not_found` and `rejected` are never retryable.
- No response body is read for the error path, so the code cannot reveal whether the id was unknown, expired or answered.

### Wallet: `ui/challenge-errors.ts` (new, moved code)

`challengeErrorMessage(e)`, `unlockMessage(reason)` and `relayFailureMessage(code | 'expired')` move out of `Challenges.tsx` with the same text. `relayFailureMessage` gets two new cases: `not_found` returns `guardUi.notFound`, and `server_error` returns the existing `guardUi.approvalNotDelivered`. `Approve.tsx`'s `relayFetchMessage` adds the same case.

### Wallet: `ui/approval-gate.ts` (new, pure)

```ts
export interface GateInput {
  readonly inspection: PurposeInspection;
  readonly acknowledged: boolean;   // the checkbox, read only here
  readonly audienceKnown: boolean;  // audience is a valid did:jwk and its fingerprint is ready
  readonly expired: boolean;
  readonly decided: boolean;
  readonly busy: boolean;           // a sign or deny flow is running
}

export const needsAcknowledgement = (i: PurposeInspection): boolean => i.shortened || i.hiddenFound;

export function canApprove(g: GateInput): boolean {
  return g.audienceKnown && !g.expired && !g.decided && !g.busy &&
    (!needsAcknowledgement(g.inspection) || g.acknowledged);
}

export function canDeny(g: Pick<GateInput, 'expired' | 'decided' | 'busy'>): boolean {
  return !g.expired && !g.decided && !g.busy;
}

export type DeliveryView =
  | { kind: 'not_found' }       // message guardUi.notFound, no Retry
  | { kind: 'expired' }         // message guardUi.expired, no Retry
  | { kind: 'retryable' }       // message "not delivered" or "unreachable", Retry shown
  | { kind: 'not_delivered' };  // message "not delivered", no Retry

/** Decides what the screen shows after a failed post. Pure and total. */
export function deliveryView(code: RelayErrorCode, now: number, expiresAt: number): DeliveryView {
  if (code === 'not_found') return { kind: 'not_found' };
  if (isRetryable(code)) return now >= expiresAt ? { kind: 'expired' } : { kind: 'retryable' };
  return { kind: 'not_delivered' };
}
```

`not_found` wins over expiry, so a 404 always shows the `not_found` message. A retryable failure after expiry shows the expiry message. Retry is shown only for `retryable`.

The checkbox state never leaves this function: it is not passed to `approveChallenge`, not put in the Challenge and not sent to the Relay (Requirement 7.16).

### Wallet: `ui/screens/GuardApproval.tsx` (new) and `Approve.tsx` (changed)

`Approve.tsx` keeps its three branches: valid link, `bad_relay` (no request, `guardUi.host_not_allowed`), and no link (renders `Challenges`). For a valid link it fetches, then:

1. Map a fetch error with `relayFetchMessage` (`not_found` gives `guardUi.notFound` in a `role="alert"`).
2. If `now >= expiresAt`, show `guardUi.expired` and no buttons.
3. Call `receiveChallenge(challenge, services)`. On error, show `challengeErrorMessage` and no Approve. On `expired`, show `guardUi.expired`.
4. Render `<GuardApproval key={challenge.nonce} … />`. The `key` gives a fresh, unticked checkbox for each Challenge (Requirement 7.14).

`GuardApproval` props: `challenge: PendingChallenge`, `relay: { origin: string; id: string }`. It reads `useApp().services`. Layout, top to bottom:

| Element | Detail |
|---|---|
| `ScreenFrame` with `title = guardApproval.heading` | The only `h1` ("Your agent wants to run:"). No `h2`. |
| From row | "From: Your agent (XXXX-XXXX-XXXX-XXXX)" from `ownerFingerprint(audience)`. Invalid audience: "Your agent (unknown fingerprint)". |
| `<details>` (closed) | Summary "Details"; holds the full audience DID in a `<code>`. |
| Time left | `secondsLeft(expiresAt, now)` seconds. Ticks every `TICK_MS` (250 ms) until the Final_State. |
| Warnings | `role="alert"` paragraphs: long-command warning if `shortened`, hidden-characters warning if `hiddenFound`. Both when both apply. |
| Purpose block | `<pre data-testid="approve-purpose">` with `displayPurpose(purpose)` as its text. Inline style: monospace family, `white-space: pre-wrap`, `overflow-wrap: anywhere`. |
| Acknowledgement_Checkbox | Only when `needsAcknowledgement`. `<label><input type="checkbox"/> {ackLabel}</label>`, label as a flex row with `min-height: 44px`. A hint paragraph `id="approve-ack-hint"` says to tick the box to enable Approve. |
| Buttons | Approve (`aria-describedby="approve-ack-hint"` when the checkbox is shown, native `disabled` from `canApprove`) and Deny (`aria-describedby` the passkey line). Approve is not rendered when the audience is unknown. |
| Deny line | `<p id="deny-passkey-line">` with "Confirm with your passkey so nobody else can say no for you." next to Deny. |
| Final message | A `div role="status" tabIndex={-1}` that receives focus when the Final_State appears (Requirement 15.5). |

Interaction details:

- Approve runs `approveChallenge`. Deny runs `denyChallenge`. Both go through `useFlow`, which gives busy state and disables both buttons while one runs. A `useRef` guard stops a double click from starting two flows (Requirement 3.4 at the UI layer; the store enforces it at the data layer).
- On approve success, the signed response is kept in a ref and `deliver()` posts it with `postRelayResponse`. State becomes `Delivering` and shows `guardApproval.sending` (Requirement 4.8). On `202`, the Final_State shows `approvedFinal`.
- On Deny, `denyChallenge` records the denial first. If it returns a `decline`, deliver it and, on `202`, show `declinedFinal`. If it returns no `decline` (passkey failed or cancelled, or the Challenge expired), show `declinedNotTold` and Close only.
- `recorded: 'failed'` shows `errors.challenge.failed` and keeps `Ready`. `recorded: 'not_pending'` shows `errors.challenge.reused`.
- Delivery failure: `deliveryView(code, now, expiresAt)` decides the output, in a `role="alert"`. `retryable` (network error, timeout or 5xx before expiry) shows `relayFailureMessage(code)` and a Retry button that calls `deliver()` again with the same ref (no new signing). `expired` shows `guardUi.expired` and no Retry (Requirement 4.7). `not_found` (404) shows `guardUi.notFound` and no Retry (4.11). `not_delivered` (any other non-2xx status) shows `guardUi.approvalNotDelivered` and no Retry (4.12). In the three no-Retry cases Close is the only button.
- Close calls `removeIncomingChallenge(nonce)` and sets the hash to `#/identity`.
- The response JWS is never rendered in this screen (Requirements 4.9, 16.6).

`Challenges.tsx` (manual flow) changes only in two places: it imports the shared messages from `challenge-errors.ts`, and it wraps the response code block in `<details><summary>Technical details</summary>…</details>` (Requirement 4.10).

### Wallet: binding and identity screens

- **`Agents.tsx`**: a `ProgressButton` labelled `labels.bindNewAgent` ("Bind a new agent") below the title, rendered for every `loaded.state`. `onClick` sets `window.location.hash = routeHash('bind')`. The empty text stays. The Shell already routes to onboarding when there is no Owner key (Requirement 9.5).
- **`ui/scan-input.ts`** (new, pure):
  ```ts
  export type ScanKind =
    | { kind: 'bind'; text: string }
    | { kind: 'bind_invalid' }
    | { kind: 'offer' };
  export function classifyScanned(raw: string): ScanKind;
  ```
  It trims, and if the text starts with `BIND_PAYLOAD_PREFIX` it returns `bind` when `decodeBindPayload` accepts it, or `bind_invalid` otherwise. Any other text returns `offer`.
- **`Scan.tsx`**: `openOffer` becomes `openScanned`. `bind` calls `setPendingBind(text)` and navigates to `bind`. `bind_invalid` shows `guardUi.qrNotValid` and does not navigate. `offer` keeps the old path. The camera loop and the paste form both call `openScanned`. The paste help text mentions the binding text.
- **`ui/pending-bind.ts`** (new, same shape as `pending-offer.ts`): `setPendingBind`, `peekPendingBind`, `clearPendingBind`.
- **`Bind.tsx`**: a lazy `useState(() => peekPendingBind())` reads the stored text without consuming it, so React StrictMode's double initializer is harmless. A mount effect fills the field and runs `check(initial)`, then calls `clearPendingBind()` (Requirement 10.6). The Owner still presses "Bind" to sign (Requirement 10.3). The binding checks are unchanged.
- **Review step with both fingerprints.** `check` already computes the Owner fingerprint. It now also computes `agentFp = await ownerFingerprint(offer.agentDid)`, where `agentDid` is the `did` from the decoded Bind_Text. `Review` gains `agentFingerprint: string`. The review shows two labelled lines, "Agent fingerprint: XXXX-XXXX-XXXX-XXXX" (`data-testid="bind-agent-fingerprint"`) and "Owner fingerprint: XXXX-XXXX-XXXX-XXXX" (the existing `bind-fingerprint` line, relabelled), then the line "Check that the agent fingerprint matches the one in your terminal." (Requirements 10.8, 10.9).
- **Invalid agent DID.** If `ownerFingerprint(agentDid)` fails (the DID is not a valid `did:jwk`), `check` sets `guardUi.qrNotValid`, does not set the review and shows no Bind button (Requirement 10.10). This is the same fail-closed path as the existing Owner fingerprint failure.
- The fingerprint is a pure function of the DID in the Bind_Text. It never comes from the Relay or from stored state, so a swapped Bind_Text shows the attacker's fingerprint and the Owner can spot the mismatch against the terminal.
- **`Identity.tsx`**: label `text.identity.didLabel = 'Your DID (owner)'`, a Copy button (`navigator.clipboard.writeText(did)`) with a `role="status"` success text or a `role="alert"` failure text, and an "Owner fingerprint" row from `ownerFingerprint(did)` (shown only when the call succeeds).
- **`Credentials.tsx`**: replaces the issuer row with `issuerLabel(p.issuer, config)` and a closed `<details>` that holds the issuer DID. `issuerLabel` is a pure function: it returns `issuedBy.registry` when `config.ok` and `issuer === config.value.registryDid`, otherwise `issuedBy.unknown`. `StoredPerson.issuer` holds `claims.iss`, which issuance already verifies against `registryDid`.

### New messages (all in `apps/wallet/src/ui/messages.ts`, plus the Guard files)

| Key | Text |
|---|---|
| `guardApproval.heading` | Your agent wants to run: |
| `guardApproval.from` / `yourAgent` / `unknownFingerprint` | From / Your agent / unknown fingerprint |
| `guardApproval.details` / `technicalDetails` | Details / Technical details |
| `guardApproval.denyPasskeyLine` | Confirm with your passkey so nobody else can say no for you. |
| `guardApproval.warnLong` | ⚠️ Long command: part of it is hidden. Only approve if you expected this. |
| `guardApproval.warnHidden` | ⚠️ Hidden characters were made visible in this command. Only approve if you expected this. |
| `guardApproval.ackLabel` | I understand part of this command is hidden or changed, and I still want to approve it. |
| `guardApproval.ackHint` | Tick the box above to enable Approve. |
| `guardApproval.sending` | Sending your answer... |
| `guardApproval.approvedFinal` | ✅ Approved. Your agent can go on. |
| `guardApproval.declinedFinal` | 🚫 Declined. Your agent was told not to retry. |
| `guardApproval.declinedNotTold` | Declined on this device, but your agent was not told. It may keep waiting. |
| `guardUi.notFound` | ⏰ This request expired or was already answered. If it was you, ask your agent to try again. |
| `bindScreen.agentFingerprint` | Agent fingerprint |
| `bindScreen.fingerprint` (kept) | Owner fingerprint |
| `bindScreen.checkAgentFingerprint` | Check that the agent fingerprint matches the one in your terminal. |
| `labels.bindNewAgent` | Bind a new agent |
| `labels.copy` | Copy |
| `text.identity.didLabel` (changed) | Your DID (owner) |
| `text.identity.fingerprintLabel` | Owner fingerprint |
| `text.identity.copied` / `errors.identity.copyFailed` | Copied to the clipboard. / Could not copy. Select the DID and copy it by hand. |
| `text.credentials.issuedByRegistry` / `issuedByUnknown` | Issued by: Trick or Trust Registry / Issued by: Unknown issuer |
| `text.scan.pasteHelp` (changed) | Paste the offer link or the agent binding text. |

All are at most 20 words (labels and text), and every `guardApproval` and `guardUi` string is at most 120 characters. The catalog tests (`apps/wallet/src/ui/messages.test.ts`, `packages/guard/src/messages.catalog.test.ts`) must include the new groups.

## Data Models

```ts
// Wire module
interface PurposeInspection { shortened: boolean; hiddenFound: boolean }

// Wallet: Approval screen state (component state, nothing persisted)
type ApprovalView =
  | { state: 'loading' }
  | { state: 'error'; message: string }           // fetch, receive or host errors
  | { state: 'expired' }
  | { state: 'ready'; challenge: PendingChallenge };

type Decision = undefined | 'approved' | 'denied';
type Delivery =
  | 'idle' | 'sending' | 'delivered' | 'not_told'
  | 'failed_retryable'   // network error, timeout or 5xx: Retry before expiry
  | 'failed_not_found'   // 404: no Retry
  | 'failed_other';      // other non-2xx: no Retry

// Wallet: binding review (component state)
interface Review { offer: BindOffer; fingerprint: string /* Owner */; agentFingerprint: string }
// Final_State  <=>  decision !== undefined && (delivery === 'delivered' || delivery === 'not_told')

// Wallet: handoff of the pasted or scanned binding text (module variable, like pending-offer)
let pendingBind: string | undefined;

// Relay transport
type RelayErrorCode =
  'host_not_allowed' | 'unreachable' | 'rejected' | 'malformed' | 'not_found' | 'server_error';
```

Unchanged and not touched: `Challenge`, `ChallengeResponse`, `BindPayload`, `ChallengeRecord`, `StoredPerson`, every Relay body and status.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Reflection on the prework: the per-criterion properties for Requirements 6.2 to 6.7 are one shape property (Property 3). Requirements 7.2 and 7.3 merge into Property 1. Requirements 7.10, 7.11, 7.13, 7.15 and 15.9 merge into Property 12. Requirements 7.9 and 12.3 merge with 6.11 and 12.4 into Property 8. Requirements 5.1, 5.3 and 5.6 merge into Property 11. Requirements 10.1, 10.4 and 10.5 merge into Property 10. The remaining criteria are examples, edge cases or smoke checks (see the Testing Strategy).

### Property 1: Purpose is well formed

*For any* tool name string and any target string, `buildPurpose` returns a string of 1 to 256 UTF-16 code units that contains no control character and no Hidden_Character.

**Validates: Requirements 6.2, 7.1, 7.2, 7.3**

### Property 2: A short purpose is returned complete

*For any* tool name and target whose combined cleaned text (after dedupe) has at most 256 UTF-16 units, `buildPurpose` returns exactly that cleaned text, and contains the Shortened_Marker only if the cleaned text itself contains it.

**Validates: Requirements 6.1, 6.10**

### Property 3: A long purpose shows its start and its end

*For any* tool name and target whose combined cleaned text is longer than 256 units, `buildPurpose` returns `head + SHORTENED_MARKER + tail` where the total length is at most 256, `head` is a prefix of the cleaned text made of whole atoms, `tail` is a suffix of the cleaned text made of whole atoms of at least 64 units, there is no lone surrogate at either cut, no escape is split by a cut, and the result does not end with a bare `…`. This holds when the tool name alone is 256 units or longer.

**Validates: Requirements 6.2, 6.3, 6.4, 6.5, 6.6, 6.7**

### Property 4: A hidden character is never silent

*For any* input that contains a Cf character, the result has no raw Cf character. When the result is not shortened, it contains the matching `<U+XXXX>` escape for every Cf character of the cleaned input and `inspectPurpose` reports `hiddenFound`. When the result is shortened, `inspectPurpose` reports `shortened`. In every case the Approve gate requires the acknowledgement.

**Validates: Requirements 7.1, 7.4, 7.10**

### Property 5: Equal cleaned tool and target give the text once

*For any* text `t` that is not empty after cleaning, and any two arguments that clean to `t` (differing only in removed control characters or surrounding white space), `buildPurpose(a, b)` equals `buildPurpose(t, '')` and does not have the form `X: X`. *For any* two arguments that clean to different non-empty texts that fit in the limit, the result is `tool: target`. The shortening rules of Properties 1 to 3 still hold for the single text.

**Validates: Requirements 6.13, 6.14, 12.6**

### Property 6: Inspector classification is exact and total

*For any* string `s` (including lone surrogates and the marker or escape text typed by hand), `inspectPurpose(s)` returns without throwing, `shortened` is true if and only if `s` contains the Shortened_Marker, and `hiddenFound` is true if and only if `s` contains a Cf character or text matching `<U+XXXX>` with 4 to 6 upper-case hexadecimal digits.

**Validates: Requirements 6.8, 6.10, 7.4, 7.5, 7.8**

### Property 7: Display text is safe and collapses the old repeated form

*For any* string `s`, `displayPurpose(s)` contains no Cf character, `escapeHidden` is idempotent (`escapeHidden(escapeHidden(s)) = escapeHidden(s)`), and `collapseRepeatedPurpose` maps `X + ': ' + X` to `X` for any non-empty `X` and leaves a string with different text on each side of its first `': '` unchanged.

**Validates: Requirements 1.5, 7.5**

### Property 8: The Telegram text carries the purpose intact and clean

*For any* purpose string and approval link, `buildApprovalText` starts with the exact notice prefix, ends with `\n` plus the link, contains no control character and no Cf character, and applies no length cut. *For any* output `p` of `buildPurpose`, the message contains `p` verbatim, so the start, the Shortened_Marker and the end are intact.

**Validates: Requirements 6.11, 7.9, 12.1, 12.3, 12.4**

### Property 9: The binding text is one line and round-trips

*For any* valid `BindPayload`, `encodeBindPayload(p)` contains no white space and no line break, and `decodeBindPayload(encodeBindPayload(p))` returns `p`.

**Validates: Requirements 8.1, 8.6**

### Property 10: The Scan screen routes by what the text is

*For any* string `raw`, `classifyScanned(raw)` returns `bind` with the trimmed text if and only if the trimmed text starts with `trickortrust://bind?` and `decodeBindPayload` accepts it, returns `bind_invalid` if it starts with the prefix and `decodeBindPayload` rejects it, and returns `offer` otherwise. A `bind` result carries a text whose decoded payload equals the payload `decodeBindPayload` returns for `raw`.

**Validates: Requirements 10.1, 10.4, 10.5**

### Property 11: Relay status maps to the right error code

*For any* integer HTTP status `s`, `fetchRelayChallenge` with a stubbed `fetch` returns `not_found` if and only if `s = 404`, succeeds only for a valid `200` body, and returns `rejected` for every other status. `postRelayResponse` returns success only for any 2xx status the Relay uses (`202`), `not_found` only for `404`, `server_error` only for `500` to `599`, and `rejected` otherwise. The message for `not_found` is the same constant for every input, and no other code maps to it.

**Validates: Requirements 5.1, 5.3, 5.5, 5.6, 16.7**

### Property 19: Retry is gated by failure kind and expiry

*For any* Relay error code, `now` and `expiresAt`, `deliveryView` returns `retryable` if and only if the code is `unreachable` or `server_error` and `now < expiresAt`. It returns `not_found` for every `not_found` input whatever `now` is. It returns `expired` for a retryable code with `now >= expiresAt`. It returns `not_delivered` for every other code. Retry is shown if and only if the view is `retryable`. For any HTTP status on a response post, the screen shows the `not_found` message if and only if the status is 404, and shows Retry if and only if the status is a 5xx (or the post throws a network error or timeout) and the Challenge has not expired.

**Validates: Requirements 4.6, 4.7, 4.11, 4.12, 16.20, 16.21**

### Property 20: The shown agent fingerprint comes from the agent DID in the Bind_Text

*For any* valid Bind_Text, the Bind review step shows an "Agent fingerprint" value equal to `ownerFingerprint(did)` for the `did` that `decodeBindPayload` returns, shown separately from the Owner fingerprint, together with the line "Check that the agent fingerprint matches the one in your terminal." *For any* Bind_Text whose `did` is not a valid `did:jwk`, the Wallet shows `guardUi.qrNotValid` and no review step.

**Validates: Requirements 10.8, 10.9, 10.10, 16.23**

### Property 12: Approve is gated on the acknowledgement for a flagged purpose

*For any* purpose string whose inspection reports `shortened` or `hiddenFound`, and *for any* sequence of checkbox toggles, the Approval_Screen shows the Acknowledgement_Checkbox with the exact label, Approve has the native `disabled` attribute exactly when the last toggle left the box unticked, and Deny is enabled in both states. The same holds for the pure function: `canApprove` is true if and only if the audience is known, the Challenge is not expired or decided, no flow is running, and the box is ticked.

**Validates: Requirements 7.10, 7.11, 7.13, 7.15, 15.9**

### Property 13: A plain purpose has no checkbox

*For any* purpose string that has no Shortened_Marker, no Cf character and no escape text, the Approval_Screen does not render the Acknowledgement_Checkbox and Approve is enabled without it (when the audience is known and the Challenge is open).

**Validates: Requirements 7.12**

### Property 14: Each Challenge starts unticked

*For any* sequence of Challenges shown by the Approval_Screen, the Acknowledgement_Checkbox is unticked whenever a different Challenge is shown, whatever the box held before.

**Validates: Requirements 7.14**

### Property 15: Warnings match the inspection, and no hidden character is rendered

*For any* purpose string, the rendered Purpose text contains no Cf character, the long-command warning is present if and only if the purpose contains the Shortened_Marker, and the hidden-characters warning is present if and only if the purpose contains a Cf character or an escape text.

**Validates: Requirements 6.9, 6.10, 7.5, 7.6, 7.7**

### Property 16: An expired Challenge is never decidable

*For any* `expiresAt` and `now` with `now >= expiresAt`, the Approval_Screen shows the expiry message and neither Approve nor Deny. *For any* `expiresAt`, `secondsLeft(expiresAt, now)` is never negative and never increases as `now` increases.

**Validates: Requirements 1.9, 2.4**

### Property 17: A Challenge is decided at most once

*For any* sequence of approve and deny actions on one Challenge, at most one outcome is recorded, and every later action returns a failure and produces no signed response.

**Validates: Requirements 3.4, 14.1**

### Property 18: The issuer label depends only on equality with the Registry

*For any* issuer string and configuration, `issuerLabel` returns the Registry label if and only if the configuration is valid and the issuer equals the configured Registry DID, and the Unknown label otherwise.

**Validates: Requirements 11.6, 11.7**

## Error Handling

All paths fail closed: when a step cannot finish, the Wallet leaves the request unapproved and shows a message.

| Situation | Behaviour | Message |
|---|---|---|
| Link with a bad Relay origin | No request is sent | `guardUi.host_not_allowed` |
| Relay 404 on fetch | `not_found`, no buttons | `guardUi.notFound` (alert) |
| Other non-200 on fetch, bad JSON | `rejected` or `malformed`, no buttons | `guardUi.rejected` |
| Relay unreachable or timeout | `unreachable`, no buttons | `guardUi.unreachable` |
| Challenge already expired | No buttons | `guardUi.expired` |
| `receiveChallenge` rejects (`invalid_shape`, `already_decided`, `store_failed`) | No Approve | existing `errors.challenge.*` |
| Audience is not a valid `did:jwk` | "unknown fingerprint", Approve not rendered, Deny available | `guardApproval.unknownFingerprint` |
| Fingerprint still loading | Approve disabled until ready | none |
| Passkey unlock refused or timed out on Approve | Back to `Ready`, nothing signed | existing `errors.unlock.*` |
| Passkey fails on Deny | Denial recorded locally, no decline sent, never approvable | `guardApproval.declinedNotTold` |
| Store write fails during Deny | Stays `Ready`, nothing recorded | `errors.challenge.failed` |
| Relay post: network error, timeout or 5xx, not expired | Alert and Retry with the same signed response | `guardUi.unreachable` or `guardUi.approvalNotDelivered` |
| Relay post: network error, timeout or 5xx, expired | Alert, no Retry | `guardUi.expired` |
| Relay post 404 | Alert, no Retry (the Challenge no longer exists) | `guardUi.notFound` |
| Relay post: any other non-2xx status | Alert, no Retry | `guardUi.approvalNotDelivered` |
| Agent DID in the Bind_Text is not a valid `did:jwk` | No review step, no Bind button | `guardUi.qrNotValid` |
| Clipboard unavailable on Identity | Alert | `errors.identity.copyFailed` |
| Pasted or scanned `trickortrust://bind?` text rejected | No navigation | `guardUi.qrNotValid` |
| `ownerFingerprint` fails in `ttt-agent bind` | Exit 1 before posting an offer | `bindMessages.keyUnreadable` |
| Telegram send fails | Guard denies the action (unchanged) | existing deny reason |

`inspectPurpose`, `escapeHidden` and `displayPurpose` never throw. If any wire function were to fail inside the Wallet, the screen would show no Approve button because the gate input would not be complete.

## Testing Strategy

Property-based testing applies to the pure logic (Purpose_Builder, inspector, text builders, status mapping, scan classifier, approval gate). It does not apply to layout, styling, focus, navigation, the Relay server and the docs. Those use example-based and smoke tests.

**Libraries and commands.** Vitest and fast-check (already devDependencies of the packages). Run with `pnpm --filter @trick-or-trust/guard test`, `pnpm --filter @trick-or-trust/wallet test` and `pnpm --filter @trick-or-trust/relay test`, and `pnpm --filter <pkg> typecheck`. No test or script uses `npx`.

**Property test rules.**

- Each correctness property is one `fc.assert(fc.property(...))` test, in a file named `*.property.test.ts` next to the code, with at least 100 runs (`numRuns: 100` or more).
- Each test carries the tag comment `Feature: wallet-approval-flow-ux, Property N: <property text>`.
- Generators bias toward the hard cases: astral characters at the cut points (code points above U+FFFF near index 150 and 190), bidi controls U+202A to U+202E and U+2066 to U+2069, zero-width characters, U+FEFF, tag characters U+E0001 to U+E007F, the literal marker and literal `<U+202E>` text, lone surrogates (`fc.string({ unit: 'binary' })`), and tool names of 256 units or more.

**Where each property lives.**

| Properties | File |
|---|---|
| 1 to 5 | `packages/guard/src/core/purpose.property.test.ts` (extend) |
| 6, 7 | `packages/guard/src/wire/purpose-inspect.property.test.ts` (new) |
| 8 | `packages/guard/src/notifier.property.test.ts` (new) |
| 9 | `packages/guard/src/wire/bind-payload.property.test.ts` (extend) |
| 10 | `apps/wallet/src/ui/scan-input.property.test.ts` (new) |
| 11 | `apps/wallet/src/flows/relay.property.test.ts` (new) |
| 12 to 16 | `apps/wallet/src/ui/screens/guard-approval.property.test.tsx` (new, React Testing Library with stubbed services); the pure `canApprove` also gets a direct test in `approval-gate.property.test.ts` |
| 19 | `apps/wallet/src/ui/approval-gate.property.test.ts` (pure `deliveryView`) and a screen-level case in `guard-approval.property.test.tsx` with a stubbed `fetch` returning generated statuses |
| 20 | `apps/wallet/src/ui/screens/bind-review.property.test.tsx` (new, with a generator of valid `did:jwk` values) |
| 17 | `apps/wallet/src/flows/challenge.property.test.ts` (extend with action sequences) |
| 18 | `apps/wallet/src/ui/screens/credentials.property.test.ts` (new, tests `issuerLabel`) |

**Unit and example tests.**

- Guard `purpose.test.ts`: below, at and above 256 units; an astral character at a cut; an empty target; `echo hola` once; `X: Y` kept.
- Guard `notifier.test.ts`: exact prefix, line break and link; request body has no `parse_mode`.
- Guard `agent-cli/bind.test.ts`: the fallback prints the Bind_Text on one line equal to the QR input, prints "Agent fingerprint:" on its own line, prints "Owner fingerprint:" (not a bare label) for the Owner line, and prints no `DID:`, `Relay:` or `Offer:` line.
- Wallet `bind.test.tsx` (new cases): the review shows "Agent fingerprint:" and "Owner fingerprint:" on separate lines and the line "Check that the agent fingerprint matches the one in your terminal."; an agent DID that is not a valid `did:jwk` shows the "not valid" message and no review.
- Wallet `approve.test.tsx` (new cases): single `h1`; no "Requested action", "Not stated" or "Is this really you?"; "From" fingerprint and closed `details` with the DID; unknown audience; direct Approve and Deny; Deny passkey line and its `aria-describedby`; shortened and hidden warnings in `role="alert"` above the Purpose; checkbox label, keyboard toggle, `aria-describedby` on Approve; HTML text rendered as text; Final_State after Approve and after Deny (countdown frozen, only Close); sending state without final text; Retry after a network error, a timeout or a 503 reuses one signed response (one signing, two posts); no Retry after a 404 (`not_found` message), after a 400 or 403 ("not delivered" message) or after expiry (expiry message); Deny passkey failure message; `not_found` message; focus on the final message; no JWS in the Guard flow.
- Wallet `challenges.test.tsx`: the response is inside a closed `details` (technical details).
- Wallet `agents.test.tsx`, `intake.test.tsx`, `screens.test.tsx`: "Bind a new agent" with an empty and a non-empty list and its navigation; Scan with a pasted and a camera Bind_Text, an invalid one, and an offer; Bind prefilled from the pending text and cleared; Identity label, Copy success and failure, fingerprint; Credentials "Issued by" with the DID in `details`.
- Catalog tests: new `guardApproval`, `guardUi.notFound`, new labels, `bindMessages` additions against word, length and banned-word rules.
- Regression: the existing Guard, Wallet and Relay suites keep passing. Only assertions on changed texts are updated (the old Telegram text, the old `DID:` lines, `text.identity.didLabel`, the Approve screen's "Approvals" button). The Relay test adds one assertion that the unknown, expired and answered responses are byte-equal.
- Architecture: `wire/architecture.test.ts` and the Wallet architecture test keep checking that the Wire_Module has no Node imports and that the Wallet imports only `@trick-or-trust/guard/wire`.
- Docs: extend `packages/guard/src/docs.test.ts` so that the changed docs have no `npx` and mention the key phrases.

### Documentation work

Update `docs/local-e2e.md` (step 9, the approval step and the warnings note), the READMEs of `packages/guard`, `apps/wallet` and `apps/relay` (the Relay README states that the 404 stays identical), `docs/kiro-usage.md` (this spec, PBT) and `docs/threat-model.md` (Trojan Source and hidden-tail risks, and the mitigation: escapes, head and tail view, acknowledgement). Use `pnpm` commands only.

## Resolved decisions

1. **Order on the screen (approved).** Warnings, Purpose block, Acknowledgement_Checkbox, buttons. Requirement 6.9 and 7.11 are read together as this order.
2. **Long tool name with a different target (approved).** The Purpose_Builder builds `tool: target` and shortens that text as a whole, so the Owner also sees the end of the target. With an empty or equal target the result is the same as Requirement 6.6.
3. **Retry after a 404 on the response post (settled by Requirements 4.11 and 4.12).** A 404 shows the `not_found` message with no Retry. Retry appears only for network errors, timeouts and 5xx statuses while the Challenge has not expired. Other non-2xx statuses show "not delivered" with no Retry. See the `deliveryView` function and Property 19.
4. **Agent fingerprint in the Wallet (settled by Requirements 10.8 to 10.10).** The binding review shows "Agent fingerprint:" (from the agent DID in the Bind_Text) next to "Owner fingerprint:" and the line "Check that the agent fingerprint matches the one in your terminal." An invalid agent DID is rejected with the existing "not valid" message. See Property 20.