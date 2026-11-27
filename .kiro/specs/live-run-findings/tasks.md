# Implementation Plan

Branch: `fix/live-run-findings`. One task group per finding, in this order: 8 (severe) first, then 3, 4, 5, 6, 7, 9, 10, 1, 2. Inside each group the order is: exploration test on the unfixed code, preservation test on the unfixed code, fix, then re-run both tests. No new dependency. Use `pnpm` only, never `npx`. Run tests with `pnpm --filter <pkg> test` and `pnpm --filter <pkg> typecheck`. Property numbers follow `design.md`.

- [x] 1. Finding 8 (severe): the Guard redacts every `guard.env` value

  - [x] 1.1 Write bug condition exploration test (Guard purpose)
    - **Property 1: Bug Condition** - Guard shows every non-secret value as typed
    - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
    - **GOAL**: Surface counterexamples. Scope: `guard.env` with `TTT_GUARD_DEV=1`, a token and a chat id, and a command `ttt-pay mandate receive --max-amount 10000`
    - Create `packages/guard/src/purpose-redaction.property.test.ts` (fast-check)
    - Generate `guard.env` maps with random non-secret keys and short values (`1`, `0`, `true`, path fragments), plus a token and a chat id, and commands that embed them
    - Assert the purpose posted to the fake Relay, the Telegram text, stderr and the `guard.log` tool field equal the command with only the token and chat id replaced by `[redacted]`
    - Expected counterexample on unfixed code: purpose shows `--max-amount [redacted]0000`
    - _Bug_Condition: isBugCondition_8(X)_
    - _Expected_Behavior: shown = command with only botToken and chatId redacted_
    - _Requirements: 1.8, 2.8_

  - [x] 1.2 Write bug condition exploration test (Wallet gate)
    - **Property 2: Bug Condition** - Secrets never leak and a redaction always warns
    - **CRITICAL**: This test MUST FAIL on unfixed code
    - Create `apps/wallet/src/ui/approval-gate.property.test.ts`
    - For any purpose: `needsAcknowledgement` is true and `canApprove` is false until `acknowledged` when the text has `[redacted]`, a hidden character or the shortened marker; `canApprove` is true with the box ticked
    - Add a unit test for `inspectPurpose` reporting `redactedFound`
    - Expected counterexample on unfixed code: `canApprove` returns true for a purpose containing `[redacted]` with `acknowledged = false`
    - Also add a Guard property: the token and chat id never appear in the Relay purpose, Telegram text, stderr or log tool field, including values from the process environment, secrets that are substrings of each other (longest first), and non-secret values that are substrings of a secret
    - _Bug_Condition: isBugCondition_8(X)_
    - _Requirements: 1.8, 2.8, 2.11_

  - [x] 1.3 Write preservation property tests (BEFORE implementing the fix)
    - **Property 3: Preservation** - Guard text without non-secret values in the command
    - **IMPORTANT**: Follow observation-first methodology
    - Observe on UNFIXED code: commands with no non-secret `guard.env` value give a purpose, stderr text and log line; a command with the token or chat id is redacted; a hidden-character purpose warns in the Wallet
    - Keep the original behavior as an oracle in the test and assert equality for all inputs where `isBugCondition_8` is false
    - Assert the Wallet gate behaves as before for purposes without `[redacted]`
    - Run on UNFIXED code. **EXPECTED OUTCOME**: tests PASS
    - _Requirements: 3.8_

  - [x] 1.4 Implement the fix for finding 8
    - In `packages/guard/src/config/types.ts` add `export const SECRET_KEYS = [VAR_BOT_TOKEN, VAR_CHAT_ID] as const`
    - In `packages/guard/src/config/sources.ts` make `loadEnvSources` fill `secrets` with the non-empty file values of `SECRET_KEYS` only
    - In `packages/guard/src/guard.ts` make the early seed iterate `SECRET_KEYS`; keep `push(...sources.value.secrets)` and the push of the token and chat id from the process environment; leave no other loop that pushes `guard.env` values
    - In `packages/guard/src/wire/purpose-inspect.ts` add `redactedFound` (true when the purpose holds the literal `[redacted]`) and export the constant from `wire/` so the browser bundle needs no Node code
    - In `apps/wallet/src/ui/approval-gate.ts` return `shortened || hiddenFound || redactedFound` from `needsAcknowledgement`
    - In `apps/wallet/src/ui/screens/GuardApproval.tsx` and `apps/wallet/src/ui/messages.ts` add the alert `guardApproval.warnRedacted` ("Part of this command was replaced by [redacted] because it matches a secret. Only approve if you expected this."), sharing the existing acknowledgement box
    - Add unit tests: `loadEnvSources` secrets hold only the two values; `inspectPurpose` `redactedFound`; `canApprove` truth table; render test of `GuardApproval` (warning shows, Approve disabled, ticking enables it)
    - Add a Guard e2e case in `packages/guard/src/e2e`: `--max-amount 10000` reaches the Relay challenge and Telegram unchanged; a command containing the token is redacted in both and in the log
    - _Bug_Condition: isBugCondition_8(X)_
    - _Expected_Behavior: expectedBehavior from design (Properties 1 and 2)_
    - _Preservation: Property 3, requirements 3.8_
    - _Requirements: 1.8, 2.8, 2.11, 3.8_

  - [x] 1.5 Verify exploration tests now pass
    - **Property 1: Expected Behavior** - Guard shows every non-secret value as typed
    - **Property 2: Expected Behavior** - Secrets never leak and a redaction always warns
    - **IMPORTANT**: Re-run the SAME tests from 1.1 and 1.2. Do not write new tests
    - **EXPECTED OUTCOME**: Tests PASS
    - Run `pnpm --filter @trick-or-trust/guard test` and `pnpm --filter @trick-or-trust/wallet test` (use the real package names from each `package.json`)
    - _Requirements: 2.8, 2.11_

  - [x] 1.6 Verify preservation tests still pass
    - **Property 3: Preservation** - Guard text without non-secret values in the command
    - **IMPORTANT**: Re-run the SAME tests from 1.3. **EXPECTED OUTCOME**: Tests PASS
    - Run both packages' `typecheck`

- [ ] 2. Finding 3: two passkey checks on the first mandate

  - [ ] 2.1 Write bug condition exploration test
    - **Property 14: Bug Condition** - One passkey check for the first mandate
    - **CRITICAL**: This test MUST FAIL on unfixed code
    - Create `apps/wallet/src/flows/first-mandate.property.test.ts`
    - Rig counts `gate.request` calls during first-mandate delivery plus `publishOnFirstMandate`; vary list state (none), passkey result (ok) and publish outcome (ok, network failure)
    - Assert exactly one request with steps `['mandate', 'revocation-list']`, the grant is used for both signatures, and a list-step failure leaves the mandate delivered
    - Expected counterexample: 2 gate calls on unfixed code
    - _Bug_Condition: isBugCondition_3(X)_
    - _Requirements: 1.3, 2.3_

  - [ ] 2.2 Write preservation property tests (BEFORE implementing the fix)
    - **Property 15: Preservation** - Later mandates and revocation
    - **IMPORTANT**: Follow observation-first methodology
    - Observe on UNFIXED code: list stored or published gives one `['mandate']` request and no list signed; `revokeAndPublish` makes one `['revoke', 'revocation-list']` request; a denied, cancelled or timed-out passkey delivers and publishes nothing
    - Property: for all list states other than "none", passkey outcomes and publish outcomes, those observations hold, and every minted grant ends consumed or released
    - Run on UNFIXED code. **EXPECTED OUTCOME**: tests PASS
    - _Requirements: 3.3_

  - [ ] 2.3 Implement the fix for finding 3
    - `apps/wallet/src/unlock/grant-ledger.ts`: add `readonly ['mandate', 'revocation-list']` to `GrantSteps`
    - `apps/wallet/src/unlock/gate.ts`: accept the new pair in `validSteps`
    - `apps/wallet/src/flows/revocation-triggers.ts`: export `firstListDue(store)` (true when published version and signed list are both undefined; false on a read error); make `publishOnFirstMandate(deps, grant?)` re-check it, call `signAndPublish(deps, { grant })` with a grant, release the grant and return `undefined` when no longer due
    - `apps/wallet/src/flows/mandate-offer.ts`: `deliverMandate` takes `withListGrant?: true`, requests the new pair, returns the unspent grant on success and releases it on every failure
    - `apps/wallet/src/flows/publish-revocations.ts`: `signAndPublishNow` takes `ledger.take(grant, 'revoke')` only when `grant.steps[0] === 'revoke'`
    - `apps/wallet/src/ui/screens/MandateForm.tsx`: compute `due` (publish deps valid and `firstListDue`), pass `withListGrant: due`, call `publishOnFirstMandate(publishDeps, result.value.grant)` after success, never change the `ok: true` result; request `['mandate']` only when the Wallet has no valid config
    - Add unit tests in `grant-ledger` and `gate` (new pair is valid, mints, spends in order, wrong order is `wrong_step`) and extend `revocation-triggers.test.ts` and a `MandateForm` test: one prompt, list published, second mandate asks once and publishes nothing
    - _Bug_Condition: isBugCondition_3(X)_
    - _Expected_Behavior: expectedBehavior from design (Property 14)_
    - _Preservation: Property 15_
    - _Requirements: 1.3, 2.3, 3.3_

  - [ ] 2.4 Verify exploration test now passes
    - **Property 14: Expected Behavior** - One passkey check for the first mandate
    - **IMPORTANT**: Re-run the SAME test from 2.1. **EXPECTED OUTCOME**: Test PASSES
    - _Requirements: 2.3_

  - [ ] 2.5 Verify preservation tests still pass
    - **Property 15: Preservation** - Later mandates and revocation
    - **IMPORTANT**: Re-run the SAME tests from 2.2. **EXPECTED OUTCOME**: Tests PASS
    - Run `pnpm --filter` wallet `test` and `typecheck`

- [ ] 3. Finding 4: `GATEKEEPER_REVOCATIONS_URL` base URL fails

  - [ ] 3.1 Write bug condition exploration test
    - **Property 4: Bug Condition** - One revocations URL for base and full form
    - **CRITICAL**: This test MUST FAIL on unfixed code
    - Create `apps/gatekeeper/src/config.property.test.ts`
    - For any valid secure base URL `b` (with or without trailing slashes, with or without a path prefix): `loadConfig` resolves `b` and `b + "/v1/revocations"` (with or without trailing slash) to the same URL, and it ends in `/v1/revocations`
    - Malformed, non-HTTP(S), user-information, fragment and plain `http` on a non-local host values still fail closed naming `GATEKEEPER_REVOCATIONS_URL`
    - Add a `bootstrap.test.ts`-style test: base URL against a fake registry that serves only `/v1/revocations`; the request passes the revocation step
    - Expected counterexample: adapter requests `http://localhost:8787/?did=...`
    - _Bug_Condition: isBugCondition_4(X)_
    - _Requirements: 1.4, 2.4_

  - [ ] 3.2 Write preservation property tests (BEFORE implementing the fix)
    - **Property 5: Preservation** - Full-form revocations URL
    - **IMPORTANT**: Follow observation-first methodology
    - Keep the original `secureUrl`-based config as an oracle; for every full-form URL it accepts, the result is the same string; every value it rejects stays rejected
    - Run on UNFIXED code. **EXPECTED OUTCOME**: tests PASS
    - _Requirements: 3.4_

  - [ ] 3.3 Implement the fix for finding 4
    - `apps/gatekeeper/src/config.ts`: add pure `resolveRevocationsUrl(raw): string | undefined` (validate with `secureUrl`, strip trailing slashes from the path, append `/v1/revocations` unless already there); `loadConfig` stores the result in `Config.revocationsUrl`
    - `apps/gatekeeper/src/adapters.ts` and `packages/revocation/src/verifier.ts`: comment-only fix ("full list URL; config resolves a base URL to it")
    - Add unit tests for `resolveRevocationsUrl`: base, full, trailing slash, path prefix, `http` on a non-local host, user information, garbage
    - Confirm the verifier still fails closed on fetch, verify and rollback failures
    - _Bug_Condition: isBugCondition_4(X)_
    - _Expected_Behavior: expectedBehavior from design (Property 4)_
    - _Preservation: Property 5_
    - _Requirements: 1.4, 2.4, 3.4_

  - [ ] 3.4 Verify exploration test now passes
    - **Property 4: Expected Behavior** - One revocations URL for base and full form
    - **IMPORTANT**: Re-run the SAME test from 3.1. **EXPECTED OUTCOME**: Test PASSES
    - _Requirements: 2.4_

  - [ ] 3.5 Verify preservation tests still pass
    - **Property 5: Preservation** - Full-form revocations URL
    - **IMPORTANT**: Re-run the SAME tests from 3.2. Run `pnpm --filter` gatekeeper and revocation `test` and `typecheck`
    - **EXPECTED OUTCOME**: Tests PASS

- [ ] 4. Finding 5: paid body cut at 2000 characters

  - [ ] 4.1 Write bug condition exploration test
    - **Property 6: Bug Condition** - Paid body limit, banner and note
    - **CRITICAL**: This test MUST FAIL on unfixed code
    - Create `packages/pay/src/response.property.test.ts`
    - For a settled paid body where banner plus sanitized text exceeds 16000: total length (banner, text, marker, note) is at most 16000 and the result contains "payment is already made"
    - For a settled paid body where banner plus sanitized text is at most 16000: result equals banner plus sanitized text, no note
    - Use arbitrary text, controls, hidden characters, multi-byte characters, lengths around 2000 and 16000; no cut inside a `<U+XXXX>` escape
    - Add pay-tool integration test: fake x402 seller, 6000 character paid body returned whole; 20000 character body cut with note within 16000
    - Expected counterexample: 6000 characters cut to 1939 plus `[truncated]`, no note
    - _Bug_Condition: isBugCondition_5(X)_
    - _Requirements: 1.5, 2.5_

  - [ ] 4.2 Write preservation property tests (BEFORE implementing the fix)
    - **Property 7: Preservation** - Unpaid and rejected body limit
    - **IMPORTANT**: Follow observation-first methodology
    - Keep the original `sanitizeBody` as an oracle; for unpaid, rejected and paid bodies of 2000 characters or less the output is identical, at most 2000 including banner, never with the note
    - Cover non-text and capped bodies; keep the 64 KiB fetch cap, testnet allow-list and money limits untouched
    - Add integration checks: an unpaid 402 body and a Gatekeeper rejection stay at 2000
    - Run on UNFIXED code. **EXPECTED OUTCOME**: tests PASS
    - _Requirements: 3.5_

  - [ ] 4.3 Implement the fix for finding 5
    - `packages/pay/src/response.ts`: add `MAX_PAID_BODY_CHARS = 16000` and `PAID_CUT_NOTE` (`\n[Note from the pay tool: the payment is already made. Do not buy this page again.]`); keep `MAX_BODY_CHARS = 2000`; `BodyInput` gains `readonly paid?: true`; on a paid cut the text budget is `limit - banner.length - marker.length - note.length`; no note without `paid`; non-text bodies unchanged
    - `packages/pay/src/pay-tool.ts`: pass `paid: true` in `resultOf` only after `settled` is true; unpaid branch and `rejectedResult` stay without it; `payment_failed` returns before any body is read
    - Add unit tests: unpaid at 2000, paid at 2000, paid at 2001, paid at the 16000 boundary (no note), paid over 16000, non-text, capped body, seller text containing the note words
    - _Bug_Condition: isBugCondition_5(X)_
    - _Expected_Behavior: expectedBehavior from design (Property 6)_
    - _Preservation: Property 7_
    - _Requirements: 1.5, 2.5, 3.5_

  - [ ] 4.4 Verify exploration test now passes
    - **Property 6: Expected Behavior** - Paid body limit, banner and note
    - **IMPORTANT**: Re-run the SAME test from 4.1. **EXPECTED OUTCOME**: Test PASSES
    - _Requirements: 2.5_

  - [ ] 4.5 Verify preservation tests still pass
    - **Property 7: Preservation** - Unpaid and rejected body limit
    - **IMPORTANT**: Re-run the SAME tests from 4.2. Run `pnpm --filter` pay `test` and `typecheck`
    - **EXPECTED OUTCOME**: Tests PASS

- [ ] 5. Finding 6: `retry_cooldown` text says "exact action" for payments

  - [ ] 5.1 Write bug condition exploration test
    - **Property 8: Bug Condition** - Payment cooldown wording
    - **CRITICAL**: This test MUST FAIL on unfixed code
    - In `packages/pay` tests (add `errors.property.test.ts` or extend the existing errors test): for the pay tool, ask path and Gatekeeper path, the `retry_cooldown` message says a payment of this amount to this shop was declined a few minutes ago and still contains the "Do not retry on your own" hint
    - Expected counterexample: message contains "exact action"
    - _Bug_Condition: isBugCondition_6(X)_
    - _Requirements: 1.6, 2.6_

  - [ ] 5.2 Write preservation property tests (BEFORE implementing the fix)
    - **Property 9: Preservation** - Shell-command cooldown wording and cooldown rules
    - **IMPORTANT**: Follow observation-first methodology
    - Observe: `denyReason('retry_cooldown')` says "this exact action"; for any payment hash the cooldown key, duration, burst pause and `COOLDOWN_CODES` are unchanged; every other pay guard code keeps its `denyReason` text
    - Run on UNFIXED code. **EXPECTED OUTCOME**: tests PASS
    - _Requirements: 3.6_

  - [ ] 5.3 Implement the fix for finding 6
    - `packages/pay/src/errors.ts`: add `GUARD_MESSAGE_OVERRIDES: Partial<Record<PayGuardCode, string>>` with `retry_cooldown` text ending in `NO_RETRY`; `payErrorMessage` checks the override before `denyReason`
    - Leave `packages/guard/src/core/deny.ts` and its catalog test unchanged
    - Add unit test: `payErrorMessage('retry_cooldown')` and `denyReason('retry_cooldown')` differ and both contain the retry hint
    - _Bug_Condition: isBugCondition_6(X)_
    - _Expected_Behavior: expectedBehavior from design (Property 8)_
    - _Preservation: Property 9_
    - _Requirements: 1.6, 2.6, 3.6_

  - [ ] 5.4 Verify exploration test now passes
    - **Property 8: Expected Behavior** - Payment cooldown wording
    - **IMPORTANT**: Re-run the SAME test from 5.1. **EXPECTED OUTCOME**: Test PASSES
    - _Requirements: 2.6_

  - [ ] 5.5 Verify preservation tests still pass
    - **Property 9: Preservation** - Shell-command cooldown wording and cooldown rules
    - **IMPORTANT**: Re-run the SAME tests from 5.2. Run `pnpm --filter` pay and guard `test`
    - **EXPECTED OUTCOME**: Tests PASS

- [ ] 6. Finding 7: the approval notice always says "about 4 min"

  - [ ] 6.1 Write bug condition exploration test
    - **Property 10: Bug Condition** - The notice never claims more time than remains
    - **CRITICAL**: This test MUST FAIL on unfixed code
    - Create `packages/guard/src/notifier.property.test.ts`
    - For any window of at least 20 s: shown seconds `d <= window`, `window - d < 10`, minutes shown only when `d` is a multiple of 60; 240 reads "about 4 min", 170 reads "about 170 s"
    - Add a table test for `formatApprovalWindow`: 240, 239, 170, 60, 25, 20, non-finite, negative
    - Add an `owner-approval` test: the real window (`min(challenge.expiresAt, deadlineAt) - now`) reaches the notice
    - Expected counterexample: a 170 s window still reads "about 4 min"
    - _Bug_Condition: isBugCondition_7(X)_
    - _Requirements: 1.7, 2.7_

  - [ ] 6.2 Write preservation property tests (BEFORE implementing the fix)
    - **Property 11: Preservation** - Notice body
    - **IMPORTANT**: Follow observation-first methodology
    - For any purpose and link, the part after the prefix equals the original: controls removed, hidden characters escaped, no length cut, a newline, the link
    - Observe the 20 s minimum before asking and the shared deadline
    - Run on UNFIXED code. **EXPECTED OUTCOME**: tests PASS
    - _Requirements: 3.7_

  - [ ] 6.3 Implement the fix for finding 7
    - `packages/guard/src/notifier.ts`: add pure `formatApprovalWindow(seconds)` (floor to a multiple of 10 s; multiple of 60 shown as `about N min`, else `about N s`; non-finite or negative gives "about 0 s"); replace `APPROVAL_NOTICE_PREFIX` by `approvalNoticePrefix(seconds)`; `buildApprovalText(purpose, link, windowSeconds)` takes the window
    - `packages/guard/src/owner-approval.ts`: in `publish`, compute `windowSeconds = Math.floor((Math.min(challenge.expiresAt, deadlineAt) - clock.now()) / 1000)` with `deadlineAt` from `request.deadlineAt`, the same deadline `awaitResponse` uses
    - Update every caller and existing test of `buildApprovalText` and `APPROVAL_NOTICE_PREFIX`
    - _Bug_Condition: isBugCondition_7(X)_
    - _Expected_Behavior: expectedBehavior from design (Property 10)_
    - _Preservation: Property 11_
    - _Requirements: 1.7, 2.7, 3.7_

  - [ ] 6.4 Verify exploration test now passes
    - **Property 10: Expected Behavior** - The notice never claims more time than remains
    - **IMPORTANT**: Re-run the SAME test from 6.1. **EXPECTED OUTCOME**: Test PASSES
    - _Requirements: 2.7_

  - [ ] 6.5 Verify preservation tests still pass
    - **Property 11: Preservation** - Notice body
    - **IMPORTANT**: Re-run the SAME tests from 6.2. Run `pnpm --filter` guard `test` and `typecheck`
    - **EXPECTED OUTCOME**: Tests PASS

- [ ] 7. Finding 9: `revoked` text blames the agent only

  - [ ] 7.1 Write bug condition exploration test
    - **Property 12: Bug Condition** - Neutral revoked text
    - **CRITICAL**: This test MUST FAIL on unfixed code
    - Extend `apps/gatekeeper/src/reject.property.test.ts`: the `revoked` text is at most 160 characters, free of `FORBIDDEN_MESSAGE_CHARS` and banned terms, does not say only the agent was revoked, and the code stays `revoked`
    - Expected counterexample: "The owner crossed this agent off the list."
    - _Bug_Condition: isBugCondition_9(X)_
    - _Requirements: 1.9, 2.9_

  - [ ] 7.2 Write preservation property tests (BEFORE implementing the fix)
    - **Property 13: Preservation** - Other rejections
    - **IMPORTANT**: Follow observation-first methodology
    - Record the current text and code of every `REJECTION_MESSAGES` entry other than `revoked`; property over every code: text and code equal the original, and no text holds a key, a limit or a request value
    - Run on UNFIXED code. **EXPECTED OUTCOME**: tests PASS
    - _Requirements: 3.9_

  - [ ] 7.3 Implement the fix for finding 9
    - `apps/gatekeeper/src/reject.ts`: replace the `revoked` message by `The owner took back one of this agent\u2019s papers, so the door stays shut. Ask the owner for a fresh one.`; keep code `revoked` and `REASON_CODES.revoked`
    - Search tests, `docs/` and `content/` for the old sentence and update every quote
    - _Bug_Condition: isBugCondition_9(X)_
    - _Expected_Behavior: expectedBehavior from design (Property 12)_
    - _Preservation: Property 13_
    - _Requirements: 1.9, 2.9, 3.9_

  - [ ] 7.4 Verify exploration test now passes
    - **Property 12: Expected Behavior** - Neutral revoked text
    - **IMPORTANT**: Re-run the SAME test from 7.1. **EXPECTED OUTCOME**: Test PASSES
    - _Requirements: 2.9_

  - [ ] 7.5 Verify preservation tests still pass
    - **Property 13: Preservation** - Other rejections
    - **IMPORTANT**: Re-run the SAME tests from 7.2. Run `pnpm --filter` gatekeeper `test` and `typecheck`
    - **EXPECTED OUTCOME**: Tests PASS

- [ ] 8. Finding 10: flaky root `pnpm test` (slow Seal property tests)

  - [ ] 8.1 Write bug condition exploration check
    - **Property 16: Bug Condition** - Seal property tests pass under parallel load
    - **GOAL**: Confirm which tests cross 5000 ms before changing anything
    - Run `pnpm --filter` seal `test` quietly and under a CPU-bound neighbor; list tests over about 1 s without their own timeout (expected: `chain.preservation`, `chain.property`, `presentation.property`)
    - Add a plain test in `packages/seal/src/testing` asserting `RUNS` is 100 and the two approval tests use 25, so nobody lowers them to hide the flake
    - Record the result in the task notes. The outcome is flaky by nature; no failure is required
    - _Bug_Condition: isBugCondition_10(X)_
    - _Requirements: 1.10, 2.10_

  - [ ] 8.2 Write preservation check (BEFORE implementing the fix)
    - **Property 16: Preservation** - Same properties, same `numRuns`
    - **IMPORTANT**: Follow observation-first methodology
    - Record the current Seal test count and `numRuns` values; run the Seal suite on UNFIXED code. **EXPECTED OUTCOME**: all pass in a quiet run
    - _Requirements: 3.10_

  - [ ] 8.3 Implement the fix for finding 10
    - `packages/seal/src/testing/config.ts`: export `PROPERTY_TIMEOUT_MS = 60_000` next to `RUNS`
    - `packages/seal/vitest.config.ts`: set `testTimeout: PROPERTY_TIMEOUT_MS`
    - Keep existing per-test timeouts of 60 s and 120 s; add a per-test timeout only if a test needs more than 60 s
    - Do not change `RUNS`, the 25 in the two approval tests, or any property body; skip or weaken nothing
    - _Bug_Condition: isBugCondition_10(X)_
    - _Preservation: Property 16, requirements 3.10_
    - _Requirements: 2.10, 3.10_

  - [ ] 8.4 Verify Seal suite under load
    - **Property 16: Expected Behavior** - Seal property tests pass under parallel load
    - Re-run the checks from 8.1 and 8.2 with the CPU-bound neighbor. **EXPECTED OUTCOME**: all pass, same count, same `numRuns`
    - Run `pnpm --filter` seal `typecheck`

- [ ] 9. Finding 1: `apps/gatekeeper/data` shows as untracked

  - [ ] 9.1 Write bug condition exploration test
    - **Property 17: Bug Condition** - Ignore rule
    - **CRITICAL**: This test MUST FAIL on unfixed code
    - Create `apps/gatekeeper/src/repo-files.test.ts`: via `spawnSync`, `git check-ignore apps/gatekeeper/data/ledger.json` reports ignored; skip with a clear message when `git` is missing
    - Expected counterexample: exit code 1 (not ignored)
    - _Bug_Condition: isBugCondition_1(X)_
    - _Requirements: 1.1, 2.1_

  - [ ] 9.2 Write preservation test (BEFORE implementing the fix)
    - **Property 17: Preservation** - Other paths keep their status
    - **IMPORTANT**: Follow observation-first methodology
    - In the same file: `apps/gatekeeper/.env.example`, `apps/gatekeeper/content/lab-notes/x.md` and `.kiro/specs/x.md` are NOT ignored; `apps/registry/data/x` stays ignored
    - Run on UNFIXED code. **EXPECTED OUTCOME**: these cases PASS
    - _Requirements: 3.1_

  - [ ] 9.3 Implement the fix for finding 1
    - `.gitignore`: under the registry data rule add `# Gatekeeper (Lab Library) data directory: daily ledger and revocation cache` and `apps/gatekeeper/data/`; change nothing else
    - _Bug_Condition: isBugCondition_1(X)_
    - _Requirements: 1.1, 2.1, 3.1_

  - [ ] 9.4 Verify tests now pass
    - **Property 17: Expected Behavior** - Ignore rule
    - **IMPORTANT**: Re-run the SAME tests from 9.1 and 9.2. Run `pnpm --filter` gatekeeper `test`
    - **EXPECTED OUTCOME**: Tests PASS

- [ ] 10. Finding 2: `REGISTRY_DATA_DIR` looks optional

  - [ ] 10.1 Write bug condition exploration test
    - **Property 17: Bug Condition** - Example file sets the data directory
    - **CRITICAL**: This test MUST FAIL on unfixed code
    - Create `apps/registry/src/env-example.test.ts`: read `apps/registry/.env.example`, parse uncommented `KEY=VALUE` lines, fill the secret placeholders, and check the registry `loadConfig` yields a data directory
    - Expected counterexample: no `REGISTRY_DATA_DIR` (the line is commented)
    - _Bug_Condition: isBugCondition_2(X)_
    - _Requirements: 1.2, 2.2_

  - [ ] 10.2 Write preservation test (BEFORE implementing the fix)
    - **Property 17: Preservation** - Other registry variables unchanged
    - **IMPORTANT**: Follow observation-first methodology
    - Observe the other uncommented variables of `.env.example` and assert they parse to the same values; assert existing registry tests with `REGISTRY_DATA_DIR` set still pass
    - Run on UNFIXED code. **EXPECTED OUTCOME**: tests PASS
    - _Requirements: 3.2_

  - [ ] 10.3 Implement the fix for finding 2
    - `apps/registry/.env.example`: replace the commented line by a comment saying the Gatekeeper setup requires it (without it `/v1/revocations` answers 503 and no Gatekeeper shop works) and the uncommented line `REGISTRY_DATA_DIR=./data`
    - `apps/registry/README.md`: set "Required" for `REGISTRY_DATA_DIR` to `yes, for the Gatekeeper`; add one sentence under "Persistence" about the 503
    - _Bug_Condition: isBugCondition_2(X)_
    - _Requirements: 1.2, 2.2, 3.2_

  - [ ] 10.4 Verify tests now pass
    - **Property 17: Expected Behavior** - Example file sets the data directory
    - **IMPORTANT**: Re-run the SAME tests from 10.1 and 10.2. Run `pnpm --filter` registry `test`
    - **EXPECTED OUTCOME**: Tests PASS

- [ ] 11. Update documentation

  - [ ] 11.1 Update payment limit docs (finding 5)
    - `packages/pay/src/MODULES.md` (about lines 92 and 104): 16000 for a settled paid result, 2000 for unpaid and rejected text, banner counted in both
    - `.kiro/specs/agent-payments/design.md` (about line 238) and `.kiro/specs/agent-payments/tasks.md` (about line 134): same statement
    - Also record the pay-only `retry_cooldown` wording in `MODULES.md` if it lists messages (finding 6)
    - _Requirements: 2.5, 2.6_

  - [ ] 11.2 Update README and `.env.example` files
    - `apps/gatekeeper/README.md` and `apps/gatekeeper/.env.example`: document both revocations URL forms, keep the full form in the example, and say `TTT_REVOCATIONS_URL` (pay tool) accepts the same two forms (finding 4)
    - `apps/registry/README.md` and `.env.example`: confirm the finding 2 edits from task 10.3 are present
    - Root `README.md`: update only if it mentions the 2000 limit, the passkey count for the first mandate, the revocations URL or `REGISTRY_DATA_DIR`
    - Update Guard docs (`packages/guard` README or docs) to say only the bot token and chat id are redacted, and the Wallet warns on `[redacted]` (finding 8)
    - _Requirements: 2.2, 2.4, 2.8_

  - [ ] 11.3 Update `docs/kiro-usage.md` and `docs/threat-model.md`
    - `docs/kiro-usage.md`: add this bugfix spec (bug condition methodology) and its property tests: `purpose-redaction`, `approval-gate`, `config`, `response`, `notifier`, `reject`, `first-mandate`
    - `docs/threat-model.md`: under "Live verification record (2026-11-27)" append, at the END of that section and AFTER its "Scope" line, a new dated entry with this text: "2026-11-2X: findings 1 to 10 of this run are fixed on branch fix/live-run-findings, Bugfix spec live-run-findings." No existing line of the record is changed
    - Search `docs/` and `content/` for the old `revoked` sentence and the "about 4 min" and "exact action" wording for payments; update any quote
    - _Requirements: 2.1 to 2.11_

- [ ] 12. Checkpoint - Ensure all tests pass
  - Run `pnpm -r typecheck`, then the root `pnpm test` (all packages, parallel, as judges do)
  - Run the root `pnpm test` three times in a row; expect no timeout. Record the three results in the PR notes, since load cannot be forced in a unit test
  - Confirm `git status` shows no untracked `apps/gatekeeper/data`, no new dependency in any `package.json` and no change to `pnpm-lock.yaml`
  - Ensure all tests pass, ask the user if questions arise.
