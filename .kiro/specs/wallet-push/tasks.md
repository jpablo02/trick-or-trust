# Implementation Plan: Wallet Push

## Overview

Deliver the Guard's approval alert as a Web Push to the Wallet, with Telegram as fallback and history. Work goes in this order: `packages/guard`, then `packages/pay`, then `apps/wallet`, then docs, then a final verification. `packages/seal` and `apps/relay` stay untouched.

Rules for every task, and for every sub-agent that runs one:

- Read `.kiro/specs/wallet-push/requirements.md` and `.kiro/specs/wallet-push/design.md` first.
- Run test suites one package at a time with `pnpm --filter <pkg> test` (single run, no watch). Never use `npx`.
- Build seal, then guard, before running wallet or pay tests: `pnpm --filter @trick-or-trust/seal build`, then `pnpm --filter @trick-or-trust/guard build`.
- Do not commit. Do not change `bind.ts`, `mandate-receive.ts`, `mandate-offer.ts`, `bind-agent.ts`, the old payload modules, `apps/relay` or the validation in `guard-config.ts`.
- Property tests live in `*.property.test.ts` next to the code, run at least 100 iterations, and carry the comment `Feature: wallet-push, Property N: <title>`.

## Tasks

- [x] 1. Add the push dependency to the Guard
  - [x] 1.1 Install pinned `web-push` and its types
    - Read requirements.md and design.md first.
    - Run `pnpm --filter @trick-or-trust/guard add web-push@3.6.7 --save-exact` and `pnpm --filter @trick-or-trust/guard add -D @types/web-push@3.6.4 --save-exact`.
    - Check both package.json entries have no `^` or `~`, and the lockfile changed.
    - Add no other dependency.
    - _Requirements: 5.1_

- [x] 2. Guard wire: payload fields and push box
  - [x] 2.1 Add optional push fields to the Connect_Payload
    - Read requirements.md and design.md first.
    - Edit `packages/guard/src/wire/connect-payload.ts`: add `pushId`, `vapidKey`, `pushSecret` (`pid`, `vk`, `ps`), all-or-none, add the keys to `FIELDS` for duplicate checks, drop push fields when partial or malformed, add no new error codes.
    - Write `connect-payload-push.property.test.ts` for **Property 1: Connect payload round-trip** (with and without push fields, unknown keys ignored).
    - Write unit tests: one or two fields drop push fields, malformed field drops them, duplicate `pid` rejected, old payload parses as before.
    - Run `pnpm --filter @trick-or-trust/guard test` and `typecheck`.
    - **Property 1: Connect payload round-trip**
    - **Validates: Requirements 2.2, 2.3, 2.5**
    - _Requirements: 2.2, 2.3, 2.5_

  - [x] 2.2 Implement the push box and subscription parser
    - Read requirements.md and design.md first.
    - Create `packages/guard/src/wire/push-box.ts` with `encryptPushBox`, `decryptPushBox` (never throws) and `parsePushSubscription`, using Web Crypto AES-GCM with the offer id as AAD. Export through the existing `wire` entry.
    - Write `push-box.property.test.ts` for **Property 2: Push box round-trip and authenticity** and **Property 3: Subscription parsing accepts only well-formed values**.
    - Write unit tests for `none`, https-only endpoint, length limits, short and non-base64url boxes.
    - Run the guard tests and typecheck.
    - **Property 2: Push box round-trip and authenticity**
    - **Property 3: Subscription parsing accepts only well-formed values**
    - **Validates: Requirements 3.3, 4.2, 4.3, 4.4**
    - _Requirements: 3.3, 4.2, 4.3, 4.4_

- [x] 3. Guard push config and file names
  - [x] 3.1 Add `VAPID_FILE`, `PUSH_SUBSCRIPTION_FILE` and `readPushConfig`
    - Read requirements.md and design.md first.
    - Create `packages/guard/src/push-config.ts`: export the two file-name constants next to `BINDING_FILE`, and `readPushConfig(fs, storeDir)` returning `{ subscription, vapid } | undefined` (invalid or missing file gives `undefined`).
    - Export from the Guard index.
    - Write unit tests: valid files, missing file, corrupt JSON, invalid subscription.
    - Run the guard tests and typecheck.
    - _Requirements: 5.3, 8.2_

- [x] 4. Guard push alert and sender
  - [x] 4.1 Implement the alert helpers
    - Read requirements.md and design.md first.
    - Create `packages/guard/src/push-alert.ts` with `ALERT_TEXT`, `PushResult`, `PushSender`, `buildPushPayload`, `pushTtl`, `chooseTelegram`, and the `PUSH_TIMEOUT_MS` constant (5000).
    - Write `push-alert.property.test.ts` for **Property 6: Push content is fixed and bounded** (payload is exactly `{ url }`, no purpose, amount or counterparty text, TTL equals `max(0, floor(window))`).
    - Write unit tests for `chooseTelegram` for each result.
    - Run the guard tests and typecheck.
    - **Property 6: Push content is fixed and bounded**
    - **Validates: Requirements 5.1, 5.6**
    - _Requirements: 5.1, 5.2, 5.4, 5.5, 5.6_

  - [x] 4.2 Implement the production Web Push sender
    - Read requirements.md and design.md first.
    - Create `packages/guard/src/web-push-sender.ts` with `createWebPushSender()` wrapping `webpush.sendNotification` with TTL, urgency `high` and a timeout. Map 404 and 410 to `gone`, 2xx to `sent`, everything else and any throw to `failed`. Drop the error object and log nothing from it.
    - Write unit tests with `web-push` mocked: each status mapping, throw, no endpoint or key in any output.
    - Export from the Guard index. Run the guard tests and typecheck.
    - _Requirements: 5.1, 5.4, 5.5, 8.1_

- [x] 5. Guard approval flow and history line
  - [x] 5.1 Add the push step to `publish`
    - Read requirements.md and design.md first.
    - Edit `packages/guard/src/owner-approval.ts`: add the optional `push` dependency (`sender`, `config`, `forget`) to `OwnerDeps` and `GuardDeps`. In `publish`, after the link and Approval_Window are known, send the push inside `within(clock, PUSH_TIMEOUT_MS, ...)`. On `sent` skip the Telegram approval. On `gone` send Telegram approval, the Fallback_Notice once, then call `forget()` (failures of the notice and the delete are ignored). On `failed` send Telegram approval only. If the Telegram approval fails after a failed push, deny with the same code as today. Without `push`, behaviour is unchanged.
    - Write `owner-approval-push.property.test.ts` for **Property 5: Telegram versus push decision**, including the later approval after a delete.
    - Write unit tests: no subscription gives the old flow, `gone`, `failed`, timeout, notice failure ignored.
    - Run the guard tests and typecheck.
    - **Property 5: Telegram versus push decision**
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.7, 5.10**
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.7, 5.10, 9.3_

  - [x] 5.2 Add the decision history line
    - Read requirements.md and design.md first.
    - Edit `packages/guard/src/notifier.ts`: add `buildHistoryText(decision, purpose)` (purpose through the existing `escapeHidden(stripControls())`) and `sendHistory(net, msg)`. In `askOwner` call it after the Decision is known, awaited inside `within(clock, 3000)` before `askOwner` returns, with errors and timeout swallowed; it delays the result by at most 3 s.
    - Write unit tests: one line per Decision (approved, denied, no answer), failure leaves the Decision unchanged, a slow send is capped at 3 s.
    - Run the guard tests and typecheck.
    - _Requirements: 6.1, 6.2, 6.3_

- [x] 6. Guard production wiring
  - [x] 6.1 Add `createPushDeps` and wire the Guard hook
    - Read requirements.md and design.md first.
    - Create `packages/guard/src/push-deps.ts` with `createPushDeps(fs, storeDir)` returning `{ sender, config, forget }` (forget removes `push-subscription.json`). Export from the Guard index.
    - Edit `packages/guard/src/bin/guard.ts` to pass `push: createPushDeps(fs, storeDir)` into the deps for `runGuard`.
    - Write unit tests: the deps built by the bin contain a `push` field, `forget` deletes only the subscription file.
    - Run the guard tests and typecheck, then `pnpm --filter @trick-or-trust/guard build`.
    - _Requirements: 5.8, 8.2_

- [x] 7. Pay package
  - [x] 7.1 Implement the agent push store
    - Read requirements.md and design.md first. Build seal then guard first.
    - Create `packages/pay/src/push-store.ts`: `ensureVapidKeys(fs, storeDir, generate)` (create with mode 0o600 or reuse unchanged, an invalid file is never overwritten) and `storePushSubscription` (atomic replace, 0o600), using the file-name constants from the Guard.
    - Write `push-store.property.test.ts` for **Property 4: Subscription store keeps the last valid one**, including byte-identical reuse and mode 0o600.
    - Write unit tests: invalid VAPID file is kept and reported.
    - Run `pnpm --filter @trick-or-trust/pay test` and `typecheck`.
    - **Property 4: Subscription store keeps the last valid one**
    - **Validates: Requirements 1.1, 1.2, 4.2, 4.3, 4.4, 4.5, 8.2**
    - _Requirements: 1.1, 1.2, 4.2, 4.5, 8.2_

  - [x] 7.2 Add push to `ttt-pay connect`
    - Read requirements.md and design.md first.
    - Create `packages/pay/src/cli/connect-push.ts` with `preparePush` (VAPID keys, 32-byte Push_Secret and pairing code kept in memory, post the third offer) and `receivePush` (poll to the mandate deadline, decrypt, parse, store). Edit `packages/pay/src/cli/connect.ts` to add the three fields to the payload when `preparePush` succeeded and to call `receivePush` after the mandate is stored. Add the `alertsTelegram` message. Push failures never change binding or mandate outcomes, messages or exit codes.
    - Write `connect-push.property.test.ts` for **Property 8: No secret leaves in output**.
    - Write unit tests: third offer posted after the first two with its own 43-character code, Relay refusal omits the fields and prints the Telegram line, `none`, timeout, bad box, invalid subscription keep the earlier one, Push_Secret never written to the store directory.
    - Run the pay tests and typecheck.
    - **Property 8: No secret leaves in output**
    - **Validates: Requirements 3.7, 8.1**
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 2.1, 2.2, 2.4, 4.1, 4.2, 4.3, 4.4, 4.5, 8.1_

  - [x] 7.3 Wire the push sender into `ttt-pay serve`
    - Read requirements.md and design.md first.
    - Edit `packages/pay/src/cli/serve.ts` and `PayDeps` to pass `push: createPushDeps(fs, storeDir)` into the deps used by `askOwner`. Leave `productionDeps` in `common.ts` alone.
    - Write a unit test: the deps built by `runServe` contain a `push` field.
    - Run the pay tests and typecheck.
    - _Requirements: 5.9_

- [x] 8. Wallet
  - [x] 8.1 Implement the Wallet alert flow
    - Read requirements.md and design.md first. Build seal then guard first.
    - Create `apps/wallet/src/flows/connect-push.ts` with `turnOnAlerts()` and `subscribeAndSend(offer, deps)` using injected `NotificationPort` and `PushPort`. Subscribe with the payload key, encrypt with `encryptPushBox`, post to the push offer through the host-guarded fetch. Denied permission or a subscribe error posts an encrypted `none`. Every failure is swallowed.
    - Add optional `push?: { id; vapidKey; secret }` to `ConnectOffer`, filled by `prepareConnectOffer` from the payload, with no change to its existing fields and checks.
    - Write unit tests: granted, denied, subscribe error, POST failure, old payload has no alert steps, the Push_Secret appears in no URL, header or body.
    - Run `pnpm --filter @trick-or-trust/wallet test` and `typecheck`.
    - _Requirements: 2.3, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7_

  - [x] 8.2 Keep the binding when the binding post is unreachable
    - Read requirements.md and design.md first.
    - Edit `deliverConnect` in `apps/wallet/src/flows/connect.ts`: delete the stored binding after a failed post only when the failure kind is not `unreachable`. A status other than 202 and `host_not_allowed` still delete. Error codes and `bindingDelivered: false` do not change.
    - Update `connect.deliver.property.test.ts` Property 18: a bad status leaves no binding, a thrown fetch gives `binding_unreachable` and exactly one stored binding. Rename its title to say the binding is removed only on a rejected status.
    - Add to `connect.deliver.test.ts` one example: a thrown fetch gives `binding_unreachable` and one stored binding.
    - Run the wallet tests and typecheck.
    - _Requirements: 10.1, 10.2, 10.3, 10.4_

  - [x] 8.3 Add "Turn on alerts" to the Connect screen
    - Read requirements.md and design.md first.
    - Edit `apps/wallet/src/ui/screens/Connect.tsx` and `connectUi` text: show a "Turn on alerts" button above the Connect button while `offer.push` is set and permission is not granted. Tapping requests permission. After `deliverConnect` resolves with the binding delivered, call `subscribeAndSend` inside a try/catch that never changes the outcome.
    - Write `Connect.test.tsx` cases: button shown only with push fields and permission not granted, tap requests permission, connect completes after denied, subscribe error and POST failure, existing 404/409/500 cases unchanged.
    - Run the wallet tests and typecheck.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_

  - [x] 8.4 Add the push service worker script
    - Read requirements.md and design.md first.
    - Create `apps/wallet/public/push-sw.js` (plain JS, no imports): `safeTarget(raw, origin)`, a `push` handler showing only `ALERT_TEXT` with the safe URL in data (malformed JSON gives the root URL), and a `notificationclick` handler that focuses an existing Wallet client or opens the URL. Expose `safeTarget` through a guarded `module.exports`.
    - Write `apps/wallet/src/pwa/push-sw.property.test.ts` for **Property 7: Service worker never trusts push data**.
    - Write unit tests for the push and click handlers with a fake worker scope.
    - Run the wallet tests and typecheck.
    - **Property 7: Service worker never trusts push data**
    - **Validates: Requirements 7.4, 7.5**
    - _Requirements: 7.2, 7.3, 7.4, 7.5_

  - [x] 8.5 Configure the PWA plugin and the dev service worker
    - Read requirements.md and design.md first.
    - Edit `apps/wallet/vite.config.ts`: add `devOptions: { enabled: true, type: 'classic' }` and `importScripts: ['push-sw.js']` inside the existing `workbox` options. Keep `runtimeCaching: []` and leave `suppressWarnings` off.
    - Add `dev-dist/` to `.gitignore` and to the lint ignore list if one exists.
    - Check the dev CSP policy allows `worker-src 'self'`, and adjust only if it does not.
    - Write a config test that reads the resolved PWA options and checks `devOptions.enabled` is true and `importScripts` contains `push-sw.js`. Add a check that a production build's `sw.js` contains the `importScripts` call.
    - Run the wallet tests, typecheck and `pnpm --filter @trick-or-trust/wallet build`.
    - _Requirements: 7.1, 7.6, 7.7_

- [x] 9. Docs
  - [x] 9.1 Add the wallet-push note to `docs/kiro-usage.md`
    - Read requirements.md and design.md first.
    - Add a short section: the spec workflow used for `wallet-push`, property-based tests (Properties 1 to 8), and the pinned `web-push` 3.6.7 dependency.
    - Do not describe features that do not exist.
    - _Requirements: 9.2_

- [x] 10. Final verification
  - [x] 10.1 Run every package's tests and typecheck
    - Read requirements.md and design.md first.
    - Run one package at a time: `pnpm --filter @trick-or-trust/seal build`, then `pnpm --filter @trick-or-trust/guard test`, `typecheck` and `build`, then the same for pay, then the wallet (test and typecheck only; skip the wallet build, it rejects the localhost .env.local by design). Also run the tests of any other package or app that has them, one at a time.
    - Fix any failure caused by this feature. Report any failure that was already present before it.
    - Do not commit.
    - _Requirements: 9.2_

## Notes

- No task is optional. Tests are written together with the code they test.
- Each property from the design is its own test. The design has eight properties.
- Requirement 9.1 (unchanged files) is checked by the user with `git diff`, not by a test.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["2.2"] },
    { "id": 3, "tasks": ["3.1"] },
    { "id": 4, "tasks": ["4.1"] },
    { "id": 5, "tasks": ["4.2"] },
    { "id": 6, "tasks": ["5.1"] },
    { "id": 7, "tasks": ["5.2"] },
    { "id": 8, "tasks": ["6.1"] },
    { "id": 9, "tasks": ["7.1"] },
    { "id": 10, "tasks": ["7.2"] },
    { "id": 11, "tasks": ["7.3"] },
    { "id": 12, "tasks": ["8.1", "8.4", "8.5"] },
    { "id": 13, "tasks": ["8.2"] },
    { "id": 14, "tasks": ["8.3"] },
    { "id": 15, "tasks": ["9.1"] },
    { "id": 16, "tasks": ["10.1"] }
  ]
}
```
