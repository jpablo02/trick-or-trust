# Implementation Plan: wallet-approval-flow-ux

## Overview

Implementation follows the design in TypeScript (strict, Node.js 22, pnpm). The order is: the shared wire inspector first, then the Guard changes, then the Wallet relay client and Approval_Screen, then binding and identity, then the Relay regression check and docs, then a final checkpoint. Every task is required, including tests and docs. Tests live next to the code (`*.test.ts`, `*.property.test.ts`). Run tests with `pnpm --filter <package> test` and `pnpm --filter <package> typecheck`. Never use `npx`.

## Tasks

- [x] 1. Shared wire inspector (packages/guard/src/wire)
  - [x] 1.1 Implement the Purpose_Inspector module and exports
    - Create `packages/guard/src/wire/purpose-inspect.ts` with `SHORTENED_MARKER`, `PurposeInspection`, `isControlCodePoint`, `isHiddenCodePoint`, `hiddenEscape`, `escapeHidden`, `stripControls`, `collapseRepeatedPurpose`, `displayPurpose`, `inspectPurpose`
    - All functions pure, total, never throw (lone surrogates included), no Node imports
    - Re-export from `wire/index.ts`; export `BIND_PAYLOAD_PREFIX = 'trickortrust://bind?'` from `wire/bind-payload.ts`
    - _Requirements: 6.8, 6.10, 7.4, 7.5, 7.8, 1.5, 14.3_

  - [x] 1.2 Write unit and property tests for the inspector
    - Create `packages/guard/src/wire/purpose-inspect.test.ts` (marker, escapes, collapse `X: X`, `X: Y` unchanged, BOM, bidi, tag chars)
    - Create `packages/guard/src/wire/purpose-inspect.property.test.ts`
    - **Property 6: Inspector classification is exact and total**
    - **Property 7: Display text is safe and collapses the old repeated form**
    - **Validates: Requirements 1.5, 6.8, 6.10, 7.4, 7.5, 7.8, 16.2**

  - [x] 1.3 Write the bind payload round-trip property test
    - Extend `packages/guard/src/wire/bind-payload.property.test.ts`
    - **Property 9: The binding text is one line and round-trips**
    - **Validates: Requirements 8.1, 8.6, 16.4**

  - [x] 1.4 Keep the wire architecture check green
    - Confirm `wire/architecture.test.ts` covers the new module (no Node imports, no network or UI code); extend it if it lists files explicitly
    - _Requirements: 7.8, 14.3_

- [x] 2. Guard changes (packages/guard)
  - [x] 2.1 Rewrite `buildPurpose` with atoms, head and tail
    - In `packages/guard/src/core/purpose.ts` add `cleanAtoms` and the new `buildPurpose`: drop controls, escape Cf before trim, dedupe equal cleaned tool and target, head + `SHORTENED_MARKER` + tail (tail target 96 units, whole atoms only)
    - Import the marker and helpers from `../wire/index.js`; keep `redact(buildPurpose(...))` order in `guard.ts`
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.12, 6.13, 6.14, 7.1, 7.2, 7.3, 12.6_

  - [x] 2.2 Write unit tests for `buildPurpose`
    - Extend `packages/guard/src/core/purpose.test.ts`: below, at and above 256 units; astral character at a cut; empty target; `echo hola` once; `X: Y` kept; tool name of 256+ units
    - _Requirements: 16.1, 16.17_

  - [x] 2.3 Write property tests for `buildPurpose`
    - Extend `packages/guard/src/core/purpose.property.test.ts` with generators for astral characters at cuts, bidi, zero-width, BOM, tag characters, literal marker and literal `<U+202E>`, lone surrogates
    - **Property 1: Purpose is well formed**
    - **Property 2: A short purpose is returned complete**
    - **Property 3: A long purpose shows its start and its end**
    - **Property 4: A hidden character is never silent**
    - **Property 5: Equal cleaned tool and target give the text once**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.10, 6.13, 6.14, 7.1, 7.2, 7.3, 7.4, 7.10, 12.6, 16.2, 16.18**

  - [x] 2.4 Update the Telegram text builder
    - In `packages/guard/src/notifier.ts` export `APPROVAL_NOTICE_PREFIX` and `buildApprovalText(purpose, link)` using `escapeHidden(stripControls(purpose))`; remove the old 256 cut; keep plain text (no `parse_mode`) and the fail-closed behaviour
    - _Requirements: 6.11, 7.9, 12.1, 12.2, 12.3, 12.4, 12.5, 13.2_

  - [x] 2.5 Write notifier tests
    - Update `packages/guard/src/notifier.test.ts`: exact prefix, line break, link, no `parse_mode`, fail-closed on send error
    - Create `packages/guard/src/notifier.property.test.ts`
    - **Property 8: The Telegram text carries the purpose intact and clean**
    - **Validates: Requirements 6.11, 7.9, 12.1, 12.3, 12.4, 16.3**

  - [x] 2.6 Update `ttt-agent bind` output and messages
    - In `packages/guard/src/agent-cli/bind.ts` build `bindText` once with `encodeBindPayload`, use it for the QR and the one-line fallback, compute the Agent fingerprint before posting the offer (`keyUnreadable` on failure), stop printing `DID:`, `Relay:`, `Offer:`
    - In `agent-cli/bind-messages.ts` add `scanFallback` and `agentFingerprint`; keep the "Owner fingerprint:" label for the Owner line; each message at most 120 characters
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.7, 13.2, 13.4, 13.5_

  - [x] 2.7 Write `bind` CLI tests and update the Guard catalog test
    - Update `packages/guard/src/agent-cli/bind.test.ts`: fallback is one line equal to the QR input, "Agent fingerprint:" on its own line, "Owner fingerprint:" label, no `DID:`/`Relay:`/`Offer:` lines, no offer posted when the fingerprint fails
    - Update `packages/guard/src/messages.catalog.test.ts` for the new messages
    - _Requirements: 8.2, 8.5, 8.7, 13.4, 13.5, 16.4, 16.11, 16.24_

- [x] 3. Checkpoint - Guard and wire
  - Run `pnpm --filter @trick-or-trust/guard test` and `pnpm --filter @trick-or-trust/guard typecheck`. Ensure all tests pass, ask the user if questions arise.

- [x] 4. Wallet relay client, gate and messages (apps/wallet)
  - [x] 4.1 Add `not_found` and `server_error` to the relay transport
    - In `apps/wallet/src/flows/relay.ts` add the codes and `isRetryable`; fetch: 404 gives `not_found`, other non-200 gives `rejected`; post: 202 ok, 404 `not_found`, 5xx `server_error`, network or timeout `unreachable`, else `rejected`; never read the body on errors
    - _Requirements: 5.1, 5.3, 5.5, 5.6, 4.6, 4.11, 4.12_

  - [x] 4.2 Write relay transport tests
    - Create `apps/wallet/src/flows/relay.test.ts` (404, 400, 403, 500, 503, network error, timeout)
    - Create `apps/wallet/src/flows/relay.property.test.ts` with a stubbed `fetch`
    - **Property 11: Relay status maps to the right error code**
    - **Validates: Requirements 5.1, 5.3, 5.5, 5.6, 16.7**

  - [x] 4.3 Add all new Wallet messages and catalog tests
    - In `apps/wallet/src/ui/messages.ts` add `guardApproval.*`, `guardUi.notFound`, `bindScreen.agentFingerprint`, `bindScreen.checkAgentFingerprint`, `labels.bindNewAgent`, `labels.copy`, identity and credentials strings, `errors.identity.copyFailed`, and the changed `text.identity.didLabel` and `text.scan.pasteHelp`, using the exact texts in the design
    - Update `apps/wallet/src/ui/messages.test.ts` to cover the new groups against word, length and banned-word rules
    - _Requirements: 13.1, 13.3, 13.4, 13.5, 13.6, 16.11_

  - [x] 4.4 Move shared challenge error messages
    - Create `apps/wallet/src/ui/challenge-errors.ts` with `challengeErrorMessage`, `unlockMessage`, `relayFailureMessage` (new `not_found` and `server_error` cases); update `Challenges.tsx` to import them and to wrap the response block in a closed `<details><summary>Technical details</summary>`
    - _Requirements: 4.9, 4.10, 5.6_

  - [x] 4.5 Implement the pure approval gate
    - Create `apps/wallet/src/ui/approval-gate.ts` with `needsAcknowledgement`, `canApprove`, `canDeny`, `DeliveryView`, `deliveryView`
    - _Requirements: 4.6, 4.7, 4.11, 4.12, 7.10, 7.13, 7.15, 7.16_

  - [x] 4.6 Write gate tests
    - Create `apps/wallet/src/ui/approval-gate.test.ts` and `approval-gate.property.test.ts`
    - **Property 12: Approve is gated on the acknowledgement for a flagged purpose (pure `canApprove`)**
    - **Property 19: Retry is gated by failure kind and expiry (pure `deliveryView`)**
    - **Validates: Requirements 4.6, 4.7, 4.11, 4.12, 7.10, 7.13, 7.15, 16.20, 16.21**

  - [x] 4.7 Build the Approval_Screen
    - Create `apps/wallet/src/ui/screens/GuardApproval.tsx` per the design layout: single `h1`, From row with fingerprint and closed `details` with the DID, countdown at `TICK_MS`, warnings in `role="alert"` above the Purpose `<pre>` using `displayPurpose`, labelled native checkbox keyed per Challenge, Approve and Deny with `aria-describedby`, Deny passkey line, ref guard against double flow, delivery with Retry via `deliveryView`, Final_State `role="status"` with focus, Close removes the incoming challenge and goes to `#/identity`; never render the JWS
    - Update `Approve.tsx`: valid link fetches, maps `not_found` and other errors, handles expiry, calls `receiveChallenge`, renders `<GuardApproval key={nonce} />`; keep the `bad_relay` and no-link branches
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 1.10, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 3.1, 3.2, 3.3, 3.4, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.11, 4.12, 5.2, 5.5, 6.9, 6.10, 7.5, 7.6, 7.7, 7.10, 7.11, 7.12, 7.13, 7.14, 7.15, 7.16, 14.1, 14.6, 14.7, 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8, 15.9, 15.10_

  - [x] 4.8 Write Approval_Screen unit tests
    - Update `apps/wallet/src/ui/screens/approve.test.tsx` per the design list: single `h1`, no "Requested action", "Not stated" or "Is this really you?", From fingerprint and `details`, unknown audience, direct buttons, Deny passkey line, warnings, checkbox cases (disabled, enable, clear, Deny enabled, plain Purpose, new Challenge), keyboard toggle and `aria-describedby`, HTML rendered as text, `X: X` collapse, Final_State after Approve and after Deny, sending state, Retry reuses one signed response, no Retry after 404, 400, 403 or expiry, Deny passkey failure, `not_found`, focus on the final message, no JWS
    - Update `challenges.test.tsx` for the "Technical details" disclosure
    - _Requirements: 16.5, 16.6, 16.14, 16.16, 16.19, 16.20_

  - [x] 4.9 Write Approval_Screen property tests
    - Create `apps/wallet/src/ui/screens/guard-approval.property.test.tsx` (React Testing Library, stubbed services and `fetch`)
    - **Property 12: Approve is gated on the acknowledgement for a flagged purpose**
    - **Property 13: A plain purpose has no checkbox**
    - **Property 14: Each Challenge starts unticked**
    - **Property 15: Warnings match the inspection, and no hidden character is rendered**
    - **Property 16: An expired Challenge is never decidable**
    - **Property 19: Retry is gated by failure kind and expiry (screen level, generated statuses)**
    - **Validates: Requirements 1.9, 2.4, 4.6, 4.11, 4.12, 6.9, 6.10, 7.5, 7.6, 7.7, 7.10, 7.12, 7.14, 16.10, 16.15, 16.21**

  - [x] 4.10 Write the decide-once property test
    - Extend `apps/wallet/src/flows/challenge.property.test.ts` with action sequences
    - **Property 17: A Challenge is decided at most once**
    - **Validates: Requirements 3.4, 14.1**

- [x] 5. Checkpoint - Wallet approval flow
  - Run `pnpm --filter @trick-or-trust/wallet test` and `pnpm --filter @trick-or-trust/wallet typecheck`. Ensure all tests pass, ask the user if questions arise.

- [x] 6. Binding and identity (apps/wallet)
  - [x] 6.1 Add the scan classifier and the pending bind handoff
    - Create `apps/wallet/src/ui/scan-input.ts` (`classifyScanned`) and `apps/wallet/src/ui/pending-bind.ts` (`setPendingBind`, `peekPendingBind`, `clearPendingBind`), importing `BIND_PAYLOAD_PREFIX` and `decodeBindPayload` from `@trick-or-trust/guard/wire`
    - _Requirements: 10.1, 10.4, 10.5, 10.6_

  - [x] 6.2 Write scan classifier tests
    - Create `apps/wallet/src/ui/scan-input.test.ts` and `scan-input.property.test.ts`
    - **Property 10: The Scan screen routes by what the text is**
    - **Validates: Requirements 10.1, 10.4, 10.5, 16.9**

  - [x] 6.3 Update Scan and Bind screens
    - `Scan.tsx`: replace `openOffer` with `openScanned` (bind, bind_invalid, offer) for both camera and paste; paste help text mentions the binding text
    - `Bind.tsx`: read the pending text with a lazy `useState`, prefill the field, run `check`, then `clearPendingBind()`; `check` also computes the Agent fingerprint with `ownerFingerprint(offer.agentDid)`, rejects an invalid agent DID with `guardUi.qrNotValid` and no review; the review shows "Agent fingerprint" (`data-testid="bind-agent-fingerprint"`), "Owner fingerprint" and the check line; the Owner still presses Bind
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 10.10_

  - [x] 6.4 Write Scan and Bind tests
    - Update `intake.test.tsx` and `bind.test.tsx`: pasted and camera Bind_Text, invalid text does not navigate, offer path unchanged, prefill and clear, review shows both fingerprint labels and the check line, invalid agent DID shows the not-valid message and no review, existing binding checks unchanged
    - Create `apps/wallet/src/ui/screens/bind-review.property.test.tsx` with a valid `did:jwk` generator
    - **Property 20: The shown agent fingerprint comes from the agent DID in the Bind_Text**
    - **Validates: Requirements 10.3, 10.7, 10.8, 10.9, 10.10, 16.8, 16.22, 16.23**

  - [x] 6.5 Add the "Bind a new agent" button
    - In `Agents.tsx` render a `ProgressButton` labelled `labels.bindNewAgent` for every loaded state that navigates to `routeHash('bind')`; keep the empty text and the onboarding gating
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5_

  - [x] 6.6 Write Agents screen tests
    - Update `agents.test.tsx`: button visible with an empty and a non-empty list, navigates to `#/bind`, `#/bind` still reachable by URL, no Owner key still goes to onboarding
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 16.8_

  - [x] 6.7 Update Identity and Credentials screens
    - `Identity.tsx`: label "Your DID (owner)", Copy button with `role="status"` success and `role="alert"` failure, Owner fingerprint row (only when `ownerFingerprint` succeeds)
    - `Credentials.tsx`: add pure `issuerLabel(issuer, config)` and render it with the issuer DID in a closed `<details>`
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7_

  - [x] 6.8 Write Identity and Credentials tests
    - Update `screens.test.tsx`: label, Copy success and failure, fingerprint, "Issued by" known and unknown, DID inside `details`
    - Create `apps/wallet/src/ui/screens/credentials.property.test.ts`
    - **Property 18: The issuer label depends only on equality with the Registry**
    - **Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 16.8**

  - [x] 6.9 Wallet architecture regression check
    - Ensure the Wallet architecture test still passes: Wallet imports only `@trick-or-trust/guard/wire`, the CSP is unchanged, and no `npx` appears in scripts
    - _Requirements: 14.2, 14.3, 14.4, 16.12, 16.13_

- [x] 7. Relay regression check (apps/relay)
  - [x] 7.1 Assert the identical 404 in the Relay tests
    - In `apps/relay/src/app.test.ts` add an assertion that the responses for an unknown, an expired and an already answered id are byte-equal (status, headers that matter, and body); do not change any Relay source
    - _Requirements: 5.4, 14.5_

- [x] 8. Documentation
  - [x] 8.1 Update `docs/local-e2e.md`
    - Step 9: the one-line Bind_Text, "Bind a new agent", pasting into Scan; approval step: new Telegram text, direct Approve and Deny, Deny passkey prompt, final messages, expired or answered message; a note on long-command and hidden-character warnings and the acknowledgement checkbox; pnpm only
    - _Requirements: 17.1, 17.2, 17.3, 17.7_

  - [x] 8.2 Update the READMEs
    - `packages/guard/README.md`, `apps/wallet/README.md`, `apps/relay/README.md` (state that the 404 stays identical for every case); pnpm only
    - _Requirements: 17.4, 17.7_

  - [x] 8.3 Update `docs/kiro-usage.md` and `docs/threat-model.md`
    - `docs/kiro-usage.md`: this spec and the use of specs and property-based testing for it
    - `docs/threat-model.md`: Trojan Source and hidden-tail risks and the mitigations (escapes, head and tail view, acknowledgement)
    - _Requirements: 17.5, 17.6, 17.7_

  - [x] 8.4 Extend the docs test
    - Extend `packages/guard/src/docs.test.ts` so the changed docs have no `npx` and mention the key phrases (Bind_Text line, "Bind a new agent", warnings, identical 404, Trojan Source)
    - _Requirements: 16.13, 17.7_

- [x] 9. Final checkpoint - Ensure all tests pass
  - Run `pnpm --filter @trick-or-trust/guard test`, `pnpm --filter @trick-or-trust/wallet test`, `pnpm --filter @trick-or-trust/relay test` and the matching `typecheck` scripts. Ensure all tests pass, ask the user if questions arise.

## Notes

- Every task is required; there are no optional tasks.
- Each task references specific requirements for traceability.
- Property tests carry the tag comment `Feature: wallet-approval-flow-ux, Property N: <text>` and run at least 100 times.
- Checkpoints ensure incremental validation.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "1.4", "2.1", "2.4", "2.6", "4.1", "4.3", "6.1"] },
    { "id": 2, "tasks": ["2.2", "2.5", "2.7", "4.2", "4.4", "4.5", "6.2", "7.1"] },
    { "id": 3, "tasks": ["2.3", "4.6"] },
    { "id": 4, "tasks": ["3"] },
    { "id": 5, "tasks": ["4.7"] },
    { "id": 6, "tasks": ["4.8", "4.10", "6.3", "6.5", "6.7"] },
    { "id": 7, "tasks": ["4.9", "6.4", "6.6", "6.8"] },
    { "id": 8, "tasks": ["5"] },
    { "id": 9, "tasks": ["6.9", "8.1", "8.2", "8.3"] },
    { "id": 10, "tasks": ["8.4"] },
    { "id": 11, "tasks": ["9"] }
  ]
}
```
