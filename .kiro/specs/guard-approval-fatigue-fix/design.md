# Guard Approval Fatigue Bugfix Design

## Overview

The Guard (`packages/guard`) creates a new challenge, calls the Relay and notifies the Owner every time a sensitive tool call arrives. After a denial (for example the Owner did not answer within about 280 s) the agent can send the identical call again at once, and the Owner gets another request. A compromised or prompt-injected agent can repeat this until the Owner approves out of tiredness (approval fatigue). The "Ask again" wording in several deny reasons invites the retry.

Review found two more gaps. First, an explicit Deny in the Wallet never reaches the Guard: `denyChallenge` in `apps/wallet/src/flows/challenge.ts` only records the outcome locally, so the Guard keeps polling until `owner_no_answer`. Second, the cooldown is keyed on the exact action hash, so an agent can resend small variations (`echo hola`, `echo hola `, `echo  hola`) and notify the Owner for each one.

The fix has four parts:

1. **Retry cooldown.** After a denial that followed an Owner request, the Guard stores the SHA-256 hash of the action (tool name plus canonical `tool_input`) and the denial time in the agent store folder. A later identical call inside the cooldown (default 10 minutes, `TTT_GUARD_RETRY_COOLDOWN`) is denied immediately with exit 2, with no Relay call and no Owner notification.
2. **Deny reasons.** Every reason in the deny catalog tells the agent not to retry on its own and no longer says "Ask again". Reasons stay within 160 characters and keep the friendly tone.
3. **Signed decline.** When the Owner presses Deny, the Wallet signs a decline with the Owner key and posts it through the existing Relay response endpoint. The decline is a JWS with its own `typ` and a `decision` claim, so it can never verify as an approval. The Guard verifies it like an approval (same challenge, nonce, expiry and Owner key) and denies at once with the new code `owner_declined`. That denial is recorded for the cooldown. An invalid decline is ignored and the Guard ends with `owner_no_answer`.
4. **Burst limit.** When `TTT_GUARD_DENIAL_BURST` (default 3, range 1 to 20) or more denials for any actions are recorded inside the cooldown window, the Guard denies every new sensitive call immediately with the new code `owner_paused`, with no Relay call and no Owner notification. An `owner_paused` denial is not recorded, so the pause cannot extend itself.

The Guard stays fail closed. A missing, unreadable or corrupt denial record only means "no known denial" and "zero recorded denials", so the action goes through the normal approval flow and still needs the Owner's signature. The Relay stays an untrusted transport that stores one opaque `jws` string and needs no change.

## Glossary

- **Bug_Condition (C)**: A sensitive call that repeats an action denied less than the cooldown ago, or that arrives while the burst limit is reached. Separately, an Owner Deny on a pending challenge (the decline condition).
- **Property (P)**: Immediate deny with exit 2, no Relay call, no Owner notification, and a reason that tells the agent not to retry. For a Deny, a signed decline reaches the Guard and ends the wait at once.
- **Preservation**: Exit code, Relay calls and Owner notifications for every input outside C. The deny reason text and the timing of a denial after an explicit Deny are excluded because they change by design.
- **Action_Hash**: Lowercase hex SHA-256 of `JSON.stringify([toolName, canonicalJson(toolInput)])`, computed with `node:crypto`.
- **Canonical_Json**: JSON text of a value with object keys sorted recursively and no whitespace. Array order is kept.
- **Denial_Record**: One entry `{ h: Action_Hash, at: epoch ms }` in `retry-denials.json`.
- **Retry_Cooldown**: Seconds during which a denied action is refused without asking the Owner. Default 600. It is also the length of the burst window.
- **Denial_Burst**: Number of recorded denials (any actions) inside the window that pauses all new sensitive calls. Default 3, range 1 to 20.
- **Burst_Window**: The active Denial_Records, meaning those younger than the Retry_Cooldown and not from the future.
- **Decline**: A compact JWS signed with the Owner key whose protected header has `typ` `ttt-challenge-decline+jws` and whose payload is `{ nonce, aud, purpose, decision: "decline" }`. It is posted as `{ "jws": ... }` like an approval.
- **Approval_Response**: The existing JWS with `typ` `ttt-challenge+jws` and payload `{ nonce, aud, purpose }`.
- **runGuard / sensitiveFlow / finish**: Functions in `packages/guard/src/guard.ts` that run the flow and write the exit code and decision log.
- **DENY_CODES / CATALOG**: Closed list of deny codes and their texts in `packages/guard/src/core/deny.ts`.
- **loadGuardConfig**: Validator for the merged settings in `packages/guard/src/config/guard-config.ts`.
- **Agent_Store**: Folder from `resolveStoreDir` in `packages/guard/src/keystore.ts` (`TTT_AGENT_STORE`, default `~/.trick-or-trust/agent`).
- **denyChallenge / postRelayResponse**: Wallet functions in `apps/wallet/src/flows/challenge.ts` and `apps/wallet/src/flows/relay.ts`. The second one is the only sender to `POST /v1/challenges/:id/response`.

## Bug Details

### Bug Condition

The bug appears when the agent repeats a sensitive call that was denied recently, or keeps sending sensitive calls after several denials. `sensitiveFlow` in `guard.ts` keeps no memory between runs. Each run is a new process, so it goes straight from `loadConfig` and `loadOwnerBinding` to `approve`, which posts a challenge and notifies the Owner. `CATALOG` in `deny.ts` also contains "Ask again" in `owner_no_answer`, `response_expired`, `response_mismatch` and `response_rejected`, and "Try again" in most other entries.

A second condition covers the Deny button. `denyChallenge` calls only `recordOutcome(c, 'denied', deps)`. Nothing is sent to the Relay, and the Seal has no decline message, so the Guard polls until `owner_no_answer`.

**Formal Specification:**

```
FUNCTION isBugCondition(X)
  INPUT: X of type ToolCallRequest   // { toolName, toolInput, time }
  OUTPUT: boolean

  RETURN (EXISTS d IN DenialHistory WHERE
            d.actionHash = SHA256(X.toolName, canonical(X.toolInput))
            AND X.time - d.deniedAt < Cooldown)
         OR COUNT(d IN DenialHistory WHERE X.time - d.deniedAt < Cooldown) >= DenialBurst
END FUNCTION

FUNCTION isDeclineBugCondition(Y)
  INPUT: Y of type OwnerDecision
  OUTPUT: boolean

  RETURN Y.kind = "deny" AND Y.challenge.state = "pending"
END FUNCTION
```

### Examples

- `Bash` with `{"command":"echo hola desde telegram"}` is denied by timeout at t=0 (`owner_no_answer`). The agent resends it at t=285 s. Today: new challenge and a new Telegram message. Expected: exit 2 at once, no Relay call, no message.
- Same call with keys in a different order (`{"b":1,"a":2}` then `{"a":2,"b":1}`). Same Canonical_Json, same hash, so the second is refused during the cooldown.
- Same tool with `{"command":"echo adios"}` after the first was denied, with fewer than 3 denials recorded. Different hash, so the normal approval flow runs (not C).
- Same call 601 s after the denial with the default cooldown. The cooldown has expired, so the normal approval flow runs and the expired entry is pruned.
- `retry-denials.json` contains `not json`. Treated as no denials and zero recorded denials, normal approval flow.
- The refused repeat does not extend the cooldown. The stored time stays the time of the original denial, so a looping agent cannot keep the block alive and the Owner is asked again after the cooldown.
- The Owner presses Deny on the challenge for `echo hola desde telegram`. Today the Wallet sends nothing and the Guard waits about 280 s. Expected: the Wallet posts a signed decline, the Guard exits 2 with `owner_declined` as soon as it polls it, and records the denial.
- Three different actions are denied inside 10 minutes. The agent then sends `echo hola`, `echo hola ` and `echo  hola`. Today each one is a new action and notifies the Owner. Expected: each one is denied at once with `owner_paused`, with no Relay call and no message, and none of them is recorded.
- Two denials are recorded and a third, different call arrives. Fewer than 3 denials, so the normal approval flow runs (not C). If the Owner denies it, the burst limit is reached.
- A decline signed by another key, or signed for another nonce, is posted. Expected: ignored. The Guard ends with `owner_no_answer`, never with `owner_declined`.
- An Approval_Response is posted as if it were a decline, or a decline as if it were an approval. Expected: neither verifies in the other role.

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- A first request, or a different action (other tool name or other canonical `tool_input`) while fewer than the burst threshold of denials are recorded, follows today's approval flow.
- Owner approval exits 0. Any error exits 2.
- The Wallet signs and delivers an approval through the same path as today (`approveChallenge`, `approveChallengeWithMandate`, `postRelayResponse`), and the Guard verifies it with `verifyChallengeResponse` and exits 0 as today. The approval JWS format (`typ` `ttt-challenge+jws`, payload `{ nonce, aud, purpose }`) does not change.
- The Wallet still records a Deny locally with its activity entry, and a challenge is single-use: a denied challenge can never be approved later.
- The 290 s budget (`HARD_DEADLINE_MS` 288 s, `pollDeadline`), the Relay protocol and endpoints, the Wallet link, the binding checks and the decision log format are untouched.
- Every existing variable and value in `guard.env` is accepted exactly as today when `TTT_GUARD_DENIAL_BURST` is not set.
- No LLM call, no secrets in output, and Crew `hooks.json` is not changed.
- Non-sensitive calls still exit 0 without reading config, the network or the cooldown file.

**Scope:**
All inputs outside C are unaffected apart from the deny reason wording. This includes non-sensitive tool calls, first-time sensitive calls, different actions below the burst threshold, expired cooldowns, calls with a missing or corrupt denial record, and approvals. The only timing that changes is the end of the wait after an explicit, valid Deny.

## Hypothesized Root Cause

1. **No state between runs.** The Guard process is stateless. Nothing records that an action was denied, so nothing can refuse a repeat. This is the main cause.
2. **Retry-inviting reason text.** `CATALOG` entries end with "Ask again" or "Try again". The agent reads stderr and follows the hint.
3. **No bound on challenge creation.** `approve` has no rate or repeat check before `postChallenge` and `sendApproval`.
4. **Exact-hash cooldown only.** A cooldown keyed on one hash cannot see variations of the same intent, and nothing counts denials across actions. The Guard needs an aggregate count over the same record.
5. **Deny is local only.** `denyChallenge` writes to the Wallet store and calls no sender. The Relay response endpoint and the Guard poll loop carry one opaque `jws`, and the Seal defines only one JWS type (`CHALLENGE_JWS_TYP`) whose meaning is "approved". So there is no message by which a decline can travel or be verified.
6. **Not a cause: verification logic.** Signature, nonce and expiry checks for approvals are correct. They must not change.

## Correctness Properties

Property 1: Bug Condition - Repeated denied action or reached burst limit is refused without contacting the Owner

_For any_ sensitive call where the bug condition holds (isBugCondition returns true), the fixed Guard SHALL exit 2 immediately, SHALL make zero Relay calls and zero Owner notifications, and SHALL return a reason that contains "Do not retry on your own", does not contain "Ask again" and has at most 160 characters. The code SHALL be `owner_paused` when the burst limit is reached and `retry_cooldown` otherwise.

**Validates: Requirements 2.1, 2.2, 2.10**

Property 2: Preservation - Calls outside the cooldown and the burst limit follow the existing flow

_For any_ sensitive call where the bug condition does NOT hold (a first call, a different action below the burst threshold, an expired cooldown, or a missing, unreadable or corrupt record), the fixed Guard SHALL produce the same exit code, the same Relay calls and the same Owner notifications as the original Guard, preserving the approval flow, the 290 s budget and approvals exiting 0.

**Validates: Requirements 2.5, 2.6, 2.12, 3.1, 3.2, 3.3, 3.4, 3.6**

Property 3: Deny reasons never invite a retry

_For any_ deny code in `DENY_CODES` (including `retry_cooldown`, `owner_declined` and `owner_paused`) and any names list, `denyReason` SHALL return text that contains "Do not retry on your own", does not contain "Ask again", has at most 160 characters and has no control characters.

**Validates: Requirements 2.2, 2.7, 2.10**

Property 4: Denial records hold only hashes and times

_For any_ `tool_name` and `tool_input` (including secret-looking strings), the written `retry-denials.json` SHALL contain no substring of the raw tool name or input values. It SHALL contain only 64-character lowercase hex hashes and integer times, and only entries younger than the cooldown.

**Validates: Requirements 2.4**

Property 5: Canonical action key is stable

_For any_ `tool_input`, reordering object keys SHALL give the same Action_Hash. Changing the tool name or any value SHALL give a different Canonical_Json and hash input.

**Validates: Requirements 2.1, 3.1**

Property 6: Cooldown setting is validated like the other variables

_For any_ value of `TTT_GUARD_RETRY_COOLDOWN`, `loadGuardConfig` SHALL accept only an integer number of seconds from 1 to 86400, SHALL return `config_invalid` naming the variable otherwise, and SHALL use 600 when the variable is not set.

**Validates: Requirements 2.3**

Property 7: Burst limit pauses every sensitive call

_For any_ set of Denial_Records, any `denialBurst` B from 1 to 20 and any sensitive call (any tool name and any `tool_input`, including whitespace variations of denied actions) where at least B records are active at the call time, the fixed Guard SHALL exit 2 with `owner_paused`, with zero Relay calls and zero Owner notifications, before the binding is read and before any challenge is created.

**Validates: Requirements 2.10**

Property 8: owner_paused never extends the pause

_For any_ sequence of sensitive calls made while the burst limit is reached, the stored `retry-denials.json` SHALL stay unchanged by those calls, no `owner_paused` denial SHALL be recorded, and the pause SHALL end exactly when the number of active records drops below B.

**Validates: Requirements 2.10**

Property 9: Fewer denials than the threshold change nothing

_For any_ set of fewer than B active Denial_Records and any sensitive call that does not repeat a recorded action, the fixed Guard SHALL follow the normal approval flow with the same exit code, Relay calls and Owner notifications as the original Guard.

**Validates: Requirements 3.6**

Property 10: Burst setting is validated like the other variables

_For any_ value of `TTT_GUARD_DENIAL_BURST`, `loadGuardConfig` SHALL accept only an integer from 1 to 20, SHALL return `config_invalid` naming the variable otherwise, and SHALL use 3 when the variable is not set. For any other existing variable and value, the result SHALL be the same with and without the new variable.

**Validates: Requirements 2.11, 3.7**

Property 11: A valid decline ends the wait at once and is recorded

_For any_ challenge, Owner key and poll delay before the deadline, when the Relay delivers a decline that is signed by the bound Owner key for the same nonce, audience and purpose and is not expired, the fixed Guard SHALL exit 2 with `owner_declined` on that poll, SHALL NOT wait for the timeout, and SHALL record the denial so that the same action is refused during the cooldown and the denial counts toward the burst limit.

**Validates: Requirements 2.7, 2.8**

Property 12: An invalid decline is ignored

_For any_ decline that is unsigned, signed by a key other than the bound Owner key, malformed, for a different challenge, nonce or audience, or expired, the fixed Guard SHALL never exit 0, SHALL never return `owner_declined`, and SHALL end with `owner_no_answer` at the normal poll deadline.

**Validates: Requirements 2.9**

Property 13: A decline and an approval cannot be confused

_For any_ challenge and Owner key, a Decline SHALL fail `verifyChallengeResponse` and an Approval_Response SHALL fail `verifyChallengeDecline`. A JWS whose `typ` is the decline type but whose payload lacks `decision: "decline"`, or whose payload has `decision: "decline"` under the approval `typ`, SHALL fail both verifiers. No JWS SHALL pass both.

**Validates: Requirements 2.7, 2.9, 3.5**

Property 14: Wallet Deny is recorded first, is single-use and delivers a decline when it can

_For any_ pending challenge, `denyChallenge` SHALL record the outcome `denied` and its activity entry before any signing, SHALL leave the challenge unapprovable afterwards, and SHALL produce a decline signed by the Owner key and bound to the challenge nonce if and only if the outcome was recorded, the challenge is not expired and the unlock gate granted a signature. A cancelled unlock, a signing error or a Relay failure SHALL NOT undo the local denial.

**Validates: Requirements 2.7, 3.8**

Property 15: The approval path is unchanged

_For any_ Owner approval (a valid signed response), the Wallet SHALL sign and deliver exactly as before, and the Guard SHALL verify it and exit 0, with the same result as the original code.

**Validates: Requirements 3.5**

## Fix Implementation

### Changes Required

Assuming the root cause analysis is correct. Conventions followed: `core/` stays pure (no `node:*`, no `Date`, functions of 50 lines or fewer, enforced by `repo.architecture.test.ts`), I/O goes through `Fs` and `Clock` from `deps.ts`, strict TypeScript, and no custom crypto. The decline is signed and verified with the Seal's existing JWS helpers, not with new crypto.

**File**: `packages/guard/src/core/cooldown.ts` (new, pure)

1. **Canonical_Json.** `canonicalJson(value: unknown): string` sorts object keys recursively and keeps array order.
2. **Record model.** `type DenialRecord = { h: string; at: number }`. `parseDenials(text: string): DenialRecord[]` is total. It returns `[]` for invalid JSON, wrong version or shape, and drops entries that are not a 64-char lowercase hex hash with a finite integer time.
3. **Decision helpers.** `activeDenials(records, now, cooldownMs)` drops entries older than the cooldown and entries from the future (clock skew, so a bad clock cannot extend a block). `isCoolingDown(records, hash, now, cooldownMs): boolean`. `addDenial(records, hash, now, cap)` replaces an existing entry for the same hash, appends the new one and keeps the newest 256. `serializeDenials(records): string` writes `{"version":1,"entries":[...]}`.
4. **Burst helper.** `isPaused(records, now, cooldownMs, burst): boolean` is true when `activeDenials(...).length >= burst`. The 256 cap is above the largest burst (20), so the cap never hides a burst. The record file format does not change, so existing files keep working.

**File**: `packages/guard/src/cooldown.ts` (new, edge)

5. **Hashing.** `actionHash(toolName, toolInput): string` uses `createHash('sha256')` from `node:crypto` on `JSON.stringify([toolName, canonicalJson(toolInput)])`, returned as hex. It lives outside `core/` because `core/` may not import `node:*`.
6. **Store access.** `loadDenials(fs, storeDir)` reads `<store>/retry-denials.json` with `fs.readFile(path, MAX_DENIALS_BYTES)` (64 KiB) and returns `[]` on any error. `recordDenial(fs, storeDir, hash, now, cooldownMs)` reads, prunes, adds, calls `fs.mkdirp(dir, 0o700)` and `fs.writeFileAtomic(path, text, 0o600)` (temp file, then rename). It never throws and ignores write errors. The path comes from `resolveStoreDir` and `joinPath` in `keystore.ts`.

**File**: `packages/guard/src/config/types.ts`, `guard-config.ts`, `index.ts`

7. **Cooldown setting.** Add `VAR_RETRY_COOLDOWN = 'TTT_GUARD_RETRY_COOLDOWN'`, include it in `CONFIG_VARIABLES`, and add `retryCooldownSeconds: number` to `GuardConfig`.
8. **Cooldown validation.** In `loadGuardConfig`, an unset or empty value gives 600 (`DEFAULT_RETRY_COOLDOWN_SECONDS`). Otherwise the value must match `/^\d{1,6}$/` and be between 1 and 86400. Anything else pushes the variable name onto `invalid`, which yields `config_invalid` like the other variables. The value is a number, so it is never printed as a secret.
9. **Burst setting.** Add `VAR_DENIAL_BURST = 'TTT_GUARD_DENIAL_BURST'`, include it in `CONFIG_VARIABLES`, and add `denialBurst: number` to `GuardConfig`. Add constants `DEFAULT_DENIAL_BURST = 3`, `MIN_DENIAL_BURST = 1` and `MAX_DENIAL_BURST = 20`.
10. **Burst validation.** It follows the cooldown rule in item 8. An unset or empty value gives 3. Otherwise the value must match `/^\d{1,2}$/` and be between 1 and 20. Anything else (`0`, `21`, `-1`, `1.5`, `abc`, `3 `) pushes `TTT_GUARD_DENIAL_BURST` onto `invalid`, so the result is `config_invalid` naming the variable, and `missing` and `invalid` for other variables are reported as today. The new variable is optional, so no existing configuration becomes invalid and no other validation rule changes.

**File**: `packages/guard/src/core/deny.ts`

11. **New codes.** Add three codes to `DENY_CODES`, each with a catalog entry:
    - `retry_cooldown`: "Denied again: your owner did not approve this exact action a few minutes ago. Do not retry on your own; ask your owner first." (125 characters).
    - `owner_declined`: "Denied: your owner pressed Deny, so no ghost let this action through. Do not retry on your own; ask your owner first." (117 characters).
    - `owner_paused`: "Denied: your owner declined several requests in a row, so new requests are paused for a few minutes. Do not retry on your own; ask your owner first." (148 characters, the exact text of requirement 2.10 minus the quotes).
12. **Reword the catalog.** Replace every trailing "Ask again", "Try again", "Try the action again" and "... and try again" with "Do not retry on your own; ask your owner first." (47 characters), shortening the first clause where needed to stay within 160. Fix-the-setting hints stay in a short form, for example "Denied: the guard settings file is unreadable or invalid. Fix it. Do not retry on your own; ask your owner first." Keep the Halloween phrases ("no ghost let this action through", "looks like a mask"). For `named` entries, the existing loop that drops names until the text fits keeps working. Add a test that every named variant also fits.
13. **Property guard.** Export `RETRY_HINT = 'Do not retry on your own'` for tests.

**File**: `packages/seal/src/challenge.ts` and `packages/seal/src/index.ts` (additive)

14. **Decline type and payload.** Export `CHALLENGE_DECLINE_JWS_TYP = 'ttt-challenge-decline+jws'`. The decline payload is `{ nonce, aud, purpose, decision: 'decline' }`. The approval `typ` and payload stay as they are.
15. **Sign.** `signChallengeDecline({ ownerKey, challenge }): Promise<Result<ChallengeResponse>>` has the same input checks as `signChallenge` and signs with `signJws(ownerKey, payload, { typ: CHALLENGE_DECLINE_JWS_TYP })`.
16. **Verify.** `verifyChallengeDecline({ response, challenge, ownerKey }, ctx): Promise<Result<{ nonce: string }>>` runs the same order as `verifyChallengeResponse` (signature, `typ` equal to the decline type, expiry, nonce, audience and purpose, `decision === 'decline'`, then `nonceStore.consume`). It returns the same failure reasons, so `denyCodeForSealFailure` stays valid.
17. **No confusion.** `verifyChallengeResponse` already rejects any `typ` other than `CHALLENGE_JWS_TYP` with `invalid_signature`, so a decline fails as an approval before the nonce is touched. `verifyChallengeDecline` rejects the approval `typ` the same way. The `decision` claim is a second, independent barrier. The two verifiers may share a private helper only if the existing approval tests pass unchanged. Otherwise they stay separate functions.

**File**: `packages/guard/src/core/answer.ts` (new, pure)

18. **Routing.** `answerKind(jws: string): 'decline' | 'approval'` decodes the first JWS segment with `atob` and `JSON.parse`, and returns `'decline'` only when the header `typ` equals `ttt-challenge-decline+jws`. It never throws and returns `'approval'` for anything else, so malformed input follows today's approval path and its existing denial. The result is only used to choose a verifier. The decision always comes from the Seal verifier, so a forged `typ` gains nothing.

**File**: `packages/guard/src/guard.ts`

19. **State.** Extend `State` with `actionHash?: string`, `storeDir?: string` and `cooldownMs?: number`.
20. **Order of checks in `sensitiveFlow`.** After `loadConfig` succeeds: (a) compute the hash and store directory and call `loadDenials`; (b) if `isPaused(records, now, cooldownMs, config.denialBurst)`, return `deny('owner_paused')`; (c) else if `isCoolingDown(records, hash, now, cooldownMs)`, return `deny('retry_cooldown')`; (d) `loadOwnerBinding`; (e) `approve`. The burst check comes before the same-action check, so when both apply the result is `owner_paused`. Both checks come before the binding and `approve`, so there is no `postChallenge` and no `sendApproval`. A call that also fails config or binding keeps the earlier config error, or gets the cooldown or pause code before the binding error. All results still go through `finish`, so the decision log gets a deny entry and the reason is redacted as usual.
21. **Decline handling in `approve`.** After `awaitResponse` returns a `jws`, `answerKind(jws)` chooses the path. `'approval'` calls `verifyAnswer` exactly as today. `'decline'` calls a new `verifyDecline`, which uses a fresh `InMemoryNonceStore`, `within(clock, VERIFY_TIMEOUT_MS, ...)` and `verifyChallengeDecline` with the Guard's own challenge and the bound Owner key. A valid decline returns `deny('owner_declined')`. Any failure, timeout or exception returns the ignored result.
22. **Ignored decline.** The Relay deletes a challenge when it delivers the response, so later polls would answer 404 and `nextPollAction` would deny with `relay_bad_answer`. To meet "keep waiting until `owner_no_answer`", the ignored result does not poll again. It calls `clock.sleep(pollDeadline(startedAt, challenge.expiresAt) - clock.now())` (skipped when not positive) and then returns `deny('owner_no_answer')`. The 288 s watchdog still bounds the wait. No approval can arrive in that time because the Relay already holds no response for this challenge, so nothing is lost by not polling.
23. **Record after denial.** In `finish`, when the run is sensitive, the outcome is exit 2, `state.actionHash` is set and the code is in `COOLDOWN_CODES`, call `recordDenial` before `recordDecision`. `COOLDOWN_CODES` are the denials that follow an Owner request: `owner_no_answer`, `owner_declined`, `signature_mismatch`, `response_expired`, `response_mismatch`, `response_rejected`. Faults of the Guard or Relay (`relay_*`, `notify_failed`, `config_*`, `binding_*`, `internal_*`, `time_budget`), `retry_cooldown` and `owner_paused` are not recorded. This keeps a Relay outage from blocking retries and keeps repeat refusals and the pause from extending themselves. The write is awaited but its failure is ignored, and it takes one small file write, which fits in the margin between the 288 s watchdog and the 290 s limit.
24. **Docs.** Add `TTT_GUARD_RETRY_COOLDOWN` and `TTT_GUARD_DENIAL_BURST` to `packages/guard/guard.env.example` and the variable table in `packages/guard/README.md`. Describe the pause and the signed decline there. Note the `retry-denials.json` file and add a line to `docs/kiro-usage.md` for this spec.

**File**: `apps/wallet/src/flows/challenge.ts`

25. **New `denyChallenge`.** Signature `denyChallenge(c: PendingChallenge, deps: SigningDeps): Promise<DenyResult>` with `DenyResult = { recorded: 'recorded' | 'not_pending' | 'failed'; decline?: ChallengeResponse }`. Steps:
    1. `recordOutcome(c, 'denied', deps)` first, exactly as today. If the result is not `'recorded'`, return without a decline. This keeps requirement 3.8: the local record and activity entry are written, and the challenge cannot be approved afterwards.
    2. If `isExpired(c, deps.clock())`, return without a decline. The Guard would ignore it.
    3. `deps.gate.request(['challenge'])`. If it is not granted (cancelled, failed), return without a decline.
    4. `createOwnerSigner({ grant, step: 'challenge', ... })` then `signChallengeDecline({ ownerKey: signer, challenge: c })`. On an error or a throw, release the grant as `approveChallenge` does and return without a decline.
    5. Return `{ recorded: 'recorded', decline }`.
26. **Why record first.** If a signing or delivery step fails, the challenge is already denied locally, so it can never be approved. This is the opposite order of `approveChallenge`, which signs first so that an approval is released only after the write succeeds. For a decline there is nothing dangerous to release, so the safe order is to record first.
27. **Unlock cost.** The decline needs the Owner key, so Deny now asks for the same unlock as Approve (`gate.request(['challenge'])`). Cancelling the unlock still completes the Deny locally. In that case no decline is sent and the Guard ends with `owner_no_answer` as it does today. This is a visible change: Deny used to need no unlock. The existing Wallet tests that assert "Deny makes no unlock and no network call" are updated.

**File**: `apps/wallet/src/ui/screens/Challenges.tsx` and `apps/wallet/src/flows/relay.ts`

28. **Deliver the decline.** The Deny handler calls the new `denyChallenge`, sets the decision to `denied`, stores `result.decline` in the same ref and reuses the existing `deliver` function, which calls `postRelayResponse(services.fetch, relay.origin, relay.id, decline)`. `postRelayResponse` is unchanged: it posts `{ jws }` to `/v1/challenges/:id/response` and succeeds only on 202. A failed delivery shows the existing retry control, which resends the same decline without signing again. A 409 `already_answered` or a 404 is a rejected delivery and leaves the local denial in place.
29. **Texts.** Add short Wallet texts for "Telling the agent no..." and "The agent knows you said no.", in the existing `text.challenge` group and in the Halloween tone. Delivery failure reuses `relayFailureMessage`.

**File**: `apps/relay` (no change)

30. The Relay keeps one opaque `jws` per challenge and answers 202, then 409 for a second post. It cannot tell a decline from an approval and must not try. Trust comes only from the Guard's verification. The existing limit that the first posted body wins is unchanged. A third party that holds the challenge id can already fill the slot with junk today, and a junk body is handled as described above (approval path: existing denial, decline path: ignored until the deadline).

### Design Decisions and Limits

- **Where to check.** After config (needs the store path, cooldown and burst) and before binding and challenge creation. A call that would also fail binding gets `owner_paused` or `retry_cooldown`. All exit 2.
- **Burst before same-action.** When a call is both a repeat and inside a reached burst limit, the code is `owner_paused`, because the pause is the broader rule and the bug condition states it that way.
- **Burst counts entries, not calls.** `addDenial` replaces the same hash, so the count is the number of distinct recorded actions in the window. Because the same action is refused during the cooldown, repeats cannot inflate the count.
- **Pause length.** The pause ends when the oldest of the counted records leaves the window, at most one cooldown after the Bth newest denial. The message says "a few minutes", which is true for the default 10 minutes and is not changed by the setting.
- **Hash only.** The record never holds the command. A short, guessable command could be confirmed by hashing guesses, so the file uses mode 0600 in the Owner's store folder. A keyed hash would need a secret and goes beyond the SHA-256 requirement. Variations of a command are not normalised on purpose: the burst limit covers them without guessing what is "the same".
- **Parallel runs.** Two Guard processes writing at once can lose one entry (last rename wins). The only effect is one extra normal approval request, which still needs the Owner's signature.
- **Clock.** Times come from `deps.clock.now()`, so tests use the virtual clock.
- **Decline is advisory to the user, strict to the verifier.** A decline can only shorten the wait and add a denial. It can never produce exit 0, so a forged or replayed decline cannot grant anything. The worst a valid-looking junk body can do is end the wait with `owner_no_answer`.
- **Seal change.** The decline format needs a new additive Seal API. No approval code or format changes. This crosses the usual one-spec-per-package rule, so the work is listed in this spec's tasks and documented in `docs/kiro-usage.md`.

## Testing Strategy

### Validation Approach

First surface counterexamples on the unfixed code with the existing e2e harness (`src/e2e/harness.ts`: real Relay, Seal and `runGuard` on a virtual clock, with `wallet-double.ts` and `telegram-double.ts`). Then verify the fix and preservation. Test files sit next to the code. Files that use fast-check are named `*.property.test.ts`. Run with `pnpm --filter @trick-or-trust/guard test`, `pnpm --filter @trick-or-trust/seal test`, `pnpm --filter @trick-or-trust/wallet test` and the matching `typecheck` scripts. No `npx`.

### Exploratory Bug Condition Checking

**Goal**: Show the bug before the fix and confirm the root cause (no state between runs, Deny local only, exact-hash key).

**Test Plan**: In the harness, run `runGuard` twice with the same `Bash` call and the Owner silent, advancing the virtual clock to about 285 s between runs. Count Relay challenge posts and Telegram messages. Then run Deny and variation scenarios. Run all on the UNFIXED code.

**Test Cases**:
1. **Timeout then retry**: first run denies with `owner_no_answer`. Second run posts a second challenge and sends a second message (will fail on unfixed code, which should show 1 post and 1 message).
2. **Reordered keys**: same input with different key order is also asked again (will fail on unfixed code).
3. **Reason text**: `denyReason('owner_no_answer')` contains "Ask again" (will fail on unfixed code).
4. **Wrong-signature response then retry**: an impostor answer gives `signature_mismatch`, and the retry asks the Owner again (may fail on unfixed code, depending on the Wallet double).
5. **Deny sends nothing**: call `denyChallenge` with a fetch spy and observe zero requests, and observe that the Guard run waits for the full timeout (will fail on unfixed code, which should show a Relay response post and an early deny).
6. **Variations**: record three denials, then send `echo hola`, `echo hola ` and `echo  hola`. Each one creates a challenge and a message (will fail on unfixed code).

**Expected Counterexamples**:
- Relay challenge count and Owner message count grow with every retry or variation.
- The Guard ends a Deny with `owner_no_answer` after the full wait.
- Cause: no persisted denial and no check before `approve`, no aggregate count, no decline message. Reason text is a further cause.

### Fix Checking

**Goal**: For all inputs where the bug condition holds, the fixed Guard gives the expected behavior.

**Pseudocode:**
```
FOR ALL X WHERE isBugCondition(X) DO
  result := runGuard_fixed(X)
  ASSERT result.exitCode = 2
         AND relayCalls(result) = 0
         AND ownerNotifications(result) = 0
         AND NOT contains(result.reason, "Ask again")
         AND contains(result.reason, "Do not retry on your own")
         AND length(result.reason) <= 160
         AND (burstReached(X) IMPLIES result.code = "owner_paused")
         AND (result.code = "owner_paused" IMPLIES NOT recorded(result))
END FOR

FOR ALL Y WHERE isDeclineBugCondition(Y) DO
  D := wallet_fixed(Y).decline          // when unlock granted and not expired
  result := runGuard_fixed(poll delivers D)
  ASSERT result.exitCode = 2 AND result.code = "owner_declined"
         AND result returned on delivery of D, before owner_no_answer
         AND recorded(result)
END FOR

FOR ALL D WHERE unsigned(D) OR wrongKey(D) OR wrongNonce(D) OR expired(D) OR malformed(D) DO
  result := runGuard_fixed(poll delivers D)
  ASSERT result.code = "owner_no_answer" AND result.code != "owner_declined"
END FOR
```

### Preservation Checking

**Goal**: For all inputs where the bug condition does not hold, exit code, Relay calls and Owner notifications match the original.

**Pseudocode:**
```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT runGuard_original(X).exitCode = runGuard_fixed(X).exitCode
         AND relayCalls(runGuard_original(X)) = relayCalls(runGuard_fixed(X))
         AND ownerNotifications(runGuard_original(X)) = ownerNotifications(runGuard_fixed(X))
END FOR

FOR ALL Z WHERE Z is an Owner approval DO
  ASSERT wallet_original(Z) = wallet_fixed(Z) AND guard_original(Z) = guard_fixed(Z)
END FOR
```

**Testing Approach**: Property-based testing fits because it generates many tool names, inputs, times, record sets and corrupt record contents, and catches edge cases that hand-written examples miss.

**Test Plan**: Record the behavior of the unfixed Guard and Wallet for first calls, different actions, approvals and failures, then assert the same results after the fix.

**Test Cases**:
1. **First call and different action**: approval flow is unchanged, including approval exit 0.
2. **Expired cooldown**: a repeat at cooldown + 1 s goes through the normal flow, and the old entry is pruned.
3. **Missing, unreadable, corrupt or oversized record**: normal flow with zero counted denials (2.5, 2.12).
4. **Below the threshold**: with B - 1 active records and a new action, the normal flow runs (3.6).
5. **Non-sensitive call**: exit 0 with no config read, no network and no cooldown file access.
6. **Budget and log**: 288 s watchdog and decision log fields are unchanged.
7. **Approval path**: Wallet `approveChallenge` and `approveChallengeWithMandate` outputs, the posted body and the Guard exit 0 are unchanged (3.5).
8. **Config**: every existing variable and value gives the same `loadGuardConfig` result with `TTT_GUARD_DENIAL_BURST` unset (3.7).
9. **Local Deny**: `recordChallengeOutcome` state and activity entry are the same as before, and a later `approveChallenge` returns `already_decided` (3.8).

### Unit Tests

- `core/cooldown.test.ts`: `canonicalJson` (key order, nested objects, arrays), `parseDenials` on garbage, `activeDenials` (expiry, future times), `isCoolingDown` boundaries at cooldown - 1 ms, exactly the cooldown, and cooldown + 1 ms, `addDenial` replacement and the 256 cap, and `isPaused` at B - 1, B and B + 1 active records and with a corrupt file (zero).
- `cooldown.test.ts` with the in-memory `Fs`: write is atomic (`writeFileAtomic`), the file mode is 0600, read errors return `[]`, and write errors do not throw.
- `core/deny.test.ts` and `messages.catalog.test.ts`: every code, plain and named, contains "Do not retry on your own", has no "Ask again" and is at most 160 characters. `retry_cooldown`, `owner_declined` and `owner_paused` have the specified texts.
- `config/config.test.ts`: cooldown default 600 and burst default 3, valid values (burst 1 and 20), and invalid values (`0`, `21`, `-1`, `1.5`, `abc`, `3 `) give `config_invalid` with the variable name. Both settings also work from the env file.
- `guard.test.ts`: `COOLDOWN_CODES` only record (including `owner_declined`), and `relay_unavailable`, `retry_cooldown` and `owner_paused` do not.
- `packages/seal/src/challenge-decline.test.ts`: sign and verify a decline, the exact header `typ` and payload, expiry, wrong nonce, wrong audience, wrong key, nonce reuse.
- `core/answer.test.ts`: `answerKind` for a decline, an approval, a JWS with another `typ`, and garbage (never throws).
- `guard.flows.test.ts`: a valid decline gives `owner_declined`, an invalid decline waits until the deadline and gives `owner_no_answer` with no further poll after delivery, and an approval still exits 0.
- Wallet `flows/challenge.test.ts` (update): Deny records first, then asks the gate, signs and returns a decline. A cancelled gate, an expired challenge, a `not_pending` record and a signing error return no decline. Update the existing assertions that Deny makes no unlock call.
- Wallet `ui/screens/challenges.test.tsx` (update): Deny posts one decline to the Relay with the Owner's `jws`, shows the sent and failed states, retries the same body, and a failed delivery keeps the local `denied` state.

### Property-Based Tests

- `core/cooldown.property.test.ts`: Property 5 (key-order stability), `isCoolingDown(addDenial(r, h, t), h, t + d)` is true exactly when `d < cooldown`, and `isPaused` is true exactly when the number of active records is at least B, for random records, times, cooldowns and B. Any text passed to `parseDenials` never throws.
- `core/deny.property.test.ts` (extend): Property 3 over all codes, including the new ones, and random names.
- `cooldown.record.property.test.ts`: Property 4, with random tool names and inputs including token-like strings. The written file contains none of the raw values.
- `config/config-validation.property.test.ts` (extend): Properties 6 and 10, including that other variables validate identically with and without the new one.
- `guard.cooldown.property.test.ts`: Properties 1 and 2 with generated tool calls, delays and record contents, using the harness fakes and counting Relay and Telegram calls.
- `guard.burst.property.test.ts`: Properties 7, 8 and 9. Generate B, record sets and whitespace or key-order variations of denied actions. Check `owner_paused`, zero Relay calls and messages, an unchanged record file after paused calls, the exact end of the pause as the clock advances, and the unchanged flow below the threshold.
- `packages/seal/src/challenge-decline.property.test.ts`: Property 13 over random challenges and keys, including mixed `typ` and payload combinations. Also check that approval verification results are identical to the original for random inputs.
- `core/answer.property.test.ts`: `answerKind` never throws on any string.
- `guard.decline.property.test.ts`: Properties 11 and 12. Generate valid declines at random poll delays and invalid ones (unsigned, wrong key, wrong nonce, wrong audience, expired, malformed, an approval, truncated), and check the code, the time of the result and the recorded entry.
- `apps/wallet/src/flows/challenge.decline.property.test.ts`: Properties 14 and 15. Generate challenges, clock offsets and gate outcomes (granted, cancelled, failed). Check the local state and activity, that a later approve fails, and that a decline is returned only when allowed and verifies with the Seal against the Owner key.

### Integration Tests

- `e2e/guard.e2e.test.ts` (extend): the counterexample from the bug report. First run times out (`owner_no_answer`), second run 285 s later exits 2 with zero new Relay posts and zero new messages, third run after the cooldown asks the Owner again and a valid signature returns exit 0.
- Impostor answer then immediate retry: refused with `retry_cooldown`.
- Approve flow after a different denied action: the approval is not affected.
- Decision log: the `retry_cooldown`, `owner_declined` and `owner_paused` denials are logged with the new reasons and no `tool_input`.
- Explicit Deny: `wallet-double` gets a `decline()` that posts a real signed decline. The run ends with `owner_declined` within a few virtual seconds, the same call afterwards gives `retry_cooldown`, and a stale approval post gets 409.
- Burst: three different denied actions, then three whitespace variations all give `owner_paused` with zero new Relay posts and zero messages. After the oldest record leaves the window, the next call asks the Owner again.
- Invalid declines (wrong key, wrong nonce, expired, malformed, an approval used as a decline) end with `owner_no_answer` at the deadline, and no later valid approval can be accepted because the Relay has delivered and deleted the challenge.
- `wire-relay.contract.property.test.ts` (extend): the Relay accepts a decline body `{ jws }` unchanged and stays opaque.
- `docs.test.ts`: README and `guard.env.example` list `TTT_GUARD_RETRY_COOLDOWN` and `TTT_GUARD_DENIAL_BURST`.
