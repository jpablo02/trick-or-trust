# Implementation Plan: Wallet Video Design

## Overview

Restyle the Wallet's tab bar, Approve, Connect and Agents screens to match the mockups in `docs/design/`. The language is TypeScript (React + Vite, Vitest, fast-check). Work goes in this order: fonts and theme first, then the tab bar, the pure grouping helper, and each screen. No flow, store, Relay, Guard or Pay code changes. All new styling lives in CSS classes (no new inline styles). Run tests with `pnpm --filter <wallet package> test` and `typecheck`. Never run the Wallet build (it rejects the localhost `.env.local` by design), never commit, and never use `npx`.

## Tasks

- [x] 1. Fonts and global theme
  - [x] 1.1 Add self-hosted font packages
    - Add `@fontsource/plus-jakarta-sans` and `@fontsource/jetbrains-mono` to `apps/wallet/package.json`, pinned to exact `5.3.0` (check registry name and publish date first; update `pnpm-lock.yaml` but do not commit anything)
    - Import only the weights used (Jakarta Sans 400/500/600/700/800, JetBrains Mono 400/500) once from `apps/wallet/src/main.tsx`, not from `theme.css`
    - Confirm the fonts are imported from the `@fontsource` packages and that no third-party URLs appear in the source or CSS (do not run the Wallet build)
    - _Requirements: 1.6, 1.7, 6.5_
  - [x] 1.2 Add video tokens and shared classes to `theme.css`
    - Repoint `--color-bg`, `--color-text`, `--color-text-muted` to `#17141C`, `#F4F1F8`, `#B9B2C4`
    - Add tokens (`--color-card`, `--radius-card`, `--color-accent`, `--color-on-accent`, `--color-positive`, button height/radius, `--content-max-width`, font vars)
    - Add classes: `.shell`, `.card-v2`, `.card-positive`, `.card-dimmed`, `.sheet`, `.sheet-handle`, `.sheet-backdrop`, `.pill`, `.pill-positive`, `.pill-muted`, `.tab-bar`, `.tab`, `.btn-video-primary`, `.btn-video-secondary`, `.figure-amount`, `.mono`, `.fingerprint-display`, and the `[aria-pressed="true"]` accent state for duration buttons
    - Wrap the app `<main>` in `.shell` in `App.tsx` (single centered column, max 480px)
    - Update `theme.test.tsx` token and contrast assertions to the new values (keep ≥ 4.5:1 body, ≥ 3:1 large/UI); keep the "no external assets" check against `theme.css` passing
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.8, 1.10_

- [x] 2. Tab bar
  - [x] 2.1 Restyle and rename the tab bar
    - In `App.tsx` use `className="tab-bar"` on the `<nav>` and `className="tab"` on each button; keep `aria-current="page"` and the existing `NAV` order and routes
    - In `src/ui/messages.ts` change the `labels.nav` values to "Requests" (was Approvals) and "Agents" (was Bindings); keys unchanged
    - Update only the tests that assert the old words or layout (`messages.test.ts`, `ui.requirements.test.tsx`, any `App` test); add an example test that exactly five tabs render in order Identity, Scan, Requests, Agents, Settings with the current one marked `aria-current="page"`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 6.1, 6.2_

- [x] 3. Newest_Binding grouping helper
  - [x] 3.1 Implement `groupBindingsByAgent`
    - Create `apps/wallet/src/ui/screens/agents-grouping.ts` with `BindingLike`, `GroupedBindings<T>` and `groupBindingsByAgent` as in the design (sort by `createdAt` desc, tie-break by `id` asc; first is `newest`, rest are `older`; no entry for an agent with no bindings)
    - Add `agents-grouping.test.ts` examples: empty input gives an empty map; one binding is `newest` with empty `older`; two agents give two independent entries
    - _Requirements: 5.2, 5.3, 5.4, 6.7, 6.10_
  - [x] 3.2 Write property test for Newest_Binding selection
    - File `agents-grouping.property.test.ts`, `fc.assert` with `numRuns: 100`, including duplicate timestamps
    - **Property 1: Newest_Binding selection is correct and exhaustive**
    - **Validates: Requirements 6.7**
  - [x] 3.3 Write property test for grouping confluence
    - File `agents-grouping.confluence.property.test.ts`; compare results for a random list and a permutation of it (same keys, same `newest.id`, same sorted `older` ids)
    - **Property 4: Binding grouping is confluent under input order**
    - **Validates: Requirements 6.10**

- [x] 4. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Approve screen
  - [x] 5.1 Restyle `GuardApproval.tsx`, `PaymentSummary.tsx` and `Approve.tsx`
    - Render the bottom sheet (`.sheet`, `.sheet-handle` with `aria-hidden`, `.sheet-backdrop`) inside the existing `ScreenFrame` landmark
    - Payment: large `.figure-amount` plus asset name, `.card-v2` info cards for reason, limits, store, network, pay-to; keep the `payment-amount` text and every existing `data-testid`
    - Command approval: the `approve-purpose` content in a `.card-v2.mono` card
    - Show remaining time, short agent fingerprint, Approve and Deny buttons; keep countdown, expired state, warnings, acknowledgement gating, passkey flow and all result states and texts unchanged
    - Use mockup wording in `messages.ts` only where it says the same thing more clearly and `messages.test.ts` rules still pass
    - Update only existing tests that encode changed layout or renamed words
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 6.1, 6.2_
  - [x] 5.2 Write property test for the acknowledgement gate
    - File `guard-approval.ack-gate.property.test.ts`; render the restyled `GuardApproval` with random `shortened`, `hiddenFound`, `redactedFound` flags and a random `acknowledged` state, and assert Approve's `disabled` equals the existing gate rule
    - **Property 3: The acknowledgement gate is preserved under the restyle**
    - **Validates: Requirements 6.9**

- [x] 6. Connect screen
  - [x] 6.1 Restyle `Connect.tsx` and the Limits_Sheet
    - Lay out per `Connect.html`: fingerprint card, spending limits card with an Edit button, name-sharing switch, primary connect button
    - Edit opens the Limits_Sheet (`.sheet` + backdrop) with the same form, fields, validation messages and test ids; 7/30/90 day buttons keep `aria-pressed` and show the accent when pressed; Save shows the saved values; Cancel keeps the previous ones
    - Move the two existing inline styles (fingerprint and payer address) into `.fingerprint-display`; do not render "Alerts on for this agent"; keep the data-backed "Turn on alerts" prompt, connection logic, checks, texts and USDC base-unit handling unchanged
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 1.9_
  - [x] 6.2 Update and add Connect tests
    - Update existing Connect tests only where they encode changed layout or wording (`Connect.test.tsx`, `Connect.property.test.tsx`)
    - Add example tests: Edit opens the sheet, a duration button sets `aria-pressed="true"`, Cancel keeps previous values, invalid value shows the same message as today, and the string "Alerts on for this agent" never renders
    - _Requirements: 4.3, 4.5, 4.7, 4.8, 4.9, 6.1, 6.2_

- [x] 7. Agents screen
  - [x] 7.1 Restyle `Agents.tsx` with one card per agent
    - Filter to active bindings, group with `groupBindingsByAgent`, and render one `.card-v2` per agent: fingerprint, `.pill` status, "Connected until" date, and the limits from the agent's most recent mandate
    - Show only the Newest_Binding in the main area; put Older_Connections in a collapsed `<details>` "Older connections", each with its own "Take back access" button wired to the existing revoke dialog and passkey flow
    - All-revoked agent: `.card-dimmed` with the pill "access taken back"
    - Change `labels.revoke` to "Take back access" and `labels.bindNewAgent` to "Connect an agent" in `messages.ts` (the button routes to `scan`, the one-QR connect flow, not `bind`)
    - Move the revocation list text and its actions under a collapsed `<details>` "Technical details"; keep the list version and publishing state visible outside it
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10, 5.11, 1.9_
  - [x] 7.2 Update and add Agents tests
    - Update `agents.test.tsx`, `agents.copy-mandate.test.tsx` and `messages.test.ts` fixed-string assertions only for renamed words or changed layout
    - Add example tests: an agent with 2+ active bindings shows only the newest in the main card and the rest under "Older connections" with one button each; a fully revoked agent is dimmed with "access taken back"; version and publishing state sit outside "Technical details"
    - _Requirements: 5.3, 5.4, 5.5, 5.6, 5.7, 5.9, 5.10, 6.1, 6.2_

- [x] 8. Inline-style guard
  - [x] 8.1 Write property test for no new inline styles
    - File `inline-style.property.test.ts`; `fc.constantFrom` over the restyled source files (`App.tsx`, `GuardApproval.tsx`, `PaymentSummary.tsx`, `Approve.tsx`, `Connect.tsx`, `Agents.tsx`, `agents-grouping.ts`, `ScreenFrame.tsx`), assert the `style={` / `style="` count does not exceed the recorded pre-change baseline per file
    - **Property 2: No new inline styles in the restyled source files**
    - **Validates: Requirements 6.8**

- [x] 9. Final checkpoint - Ensure all tests pass
  - Run only the wallet package `test` and `typecheck` scripts (no build, no commit); confirm the stores, Relay, Guard and Pay packages are unchanged and there are at most 4 new property tests
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 6.1, 6.3, 6.4, 6.6_

## Notes

- All tasks are required, including the four property tests (Properties 1 to 4 in `design.md`).
- Each task references specific requirements for traceability.
- Tasks that edit `messages.ts` (2.1, 5.1, 7.1) run in separate waves to avoid conflicts.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.1", "3.1"] },
    { "id": 3, "tasks": ["3.2", "3.3"] },
    { "id": 4, "tasks": ["4"] },
    { "id": 5, "tasks": ["5.1"] },
    { "id": 6, "tasks": ["5.2", "6.1"] },
    { "id": 7, "tasks": ["6.2", "7.1"] },
    { "id": 8, "tasks": ["7.2"] },
    { "id": 9, "tasks": ["8.1"] },
    { "id": 10, "tasks": ["9"] }
  ]
}
```

- [x] 10. Visual test fixes

  - [x] 10.1 Apply the eight visual-test fixes (Wallet only)
    - Agents: per-mandate Take back access under Older connections; tab label Scan; PWA banners inside .shell; title Your agents; visible arrows on summaries; standard toggle switch; Approve title inside sheet and From label; Edit limits labels above inputs
    - Update only tests that check these words or layout; run Wallet test and typecheck (no build, no commit)
