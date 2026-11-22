# Implementation Plan

All commands use pnpm filters (never `npx`) and run once, not in watch mode:
- `pnpm --filter @trick-or-trust/seal test --run` and `pnpm --filter @trick-or-trust/seal typecheck`
- `pnpm --filter @trick-or-trust/guard test --run` and `pnpm --filter @trick-or-trust/guard typecheck`
- `pnpm --filter @trick-or-trust/wallet test --run` and `pnpm --filter @trick-or-trust/wallet typecheck`

- [x] 1. Write bug condition exploration tests
  - **Property 1: Bug Condition** - Repeated denied action, burst of denials, explicit Deny and invalid decline
  - **CRITICAL**: These tests MUST FAIL on unfixed code. Failure confirms the bug exists.
  - **DO NOT attempt to fix the tests or the code when they fail**
  - **NOTE**: The tests encode the expected behavior and validate the fix when they pass after implementation
  - **GOAL**: Surface counterexamples that show the Guard keeps no state between runs, that Deny never reaches the Guard, and that nothing bounds variations
  - **Scoped PBT Approach**: Scope each property to the concrete failing cases below, so failures are reproducible
  - Use the e2e harness (`packages/guard/src/e2e/harness.ts`: real Relay, Seal, `runGuard`, virtual clock) with fast-check
  - Create `packages/guard/src/guard.cooldown.property.test.ts` (repeat):
    - Generate tool names, `tool_input` values (including reordered keys) and retry delays below the cooldown (1 s to 599 s)
    - Run `runGuard` twice with the Owner silent (first run ends in `owner_no_answer`), advance the virtual clock, run the same call again
    - Assert for the second run: exit 2, code `retry_cooldown`, zero new Relay challenge posts, zero new Owner (Telegram) messages, reason contains "Do not retry on your own", no "Ask again", at most 160 characters
    - Add a case for `denyReason('owner_no_answer')` asserting the retry hint and no "Ask again"
  - Create `packages/guard/src/guard.burst.property.test.ts` (burst and variations, exploration part):
    - Seed three denials of different actions inside the window, then send `echo hola`, `echo hola ` and `echo  hola`
    - Assert each is denied with exit 2, code `owner_paused`, zero Relay posts, zero Owner messages, and that none is recorded
  - Create `packages/guard/src/guard.decline.property.test.ts` (explicit Deny and invalid decline, exploration part):
    - Add a `decline()` helper to `e2e/wallet-double.ts` that posts a decline body `{ jws }` to the Relay response endpoint using the Seal decline signer. On unfixed code the Seal has no decline signer, so build the decline JWS with the Seal's existing JWS helper (`signJws`) with `typ` `ttt-challenge-decline+jws` and payload `{ nonce, aud, purpose, decision: "decline" }`
    - Valid decline delivered after a few virtual seconds: assert exit 2, code `owner_declined`, result before the `owner_no_answer` deadline, and the denial recorded
    - Invalid declines (unsigned, wrong key, wrong nonce, wrong audience, expired, malformed): assert the code is never `owner_declined`, never exit 0, and the run ends with `owner_no_answer` at the normal deadline after the Guard keeps waiting
  - Create `apps/wallet/src/flows/challenge.decline.property.test.ts` (Wallet Deny exploration part): call `denyChallenge` with a fetch spy and assert it returns a decline that verifies against the Owner key and that the delivery posts one request to the Relay response path
  - Run on UNFIXED code:
    - `pnpm --filter @trick-or-trust/guard test --run guard.cooldown.property guard.burst.property guard.decline.property`
    - `pnpm --filter @trick-or-trust/wallet test --run challenge.decline.property`
  - **EXPECTED OUTCOME**: Tests FAIL (correct, it proves the bug exists)
  - Document counterexamples, for example: `Bash {"command":"echo hola desde telegram"}` retried at 285 s creates a second challenge and a second message; `owner_no_answer` text contains "Ask again"; `echo hola ` after three denials still notifies the Owner; Deny posts nothing and the Guard waits the full timeout
  - Mark the task complete when the tests are written, run, and the failures are documented
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 2.1, 2.2, 2.7, 2.9, 2.10_

- [x] 2. Write preservation property tests (BEFORE implementing fix)
  - **Property 2: Preservation** - Calls outside the cooldown and burst limit, and the approval path, are unchanged
  - **IMPORTANT**: Follow observation-first methodology
  - Observe on UNFIXED code (exit code, Relay calls, Owner notifications) for non-buggy inputs:
    - first sensitive call, and a different action (other tool name or other canonical `tool_input`) after a denial, with fewer denials than the burst threshold
    - Owner approval with a valid signature (exit 0), including the posted Relay body
    - failures such as Relay outage, bad config, missing binding (exit 2)
    - non-sensitive call (exit 0, no config read, no network)
    - Wallet `approveChallenge` and `approveChallengeWithMandate` outputs and posted body
    - Wallet local Deny: stored outcome `denied`, activity entry, and a later `approveChallenge` returning `already_decided`
    - `loadGuardConfig` results for every existing variable and value
  - Write property-based tests asserting the observed exit codes, Relay call counts and notification counts across generated tool calls and inputs:
    - `packages/guard/src/guard.preservation.property.test.ts`
    - `apps/wallet/src/flows/challenge.preservation.property.test.ts` (approval path unchanged, local Deny state, single-use)
    - `packages/guard/src/config/config-preservation.property.test.ts` (existing variables give the same result)
    - `packages/seal/src/challenge-approval.preservation.property.test.ts` (existing `signChallenge` and `verifyChallengeResponse` results for random inputs, approval `typ` `ttt-challenge+jws` and payload `{ nonce, aud, purpose }`)
  - Do not assert deny reason text (it changes by design, requirement 2.2) or the timing after an explicit Deny (requirement 2.7)
  - Include the 288 s watchdog and decision log field checks as observed today
  - Run on UNFIXED code with `pnpm --filter @trick-or-trust/guard test --run preservation`, `pnpm --filter @trick-or-trust/wallet test --run preservation` and `pnpm --filter @trick-or-trust/seal test --run preservation`
  - **EXPECTED OUTCOME**: Tests PASS (confirms baseline behavior to preserve)
  - Mark the task complete when the tests are written, run, and passing on unfixed code
  - Note: cases for expired cooldown and missing, corrupt or oversized `retry-denials.json` are added in task 3.9, because they need the new file
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8_

- [x] 3. Fix for Guard approval fatigue (Seal decline, Wallet Deny delivery, Guard cooldown and burst)

  - [x] 3.1 Add the Seal decline API (additive)
    - In `packages/seal/src/challenge.ts` and `packages/seal/src/index.ts`: export `CHALLENGE_DECLINE_JWS_TYP = 'ttt-challenge-decline+jws'`
    - Add `signChallengeDecline({ ownerKey, challenge })` with the same input checks as `signChallenge`, signing the payload `{ nonce, aud, purpose, decision: 'decline' }` with `signJws(ownerKey, payload, { typ: CHALLENGE_DECLINE_JWS_TYP })`
    - Add `verifyChallengeDecline({ response, challenge, ownerKey }, ctx)` with the same check order and failure reasons as `verifyChallengeResponse` (signature, `typ`, expiry, nonce, audience and purpose, `decision === 'decline'`, then `nonceStore.consume`)
    - Do not change the approval `typ`, payload or `verifyChallengeResponse` behavior; share a private helper only if the existing approval tests pass unchanged
    - Keep `packages/seal` free of network and UI code
    - _Bug_Condition: isDeclineBugCondition(input) where input.kind = "deny" and input.challenge.state = "pending"_
    - _Expected_Behavior: expectedBehavior(result) from design (signed decline bound to the challenge nonce)_
    - _Preservation: approval JWS format and verification unchanged_
    - _Requirements: 2.7, 2.9, 3.5_

  - [x] 3.2 Add Seal decline unit and property tests
    - `packages/seal/src/challenge-decline.test.ts`: sign and verify a decline, exact header `typ` and payload, expiry, wrong nonce, wrong audience, wrong key, reused nonce (second verify rejected), unsigned and malformed input
    - `packages/seal/src/challenge-decline.property.test.ts`: **Property 13** over random challenges and keys: a decline never passes `verifyChallengeResponse` and an approval never passes `verifyChallengeDecline`; a decline `typ` without `decision: "decline"` and `decision: "decline"` under the approval `typ` fail both verifiers; no JWS passes both; a wrong key, a reused nonce and an expired challenge are always rejected; approval verification results equal the original for random inputs
    - Run `pnpm --filter @trick-or-trust/seal test --run` and `pnpm --filter @trick-or-trust/seal typecheck`
    - _Requirements: 2.7, 2.9, 3.5_

  - [x] 3.3 Add the Wallet `denyChallenge` that delivers a signed decline
    - In `apps/wallet/src/flows/challenge.ts`: change `denyChallenge(c, deps)` to return `DenyResult = { recorded: 'recorded' | 'not_pending' | 'failed'; decline?: ChallengeResponse }`
    - Order: `recordOutcome(c, 'denied', deps)` first (as today, so the challenge is single-use and the activity entry is written); return with no decline if not recorded; return with no decline if `isExpired`; `deps.gate.request(['challenge'])` and return with no decline if not granted; `createOwnerSigner` then `signChallengeDecline`; on error or throw release the grant as `approveChallenge` does and return with no decline
    - A cancelled unlock, a signing error or a Relay failure never undoes the local denial
    - In `apps/wallet/src/ui/screens/Challenges.tsx`: the Deny handler sets the decision to `denied`, stores `result.decline` in the same ref and reuses the existing `deliver` function, which calls `postRelayResponse(services.fetch, relay.origin, relay.id, decline)`; a failed delivery shows the existing retry control and resends the same decline without signing again; 409 or 404 leaves the local denial in place
    - Do not change `postRelayResponse` in `apps/wallet/src/flows/relay.ts` and do not change `apps/relay`
    - Add short Halloween-tone texts for "Telling the agent no..." and "The agent knows you said no." in `text.challenge`; reuse `relayFailureMessage` for failures
    - _Bug_Condition: isDeclineBugCondition(input) from design_
    - _Expected_Behavior: expectedBehavior(result) from design_
    - _Preservation: approveChallenge, approveChallengeWithMandate, postRelayResponse and local Deny record unchanged_
    - _Requirements: 2.7, 3.5, 3.8_

  - [x] 3.4 Update existing Wallet tests and add Wallet decline tests
    - Search with `grep_search` for tests that assert Deny makes no unlock call and no network call (under `apps/wallet/src`) and update them: Deny now asks the gate, signs and returns a decline
    - `apps/wallet/src/flows/challenge.test.ts`: Deny records first, then asks the gate, signs and returns a decline; a cancelled gate, an expired challenge, a `not_pending` record and a signing error return no decline and keep the local denial
    - `apps/wallet/src/ui/screens/challenges.test.tsx`: Deny posts one decline to the Relay with the Owner's `jws`, shows the sent and failed states, retries the same body, and a failed delivery keeps the local `denied` state
    - Extend `apps/wallet/src/flows/challenge.decline.property.test.ts` (**Property 14** and **Property 15**): generate challenges, clock offsets and gate outcomes (granted, cancelled, failed); check local state and activity, that a later approve fails, that a decline is returned only when allowed and verifies with the Seal against the Owner key, and that the approval path is unchanged
    - Run `pnpm --filter @trick-or-trust/wallet test --run` and `pnpm --filter @trick-or-trust/wallet typecheck`
    - _Requirements: 2.7, 3.5, 3.8_

  - [x] 3.5 Add the pure Guard core: cooldown, burst, answer routing and deny reasons
    - Create `packages/guard/src/core/cooldown.ts` (pure: no `node:*`, no `Date`, functions of 50 lines or fewer): `canonicalJson`, `DenialRecord`, total `parseDenials`, `activeDenials` (drops expired and future entries), `isCoolingDown`, `isPaused(records, now, cooldownMs, burst)`, `addDenial` (replace same hash, keep newest 256), `serializeDenials` (`{"version":1,"entries":[...]}`)
    - Create `packages/guard/src/core/answer.ts` (pure): `answerKind(jws)` returns `'decline'` only when the decoded header `typ` is `ttt-challenge-decline+jws`, never throws, `'approval'` for anything else
    - In `packages/guard/src/core/deny.ts`: add `retry_cooldown`, `owner_declined` and `owner_paused` to `DENY_CODES` with the texts from the design (the `owner_paused` text is the exact text of requirement 2.10); export `RETRY_HINT = 'Do not retry on your own'`
    - Replace every "Ask again", "Try again", "Try the action again" and "... and try again" in `CATALOG` with "Do not retry on your own; ask your owner first.", shortening the first clause so each text (plain and named) stays within 160 characters and keeps the Halloween tone
    - _Bug_Condition: isBugCondition(input) where a denial with the same SHA-256 action hash exists and input.time - deniedAt < Cooldown, or active denials >= DenialBurst_
    - _Expected_Behavior: expectedBehavior(result) from design_
    - _Preservation: Preservation Requirements from design_
    - _Requirements: 2.1, 2.2, 2.4, 2.5, 2.6, 2.7, 2.10, 2.12_

  - [x] 3.6 Add the cooldown edge module and the two config variables
    - Create `packages/guard/src/cooldown.ts`: `actionHash` (SHA-256 hex via `node:crypto` of `JSON.stringify([toolName, canonicalJson(toolInput)])`), `loadDenials` (reads `retry-denials.json` with a 64 KiB limit, returns `[]` on any error), `recordDenial` (read, prune, add, `mkdirp` mode 0o700, `writeFileAtomic` mode 0o600, never throws)
    - In `packages/guard/src/config/types.ts`, `guard-config.ts` and `index.ts`: add `VAR_RETRY_COOLDOWN = 'TTT_GUARD_RETRY_COOLDOWN'` and `VAR_DENIAL_BURST = 'TTT_GUARD_DENIAL_BURST'`, include both in `CONFIG_VARIABLES`, add `retryCooldownSeconds` and `denialBurst` to `GuardConfig`
    - Cooldown: unset or empty gives 600 (`DEFAULT_RETRY_COOLDOWN_SECONDS`); otherwise `/^\d{1,6}$/` between 1 and 86400, else `config_invalid` naming the variable
    - Burst: unset or empty gives 3 (`DEFAULT_DENIAL_BURST`); otherwise `/^\d{1,2}$/` between 1 (`MIN_DENIAL_BURST`) and 20 (`MAX_DENIAL_BURST`), else `config_invalid` naming the variable; both variables are optional, so no existing configuration becomes invalid
    - Add both variables to `packages/guard/guard.env.example`
    - Store only the hash and time, never the raw command or any part of `tool_input`
    - _Bug_Condition: isBugCondition(input) from design_
    - _Expected_Behavior: expectedBehavior(result) from design_
    - _Preservation: every existing variable and value accepted as today_
    - _Requirements: 2.3, 2.4, 2.5, 2.11, 2.12, 3.7_

  - [x] 3.7 Wire cooldown, burst, decline handling and recording into `guard.ts`
    - Extend `State` with `actionHash`, `storeDir`, `cooldownMs`
    - In `sensitiveFlow`, after `loadConfig` succeeds and before `loadOwnerBinding` and `approve`: compute the hash and store dir with `resolveStoreDir`, call `loadDenials`; return `deny('owner_paused')` when `isPaused` is true; else return `deny('retry_cooldown')` when `isCoolingDown` is true (no `postChallenge`, no `sendApproval`)
    - In `approve`, after `awaitResponse` returns a `jws`, use `answerKind(jws)`: `'approval'` calls `verifyAnswer` unchanged; `'decline'` calls a new `verifyDecline` (fresh `InMemoryNonceStore`, `within(clock, VERIFY_TIMEOUT_MS, ...)`, `verifyChallengeDecline` with the Guard's own challenge and the bound Owner key); a valid decline returns `deny('owner_declined')`
    - An invalid, failed or timed-out decline is ignored: sleep until `pollDeadline(startedAt, challenge.expiresAt)` (skip when not positive), then return `deny('owner_no_answer')`; never poll again, never return `owner_declined`, never exit 0
    - In `finish`, for a sensitive exit-2 outcome with `actionHash` set and a code in `COOLDOWN_CODES` (`owner_no_answer`, `owner_declined`, `signature_mismatch`, `response_expired`, `response_mismatch`, `response_rejected`), call `recordDenial` before `recordDecision`; ignore write failures
    - Do not record `relay_*`, `notify_failed`, `config_*`, `binding_*`, `internal_*`, `time_budget`, `retry_cooldown` or `owner_paused`, so repeat refusals and the pause never extend themselves
    - Keep the 288 s watchdog, Relay protocol, Wallet link, decision log format and Crew `hooks.json` unchanged
    - _Bug_Condition: isBugCondition(input) from design_
    - _Expected_Behavior: expectedBehavior(result) from design_
    - _Preservation: Preservation Requirements from design_
    - _Requirements: 2.1, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.12, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_

  - [x] 3.8 Update existing Guard deny, catalog and config tests
    - Update `core/deny.test.ts`, `core/deny.property.test.ts` and `messages.catalog.test.ts`: every code (plain and named, including `retry_cooldown`, `owner_declined`, `owner_paused`) contains "Do not retry on your own", has no "Ask again", is at most 160 characters, has no control characters, and the three new codes have the specified texts (**Property 3**)
    - Search with `grep_search` for `Ask again` and `Try again` under `packages/guard` and fix every other existing test (unit, e2e, docs) that asserts the old wording
    - Extend `config/config.test.ts` and `config/config-validation.property.test.ts`: cooldown default 600 and burst default 3; valid values (burst 1 and 20); invalid values (`0`, `-1`, `1.5`, `abc`, `86401` for cooldown; `0`, `21`, `-1`, `1.5`, `abc`, `3 ` for burst; empty gives the default) give `config_invalid` naming the variable; both work from the env file; other variables validate identically with and without the new ones (**Property 6** and **Property 10**)
    - _Requirements: 2.2, 2.3, 2.11, 3.7_

  - [x] 3.9 Add new Guard unit, property and e2e tests
    - `core/cooldown.test.ts` and `core/cooldown.property.test.ts`: canonical JSON (key order, nesting, arrays), `parseDenials` never throws on any text, `activeDenials` (expiry, future times), `isCoolingDown` boundaries at cooldown minus 1 ms, exactly the cooldown, and plus 1 ms, `isPaused` at B - 1, B and B + 1 active records and with a corrupt file, `addDenial` replacement and 256 cap, key-order hash stability (**Property 5**)
    - `cooldown.test.ts` with the in-memory `Fs`: atomic write, mode 0600, read errors give `[]`, write errors do not throw
    - `cooldown.record.property.test.ts`: written file has no substring of raw tool name or input (including token-like strings), only 64-char lowercase hex hashes and integer times, only entries younger than the cooldown (**Property 4**)
    - `core/answer.test.ts` and `core/answer.property.test.ts`: `answerKind` for a decline, an approval, another `typ` and garbage, and never throws on any string
    - `guard.test.ts`: only `COOLDOWN_CODES` record (including `owner_declined`); `relay_unavailable`, `retry_cooldown` and `owner_paused` do not
    - `guard.flows.test.ts`: a valid decline gives `owner_declined`; an invalid decline waits until the deadline, gives `owner_no_answer` and makes no further poll; an approval still exits 0
    - Extend `guard.burst.property.test.ts` (**Property 7**, **Property 8**, **Property 9**): generate B from 1 to 20, record sets and whitespace or key-order variations; check `owner_paused`, zero Relay posts and messages, binding not read, unchanged record file after paused calls, the exact end of the pause as the clock advances, and the unchanged normal flow with B - 1 active records
    - Extend `guard.decline.property.test.ts` (**Property 11** and **Property 12**): valid declines at random poll delays give `owner_declined` on that poll and are recorded; invalid ones (unsigned, wrong key, wrong nonce, wrong audience, expired, malformed, an approval, truncated) end with `owner_no_answer` at the deadline
    - Extend `guard.preservation.property.test.ts` with expired cooldown (cooldown plus 1 s goes through the normal flow and prunes the entry) and missing, unreadable, corrupt or oversized record (normal flow, zero counted denials)
    - Extend `e2e/guard.e2e.test.ts`: the reported case (timeout, retry at 285 s refused with zero new Relay posts and messages, retry after the cooldown asks the Owner again and a valid signature exits 0); impostor answer then immediate retry gives `retry_cooldown`; a different action is not affected; explicit Deny ends with `owner_declined` within a few virtual seconds, the same call then gives `retry_cooldown`, and a stale approval post gets 409; burst of three different denials then three whitespace variations all give `owner_paused` and the next call after the oldest record leaves the window asks the Owner again; invalid declines end with `owner_no_answer`; the decision log entries for `retry_cooldown`, `owner_declined` and `owner_paused` have the new reasons and no `tool_input`
    - Extend `wire-relay.contract.property.test.ts`: the Relay accepts a decline body `{ jws }` unchanged and stays opaque
    - _Requirements: 2.1, 2.2, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.12, 3.1, 3.2, 3.6_

  - [x] 3.10 Update the Guard README
    - In `packages/guard/README.md`: add `TTT_GUARD_RETRY_COOLDOWN` (seconds, 1 to 86400, default 600) and `TTT_GUARD_DENIAL_BURST` (integer 1 to 20, default 3) to the variable table
    - Describe the retry cooldown, the burst pause (`owner_paused`), the signed decline (`owner_declined`), the hash-only `retry-denials.json` file in the agent store folder (mode 0600), and the new deny reasons
    - Add a `docs.test.ts` check that the README and `guard.env.example` list both variables
    - _Requirements: 2.3, 2.4, 2.7, 2.10, 2.11_

  - [x] 3.11 Update `docs/threat-model.md` (approval fatigue)
    - Add an approval fatigue (MFA fatigue, push bombing) threat: a compromised or prompt-injected agent repeats a denied sensitive action, or sends variations of it, until the Owner approves out of habit
    - Document the mitigations: retry cooldown keyed by the SHA-256 action hash, burst limit across all actions, signed decline so an explicit Deny reaches the Guard, no-retry deny reasons, hash-only storage
    - Document residual risks: short guessable commands can be confirmed by hash guessing (file mode 0600), parallel runs can lose one entry (only costs an extra normal approval request), repeat refusals and `owner_paused` do not extend the cooldown, a decline can only shorten the wait and never grants anything
    - _Requirements: 2.1, 2.2, 2.4, 2.7, 2.10_

  - [x] 3.12 Update `docs/kiro-usage.md`
    - Add an entry for the `guard-approval-fatigue-fix` bugfix spec: bug condition methodology (bugfix, design, tasks), exploration and preservation property-based tests with fast-check, the Guard hook change, and the additive Seal decline API that crosses the one-spec-per-package rule
    - _Requirements: 2.1, 2.2, 2.7_

  - [x] 3.13 Verify bug condition exploration tests now pass
    - **Property 1: Expected Behavior** - Repeats, bursts, explicit Deny and invalid declines behave as specified
    - **IMPORTANT**: Re-run the SAME tests from task 1. Do NOT write new tests.
    - The tests from task 1 encode the expected behavior
    - Run `pnpm --filter @trick-or-trust/guard test --run guard.cooldown.property guard.burst.property guard.decline.property` and `pnpm --filter @trick-or-trust/wallet test --run challenge.decline.property`
    - **EXPECTED OUTCOME**: Tests PASS (confirms bug is fixed)
    - _Requirements: 2.1, 2.2, 2.7, 2.8, 2.9, 2.10_

  - [x] 3.14 Verify preservation tests still pass
    - **Property 2: Preservation** - Calls outside the cooldown and burst limit, and the approval path, are unchanged
    - **IMPORTANT**: Re-run the SAME tests from task 2. Do NOT write new tests.
    - Run `pnpm --filter @trick-or-trust/guard test --run preservation`, `pnpm --filter @trick-or-trust/wallet test --run preservation` and `pnpm --filter @trick-or-trust/seal test --run preservation`
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions)
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8_

- [x] 4. Re-run the full test suites
  - Run `pnpm --filter @trick-or-trust/seal test --run`, `pnpm --filter @trick-or-trust/guard test --run`, `pnpm --filter @trick-or-trust/wallet test --run` and `pnpm --filter @trick-or-trust/relay test --run` (the Relay must stay unchanged and green)
  - Fix any regression in the code, not in the tests, unless the test asserts behavior this spec changes by design
  - _Requirements: 3.1, 3.2, 3.3, 3.5, 3.8_

- [x] 5. Checkpoint - Ensure all tests pass
  - Run `pnpm --filter @trick-or-trust/seal typecheck`, `pnpm --filter @trick-or-trust/guard typecheck` and `pnpm --filter @trick-or-trust/wallet typecheck`
  - Run the architecture test: `pnpm --filter @trick-or-trust/guard test --run repo.architecture` (`core/` has no `node:*` imports and functions of 50 lines or fewer; `packages/seal` has no network or UI code)
  - Ensure all tests pass, ask the user if questions arise.
