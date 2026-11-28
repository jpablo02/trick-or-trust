# Implementation Plan: agent-payments

## Overview

This plan builds the agent side of x402 payments on Base Sepolia (testnet only): payment limits in the Seal, a new packages/pay MCP server and CLI, small behavior-neutral Guard changes, and the Wallet screens. The probe tool comes first so the Owner can run the live probe while everything that does not depend on it is built.

Run tests with package scripts only, for example `pnpm --filter @trick-or-trust/seal test -- --run`, `pnpm --filter @trick-or-trust/guard test -- --run`, `pnpm --filter @trick-or-trust/pay test -- --run` and `pnpm --filter @trick-or-trust/wallet test -- --run`. Never use `npx`. All tasks are required. Testnet only: Base Sepolia `eip155:84532`, test USDC. No private key in any output, log or test fixture; test keys are generated at run time and never printed. Do not touch `apps/registry`, `apps/relay` or `packages/guard/hooks/crew-hooks.json`.

## Gate P (the live probe)

The Owner runs the live probe of Kiro Crew and Kiro IDE (task 1.5) and records the results in the table of the design document. Until the Owner says the probe is recorded, **no task marked BLOCKED may be started**, and no task may assume the server name `ttt-pay`, the MCP tool title, the tool timeout or the Telegram-turn behavior beyond what the code and the design state as a default. Everything else can be built meanwhile.

## Order

- Task 1 comes first so the Owner can run the probe while tasks 2 to 6 are built.
- Tasks 2 (Seal) and 3 (Guard) do not depend on each other. Task 4 (pay package) needs 2 and 3. Task 5 needs 4. Task 6 (Wallet) needs 2, 3.6 and 3.7.
- Tasks 7 and 9 are BLOCKED by Gate P. Task 8 is split: 8.1 to 8.3 can run now, 8.4 is BLOCKED.

## Tasks

- [x] 1. Probe tool and instructions (first, so the Owner can run the probe in parallel)
  - [x] 1.1 Scaffold `tools/mcp-probe`
    - Private workspace package `@trick-or-trust/mcp-probe` under `tools/*`, plain TypeScript, ESM, Node 22
    - Exact pins only: `@modelcontextprotocol/sdk` 1.32.2 (published 2026-10-23), `zod` (newest 4.x published at least 7 days ago, verify on the registry first), `typescript` 7.0.2, `@types/node` 22.20.5, `vitest` 5.1.1; `tsconfig` and scripts like `tools/x402-spike`
    - Run `pnpm install` and commit `pnpm-lock.yaml` changes
    - _Requirements: 1.8, 1.9_
  - [x] 1.2 Probe MCP server
    - `src/server.ts`: stdio MCP server whose name is `ttt-pay` by default and can be overridden with `--name <value>`; tools `probe_sleep(seconds: integer 0..400)` that returns `slept <n>` after the delay, and `probe_url(url: string)` that returns at once and echoes only the length of the URL
    - Tests with the SDK in-memory transport: both tools answer, `--name` changes the server name, an invalid `seconds` is rejected
    - _Requirements: 13.3_
  - [x] 1.3 Probe hook command
    - `src/hook-dump.ts`: reads the hook JSON on standard input, appends one JSON line `{at, event, stdin}` to `<temp>/ttt-probe/hook-<label>.jsonl` (label from the first argument, letters, digits and dashes only), prints nothing, exits 0; `event` is read from `KIROCREW_HOOK_EVENT`
    - The command line to register must be plain: `node "<path>/tools/mcp-probe/dist/hook-dump.js" <label>` (Crew's shell deny list rejects `&`, `|`, `;`, `<`, `>`, `^`, `%`, backticks and `$(`)
    - Tests: writes exactly one line per call, rejects a label with other characters (exit 0 anyway, writes nothing), never throws on empty or invalid input
    - _Requirements: 13.3_
  - [x] 1.4 Step-by-step probe instructions
    - `tools/mcp-probe/PROBE.md` and `tools/mcp-probe/probe-hooks.template.json` (five exit-0 PreToolUse hooks with matchers `*`, `ttt-pay`, `@ttt-pay`, `ttt-pay*` and `*trick-or-trust*`, each with its own label, `{{PROBE_ROOT}}` placeholder)
    - Steps for Crew: quit Crew completely before editing `~/.kiro/crew/hooks.json` or import the file on the Hooks page; register the probe server; call `probe_url` with a URL containing `trick-or-trust`; read the five `.jsonl` files and note which hooks fired, the `tool_name` (title) and any other tool fields; call `probe_sleep` with 30, 55, 65, 125 and 305 seconds and note the largest that returns; check the approval prompt in approval mode `auto` and in a mode that asks; send the same request from the Telegram channel and note whether the hooks fire
    - Steps for the IDE: add the server to `.kiro/settings/mcp.json`, repeat the sleep calls, note the largest that returns
    - A results table to paste into the design document (the same rows as the design table) and a cleanup step (delete the probe hooks and the probe server)
    - _Requirements: 13.3_
  - [x] 1.5 OWNER ACTION: run the probe and record the results
    - Kiro does not run this task. The Owner builds `tools/mcp-probe`, follows `PROBE.md`, fills the table in the design document with the date, and tells Kiro "probe recorded"
    - This opens Gate P
    - _Requirements: 13.3_

- [x] 2. Seal: payment limits (no probe dependency)
  - [x] 2.1 Preservation baseline before any change
    - Copy the current `authorize` into a test-only oracle (`packages/seal/src/legacy-limits.oracle.ts`, used only by tests); write preservation property tests that compare `authorize`, `issueMandate` and `verifyMandate` on non-payment inputs with the oracle and the existing behavior; run them green on the unchanged code
    - **Property 10: Preservation**
    - **Validates: Requirements 5.1, 5.2, 5.3, 18.3**
  - [x] 2.2 Types, constants and failure reasons
    - `types.ts`: `PAYMENT_ACTION`, `PAYMENT_NETWORK`, `PAYMENT_ASSET`, `MAX_PAYMENT_UNITS`, `SPEND_WINDOW_MS`, `ActionMandateLimits`, `PaymentMandateLimits`, `MandateLimits` union, `PaymentRequest`, `AnyActionRequest`, and the five new failure reasons; fix compile errors in the Seal and update any test that lists `FAILURE_REASONS`
    - _Requirements: 2.1, 3.12_
  - [x] 2.3 Pure helpers in `payment.ts`
    - `isPaymentLimits`, `validateMandateLimits`, `canonicalOrigin`, `spentInWindow`, `checkDailyLimit` (BigInt inside), `parseUsdc`, `formatUsdc`; no Node-only API, no clock, no I/O
    - Unit tests with fixed cases (boundaries, `0.000001`, `1000`, bad inputs)
    - _Requirements: 2.2, 2.3, 2.4, 2.11, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6_
  - [x] 2.4 Property tests for the helpers
    - **Property 2: Daily limit exactness** (`checkDailyLimit` equals exact arithmetic for all non-negative safe integers)
    - **Property 7 (helpers): Total and fail closed** (no helper ever throws, for any value)
    - **Property 8 (amounts): Round trip** (`parseUsdc(formatUsdc(n)) === n`)
    - **Property 11: Canonical origin** (idempotent, ignores path, default port and case, rejects user information and non-http schemes)
    - **Property 12: Rolling window** (equals a reference sum, counts future entries, ignores other mandate ids, order-independent)
    - **Validates: Requirements 2.11, 4.1 to 4.6, 14.3, 15.8, 18.1, 18.2**
  - [x] 2.5 `issueMandate` and `verifyMandate` for payment mandates
    - Issue records an explicit allow-list of fields per kind; payment mandates have no `maxDurationMinutes`; non-payment mandates keep today's rules; payment counterparty must be a canonical origin; `verifyMandate` keeps its failure order
    - **Property 8 (mandates): Round trip** (issue then verify returns the same payment limits)
    - **Property 9: Shape exclusivity** (payment mandate with `maxDurationMinutes`, or non-payment mandate with a payment field, is rejected on issue and on verify)
    - **Validates: Requirements 2.3 to 2.11, 18.2**
  - [x] 2.6 `authorize` for payments
    - Dispatch on `limits.action`; non-payment path untouched; payment order: `invalid_input`, `action_not_allowed`, `counterparty_not_allowed`, `network_not_allowed`, `asset_not_allowed`, `payer_not_allowed`, `amount_exceeded`, `outside_date_range`
    - **Property 1: Per-payment limit**
    - **Property 3: Allow-list** (any other network or asset is always rejected)
    - **Property 4: Payer binding**
    - **Property 5: Date window**
    - **Property 6: Counterparty and expiry** (also covers expired and revoked payment mandates through `verifyMandate` and `verifyChain`)
    - **Property 7: Total and fail closed** (`authorize` never throws and never accepts a malformed request)
    - **Validates: Requirements 3.1 to 3.11, 18.1, 18.2**
  - [x] 2.7 `verifyChain` with payment requests
    - Change only the argument type to `AnyActionRequest`; add chain tests with a payment mandate (valid, over limit, wrong counterparty, revoked); re-run the preservation properties of 2.1 and the existing chain tests unchanged
    - _Requirements: 5.1, 5.3_
  - [x] 2.8 Exports and browser compatibility
    - Export the new API from `index.ts`; extend the browser bundle and no-Node tests to cover `payment.ts`
    - _Requirements: 2.1, 4.1_
  - [x] 2.9 Checkpoint: `pnpm --filter @trick-or-trust/seal test -- --run`, `typecheck` and `build` pass; ask the user if questions arise

- [x] 3. Guard: additive, behavior-neutral changes (no probe dependency)
  - [x] 3.1 Baseline and log byte-equality test
    - Run the full Guard suite green; add a property test that a Guard decision's log line is byte-equal to the current format, written before the change
    - **Property 26: Guard log unchanged**
    - **Validates: Requirements 5.5, 11.10**
  - [x] 3.2 Move the owner flow to `owner-approval.ts`
    - Move `makeChallenge`, `publish`, `awaitResponse`, `verifyAnswer` and `verifyDecline` unchanged into `askOwner(deps, config, binding, {purpose, deadlineAt})`; `guard.ts` calls it; no change in behavior, codes, timing or logs
    - The whole Guard suite, including e2e, passes unchanged; if any test needs to change, stop and use the fallback in the design (copy the code into `packages/pay`)
    - _Requirements: 5.5, 7.11, 11.1, 11.4_
  - [x] 3.3 Exports, store files and config names
    - Add the exports listed in the design to `index.ts`; add `pay-key.json`, `mandates.json`, `payment-spend.json` and the lock file name to `STORE_FILES`; add `TTT_PAY_APPROVAL_SECONDS` and `TTT_PAY_TOOL_TIMEOUT_SECONDS` to the known variable names; update the tests that pin these lists
    - Confirm the Guard path check and mention check deny calls that reach or name the new files (tests)
    - _Requirements: 6.9, 6.11, 7.11_
  - [x] 3.4 Optional `detail` in the decision log
    - `DecisionLogEntry.detail` (flat record of short strings and numbers) written only when present; redaction applies to values
    - _Requirements: 11.10, 19.7_
  - [x] 3.5 Deny mapping for the new reasons
    - `denyCodeForSealFailure` maps the five new failure reasons to `response_rejected`; existing mappings unchanged (property over the old reasons)
    - _Requirements: 5.4_
  - [x] 3.6 `wire/payment-purpose.ts`
    - `buildPaymentPurpose`, `parsePaymentPurpose` as in the design (grammar `ttt-pay/1 s= p= a= t= n= r=`, at most 256 characters, never shortens a field, strict total parser); export from `@trick-or-trust/guard/wire`; browser-safe (no Node imports; extend the existing wire browser test)
    - **Property 18: Purpose from facts only**
    - **Validates: Requirements 11.2, 11.3, 15.1, 15.2**
  - [x] 3.7 `wire/mandate-payload.ts`
    - `encodeMandatePayload` and `decodeMandatePayload` for `trickortrust://mandate?v=1&did=&relay=&id=&payer=`; total decoder; property test: round trip, any malformed text returns an error and never throws
    - _Requirements: 8.2_
  - [x] 3.8 Checkpoint: `pnpm --filter @trick-or-trust/guard test -- --run`, `typecheck` and `build` pass; ask the user if questions arise

- [x] 4. Pay package core (needs tasks 2 and 3)
  - [x] 4.1 Scaffold `packages/pay`
    - Package `@trick-or-trust/pay`, bin `ttt-pay`, exact pins (`@x402/core`, `@x402/evm`, `@x402/fetch` 2.31.0, `viem` 2.58.0, `@modelcontextprotocol/sdk` 1.32.2, `zod` as in 1.1, workspace Seal and Guard, dev tools as the Guard); record a reason for any version newer than 7 days
    - A steering test that reads `.kiro/steering/*.md` and checks the testnet rule, the pins, the supply-chain rule, the theme rules and `structure.md`; a test that every `package.json` of this spec has exact versions only
    - **Validates: Requirements 1.1 to 1.9**
  - [x] 4.2 Dependencies and configuration
    - `deps.ts` (`PayFs` adds `createExclusive` and `remove`), Node adapter, `config.ts` with the two tiers and the deadline `min(290, TTT_PAY_TOOL_TIMEOUT_SECONDS - 10, TTT_PAY_APPROVAL_SECONDS)` with the default tool timeout of 305 seconds (measured by the probe of 2026-11-26); `ask` denied with `time_budget` under 20 seconds and with `config_missing` when owner settings are absent
    - _Requirements: 7.9, 11.7, 19.5_
  - [x] 4.3 Errors, URL and requirement parsing
    - `errors.ts` (fixed messages with the retry hint), `url.ts` (`validatePayUrl`), `requirement.ts` (strict amount `1..1000000000`, scheme, network, asset, payTo)
    - **Property 22: URL validation**
    - **Validates: Requirements 7.2, 7.3, 7.7, 9.3, 9.4**
  - [x] 4.4 Selection and decision
    - `select.ts` and `decide.ts` as in the design
    - **Property 13: Decision**
    - **Property 14: Selection**
    - **Validates: Requirements 8.13, 8.14, 9.3 to 9.9, 9.11**
  - [x] 4.5 Response handling and guarded fetch
    - `response.ts` (`sanitizeBody`: control characters removed, hidden format characters escaped, bound (16000 characters for a settled paid result, 2000 for unpaid and rejected text, banner counted in both), banner, non-text returns type and size) and `fetch.ts` (GET only, `redirect: 'manual'`, 64 KiB cap also on the 402 body, 20 second timeout, no header returned except the parsed settlement)
    - **Property 21: Untrusted body**
    - **Validates: Requirements 7.4, 7.6, 12.1 to 12.5**
  - [x] 4.6 Spend ledger
    - `ledger.ts`: parse and serialize (pure), locked read-decide-write (exclusive-create lock, 50 ms retry for 5 s, stale after 30 s, in-process mutex), 1000 entries and 128 KiB bounds, `ledger_full`, atomic write, mode 0600
    - **Property 15: Ledger under concurrency**
    - **Property 16 (ledger): Damaged state never resets**
    - **Validates: Requirements 10.1 to 10.8**
  - [x] 4.7 Mandate store and stored-mandate verification
    - `mandate-store.ts` (bounds 16 mandates and 64 KiB) and `mandates.ts` (verify every stored mandate at decision time with `verifyMandate`, the revocation list, and the links to the binding and the payer; a failing mandate is dropped)
    - **Property 16 (stores): Damaged state never resets**
    - **Validates: Requirements 8.6, 8.7, 8.11, 8.12, 8.15, 9.5, 16.1, 16.2**
  - [x] 4.8 Pay key and lazy signer
    - `pay-key.ts` (V1 and V2 parse and print, address check at load, `readPayKeyPublic`) and `signer.ts` (decrypt per signature, drop in `finally`)
    - **Property 20 (signer): No secret in any output** (errors and logs from failing decrypt contain no key)
    - **Validates: Requirements 6.2 to 6.4, 6.7, 6.8**
  - [x] 4.9 Owner approval path
    - `approval.ts`: cooldown and burst check with the payment hash, `askOwner`, denial recording with the Guard's `COOLDOWN_CODES`, single-use approval, ledger entry after approval, decision log entry
    - **Property 17: Approval is single-use and limit-neutral**
    - **Property 19: Owner flow reuse** (same verdict as the Guard flow for the same answers)
    - **Validates: Requirements 9.12, 10.7, 11.1 to 11.10**
  - [x] 4.10 Owner notification of paid-inside-mandate payments
    - `notify.ts`: `buildPaidNotice` (fixed template from the five facts, amounts through `formatUsdc`) and a non-blocking send through the Guard notifier; the outcome is logged as `notified`, `notify_failed` or `notify_skipped`; sent only for settled `allow` payments
    - **Property 27: Paid notice from facts only**
    - **Property 28: Notification never changes the payment**
    - **Validates: Requirements 20.1 to 20.7**
  - [x] 4.11 Payment orchestration
    - `pay-tool.ts`: `x402Client` with only the Base Sepolia exact scheme, `spendControls: { maxAmountPerPayment: '$1000' }`, `onBeforePaymentCreation` that never throws and aborts on any error, the whole payment inside the deadline; integration tests with a stub scheme that records whether `signTypedData` ran (never on deny, once on allow or approved ask), a fake seller returning a 402 with several requirements, a different network, a different asset, a changed amount, and an injection text in the body
    - _Requirements: 7.5, 9.1, 9.2, 9.10_
  - [x] 4.12 MCP server
    - `server.ts`: exactly one tool `pay_x402` with a zod input `{url}`, result and error shapes of the design; tests with the SDK in-memory transport (list tools returns one tool, success, error with `isError`, no secret in any message)
    - _Requirements: 7.1, 7.6, 7.7, 7.8_
  - [x] 4.13 Checkpoint: `pnpm --filter @trick-or-trust/pay test -- --run`, `typecheck` and `build` pass; ask the user if questions arise

- [x] 5. `ttt-pay` commands (needs task 4)
  - [x] 5.1 `ttt-pay keygen`
    - Refuse inside a Git work tree; existing key prints its address and exits 0 untouched; V2 with DPAPI, `hardenStore` and `verifyStore` on Windows, V1 with modes 0700 and 0600 elsewhere; prints the address, a fixed line and the faucet hint; failures print fixed text with a short cause code only
    - **Property 20: No secret in any output** (generated keys; scan stdout, stderr, files other than the key file, logs and errors for hex, `0x` hex, base64, base64url and JSON-escaped forms)
    - **Validates: Requirements 6.1 to 6.7, 18.5**
  - [x] 5.2 `ttt-pay mandate receive`
    - Post the offer with the existing binding endpoint, show the QR and the `trickortrust://mandate?` text, poll every 2 seconds for 300 seconds with `X-Pairing-Code`, run the receive checks, print the summary, store
    - _Requirements: 8.1, 8.2, 8.3, 8.6, 8.7, 8.8_
  - [x] 5.3 `ttt-pay mandate import`
    - Same checks from a file or standard input; messages name the failed check and contain no credential text
    - _Requirements: 8.8, 8.9_
  - [x] 5.4 CLI wiring and status
    - `bin/ttt-pay.ts` dispatch (`serve`, `keygen`, `mandate receive`, `mandate import`); `ttt-agent status` reports the Payer_Address and protection level through `readPayKeyPublic` without printing the key
    - _Requirements: 6.10, 7.10_
  - [x] 5.5 Doctor checks that do not depend on the probe
    - New checks for the Pay_Key (present, protection level), the Mandate_Store (count, valid) and the ledger (readable), with Safe_Detail output only
    - _Requirements: 6.10, 17.5_
  - [x] 5.6 Checkpoint: pay, guard and doctor tests, `typecheck` and `build` pass; ask the user if questions arise

- [x] 6. Wallet (needs tasks 2, 3.6 and 3.7)
  - [x] 6.1 Scan input
    - `ui/scan-input.ts`: new kinds `mandate` and `mandate_invalid`
    - _Requirements: 8.4_
  - [x] 6.2 Mandate form model and confirmations
    - `flows/mandate.ts` and `store/types.ts`: union form, `validateMandateForm` through `validateMandateLimits`, new confirmations; fix compile errors in the screens
    - **Property 24: Wallet confirmations**
    - **Validates: Requirements 14.1, 14.2, 14.4, 14.7, 14.8**
  - [x] 6.3 Mandate delivery flow
    - `flows/mandate-offer.ts`: `prepareMandateOffer` (allowed host, agent bound by this Wallet), `deliverMandate` (validate, confirm, unlock `['mandate']`, issue, store, `POST /v1/bindings/:id/credential`, delete on anything but 202)
    - **Property 25: Mandate delivery rollback**
    - **Validates: Requirements 8.4, 8.5**
  - [x] 6.4 Mandate form screen
    - `MandateForm.tsx`: payment fields (USDC text converted with `parseUsdc`, both forms shown, payer in full, fixed network and asset text, canonical origin shown for the counterparty), per-field confirmation that clears on edit, no `maxDurationMinutes` for payments
    - _Requirements: 14.1 to 14.6_
  - [x] 6.5 Payment approval screen
    - `PaymentSummary.tsx` inside `GuardApproval.tsx` when `parsePaymentPurpose` succeeds: store, amount in USDC and base units, asset, network, payTo in full, reason, the "one payment, no limit raised" sentence, approval disabled for another network or asset; all existing protections stay; component tests including the disabled state and the absence of any agent text
    - _Requirements: 15.1 to 15.7_
  - [x] 6.6 Copy mandate action
    - A "Copy mandate" action for a stored mandate (fallback for `ttt-pay mandate import`)
    - _Requirements: 8.10_
  - [x] 6.7 Copy and theme
    - Short, playful English copy in `ui/messages.ts`; any art follows the theme rules (Frankenstein lab, own ghost guide, never Kiro's ghost, never the Universal monster look)
    - _Requirements: 15.9_
  - [x] 6.8 Checkpoint: `pnpm --filter @trick-or-trust/wallet test -- --run`, `typecheck` and `build` pass; ask the user if questions arise

- [x] 7. BLOCKED by Gate P: hooks, Agent_Spec, timeouts and Doctor hook checks
  - [x] 7.1 Gate P recorded 2026-11-26: apply the probe results to the design
    - Read the recorded table; if the server name `ttt-pay`, the title content or the matcher behavior differ from the design, revise the design (server name, checker rule) and ask the user to approve before going on; set the measured tool timeout and decide whether the `pending` fallback is needed
    - _Requirements: 13.1, 13.3_
  - [x] 7.2 BLOCKED (Gate P): hooks checker and Agent_Spec
    - Rule in `hooks-check/validate.ts` that the title `@<server>/pay_x402` of a server running the Pay_Server is not matched by any Guard matcher (glob against the tool title, as measured by the probe); `agents/trick-or-trust.json` declares `ttt-pay` without `autoApprove` and with empty `allowedTools`; the six shipped matchers stay as they are (test)
    - **Property 23: Hook checker**
    - **Validates: Requirements 13.1, 13.2, 13.4 to 13.7**
  - [x] 7.3 BLOCKED (Gate P): default tool timeout and deadline
    - Set the default of `TTT_PAY_TOOL_TIMEOUT_SECONDS` to the measured value; test the deadline function at the boundaries; if the probe shows a timeout under about 40 seconds, implement the `pending` result of the design and its tests, otherwise record that it is not needed
    - _Requirements: 11.7_
  - [x] 7.4 BLOCKED (Gate P): Doctor hook and registration checks
    - Doctor checks that `ttt-pay` is registered, that no Guard matcher matches it, and that the six Guard hooks are intact
    - _Requirements: 13.6, 17.5_

- [x] 8. Documentation
  - [x] 8.1 `packages/pay/README.md`
    - Setup (`ttt-pay keygen`, fund the address with test USDC at the Circle faucet on Base Sepolia, `ttt-pay mandate receive`), settings, the tool, its limits, the Telegram notice, how to copy a revocation list into `TTT_GUARD_REVOCATIONS`
    - _Requirements: 16.4, 17.4_
  - [x] 8.2 `docs/threat-model.md`: section "Agent payments"
    - All items of Requirement 17.1 plus the notice and the stale-lock race; residual risks and what each layer does not protect; statements that depend on the probe are marked "to confirm after the probe"
    - _Requirements: 16.3, 16.4, 17.1, 17.2_
  - [x] 8.3 `docs/kiro-usage.md`
    - Steering, this spec, the probe-based hook design, MCP (the first server of the project, a future Kiro Power), Crew, property-based testing
    - _Requirements: 17.3_
  - [x] 8.4 BLOCKED (Gate P): finalize probe-dependent text
    - Record the dated probe result in the threat model, fix the registration steps in the README for Crew and the IDE, and remove the "to confirm" marks
    - _Requirements: 13.3, 17.1_

- [x] 9. Live run on Base Sepolia (Gate P is open since 2026-11-26; 9.1 done 2026-11-26; 9.2 done 2026-11-27)
  - [x] 9.1 Opt-in live tests (`TTT_LIVE=1`): code in `packages/pay/src/live.test.ts`, skipped by default. Run live on 2026-11-26 against Base Sepolia: 8/8 passed, with two real 0.01 USDC settlements (0x57b2eba792bb... and 0x82a0d1eb08ef...)
    - Pay the `tools/x402-spike` server inside a mandate; over the per-payment limit with an approval; with a decline; with no mandate; a seller asking for another network or asset (refused, nothing signed)
    - _Requirements: 9.1 to 9.9, 11.1 to 11.9, 18.8_
  - [x] 9.2 OWNER ACTION: run with the real Wallet, Telegram, Crew and the IDE (done 2026-11-27; results in `docs/threat-model.md`, "Live verification record (2026-11-27)")
    - `ttt-pay keygen`, fund, `ttt-pay mandate receive` with the Wallet, a payment inside the mandate (Telegram notice arrives), an over-limit payment (approval screen), a decline, no answer; record results with the date in the threat model
    - _Requirements: 8.1 to 8.5, 11.1 to 11.9, 15.1 to 15.7, 19.1_

- [x] 10. Final checkpoint
  - Run `pnpm -r typecheck`, `pnpm -r build` and `pnpm -r test`; confirm `git diff` shows no change in `apps/registry`, `apps/relay` or `packages/guard/hooks/crew-hooks.json`; search the repository for private keys and mainnet identifiers (only refusal tests may contain them) and for `npx`; ask the user if questions arise
  - _Requirements: 5.5, 5.6, 18.7, 18.8, 18.9, 20.3_

## Notes

- Tasks marked BLOCKED depend on Gate P and must not be started until the Owner records the probe results and says so.
- Each task references requirement numbers for traceability. Property tasks implement the correctness properties of the design, with at least 100 fast-check runs each, tagged `Feature: agent-payments, Property N`.
- Checkpoints ensure incremental validation. A failing Guard test in task 3.2 stops the move-only refactor and triggers the fallback described in the design.
- Use `pnpm` only; never use `npx`. No test uses real funds, a real wallet key or a mainnet identifier except tests that assert refusal.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1", "3.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.2", "3.2"] },
    { "id": 2, "tasks": ["1.4", "2.3", "3.3", "3.4", "3.5"] },
    { "id": 3, "tasks": ["1.5", "2.4", "2.5", "2.6", "3.6", "3.7"] },
    { "id": 4, "tasks": ["2.7", "2.8"] },
    { "id": 5, "tasks": ["2.9", "3.8"] },
    { "id": 6, "tasks": ["4.1"] },
    { "id": 7, "tasks": ["4.2", "4.3"] },
    { "id": 8, "tasks": ["4.4", "4.5", "4.6", "4.7", "4.8"] },
    { "id": 9, "tasks": ["4.9", "4.10"] },
    { "id": 10, "tasks": ["4.11"] },
    { "id": 11, "tasks": ["4.12"] },
    { "id": 12, "tasks": ["4.13"] },
    { "id": 13, "tasks": ["5.1", "5.2", "5.3", "6.1", "6.2"] },
    { "id": 14, "tasks": ["5.4", "5.5", "6.3", "6.4", "6.5", "6.6"] },
    { "id": 15, "tasks": ["5.6", "6.7", "6.8", "8.1", "8.2", "8.3"] },
    { "id": 16, "tasks": ["7.1"] },
    { "id": 17, "tasks": ["7.2", "7.3", "7.4", "8.4"] },
    { "id": 18, "tasks": ["9.1"] },
    { "id": 19, "tasks": ["9.2"] },
    { "id": 20, "tasks": ["10"] }
  ]
}
```
