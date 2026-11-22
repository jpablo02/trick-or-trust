# Bugfix Requirements Document

## Introduction

The Guard (`packages/guard`) lets an agent trigger unlimited approval requests to the Owner for the same sensitive action. In a real run with Kiro Crew over Telegram, the Owner asked "run echo hola desde telegram" and did not answer. After about 280 s the Guard denied with exit 2 and the text "Denied: the owner did not answer in time, so no ghost let this action through. Ask again." The agent then retried the same tool call on its own, and the Guard sent a new approval request to the Owner.

A compromised or prompt-injected agent can repeat this until the Owner approves out of habit or tiredness (approval fatigue, also called MFA fatigue or push bombing). The "Ask again" text in several deny reasons also invites the retry. Two further gaps were found in review. First, an explicit Deny in the Wallet never reaches the Guard: `denyChallenge` in `apps/wallet/src/flows/challenge.ts` only records the outcome in the local store and sends nothing to the Relay, so the Guard keeps polling until `owner_no_answer` (about 280 s) even though the Owner already pressed Deny. The Relay (`POST /v1/challenges/:id/response`) stores only an opaque `jws` string and the Wallet's only sender (`postRelayResponse` in `apps/wallet/src/flows/relay.ts`) is used for approvals, so today no decline can be carried. Second, the cooldown is keyed on the exact action, so an agent can resend small variations (`echo hola`, `echo hola `, `echo  hola`) and each one notifies the Owner.

The fix adds a retry cooldown after a denial, changes the deny reasons so they tell the agent not to retry on its own, delivers an explicit Deny to the Guard as a signed decline, and adds a burst limit that pauses all new sensitive calls after several recent denials. The action itself still needs the Owner's signature, so the Guard stays fail closed.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN a tool call was denied (Owner did not answer in time, or the Owner chose Deny) and the agent sends the same call again (same tool name and same canonical tool_input) THEN the system creates a new challenge, contacts the Relay and notifies the Owner again, with no limit on repetitions.

1.2 WHEN the Guard denies a tool call THEN the system gives a deny reason that invites a retry (for example "Ask again" or "Ask again to get a fresh request"), so the agent retries automatically.

1.3 WHEN the Owner presses Deny in the Wallet THEN the system only records the outcome locally and sends nothing to the Relay, so the Guard keeps waiting until `owner_no_answer` (about 280 s) and the agent cannot learn that the Owner declined.

1.4 WHEN the agent resends the same action with small variations (for example `echo hola`, `echo hola `, `echo  hola`) THEN the system treats each variation as a new action, because the cooldown is keyed on the exact action hash, and notifies the Owner for each one, with no overall limit on recent denials.

### Expected Behavior (Correct)

2.1 WHEN the same action (same tool name and same canonical tool_input) arrives within the retry cooldown after a denial THEN the system SHALL deny immediately with exit 2, SHALL NOT contact the Relay and SHALL NOT notify the Owner. The deny reason SHALL be a message such as "Denied again: your owner did not approve this exact action a few minutes ago. Do not retry on your own; ask your owner first."

2.2 WHEN the Guard denies a tool call for any reason THEN the system SHALL give a deny reason that tells the agent not to retry automatically (for example "Do not retry on your own; ask your owner first."), SHALL NOT use "Ask again" wording, SHALL keep the reason within the existing 160-character limit and SHALL keep the friendly Halloween tone.

2.3 WHEN TTT_GUARD_RETRY_COOLDOWN is set in guard.env THEN the system SHALL use it as the cooldown in seconds, validated like the other Guard variables. WHEN it is not set THEN the system SHALL use a cooldown of 10 minutes.

2.4 WHEN the Guard records a denial THEN the system SHALL store only the SHA-256 hash of the action (tool name plus canonical tool_input) and the denial time, in the agent store folder. The system SHALL NOT store the raw command or any part of the tool_input, SHALL write the record atomically (temp file, then rename) and SHALL prune expired entries.

2.5 WHEN the denial record is missing, unreadable or corrupt THEN the system SHALL continue with the normal approval flow, so the action still needs the Owner's signature.

2.6 WHEN the cooldown has expired for an action THEN the system SHALL send that same action through the normal approval flow again.

2.7 WHEN the Owner presses Deny in the Wallet THEN the system SHALL deliver a signed decline through the Relay, signed with the Owner key and bound to the same challenge and nonce as the request. The Guard SHALL verify the decline like an approval (same challenge, nonce, expiry and Owner key) and, when it is valid, SHALL deny immediately with exit 2 and the new code `owner_declined`, without waiting for `owner_no_answer`. The deny reason SHALL follow 2.2.

2.8 WHEN the Guard denies with `owner_declined` THEN the system SHALL record the denial for the cooldown exactly like any other denial (2.1, 2.4), so the same action is denied immediately during the cooldown and the denial counts toward the burst limit (2.9).

2.9 WHEN a decline is unsigned, signed by a key other than the bound Owner key, malformed, for a different challenge or nonce, or expired THEN the system SHALL ignore it: the Guard SHALL keep waiting and SHALL end with the normal timeout (`owner_no_answer`), never with `owner_declined` and never with an approval.

2.10 WHEN 3 or more recorded denials (for any actions) fall inside the cooldown window THEN the system SHALL deny every new sensitive call immediately with exit 2 and the new code `owner_paused`, with the reason "Denied: your owner declined several requests in a row, so new requests are paused for a few minutes. Do not retry on your own; ask your owner first.", SHALL NOT contact the Relay and SHALL NOT notify the Owner, until enough denials leave the window for the count to drop below the threshold. A call denied by `owner_paused` SHALL NOT be recorded as a new denial, so the pause cannot extend itself.

2.11 WHEN TTT_GUARD_DENIAL_BURST is set in guard.env THEN the system SHALL use it as the burst threshold, validated like the other Guard variables as an integer from 1 to 20. WHEN it is not set THEN the system SHALL use 3. WHEN it is set to a value outside that range or not an integer THEN the system SHALL reject the configuration the same way it rejects other invalid variables.

2.12 WHEN the denial record is missing, unreadable or corrupt THEN the system SHALL count zero recorded denials for the burst limit and SHALL continue with the normal approval flow (consistent with 2.5).

### Unchanged Behavior (Regression Prevention)

3.1 WHEN a request is the first of its kind, or a different action (different tool name or different canonical tool_input) from any recently denied one THEN the system SHALL CONTINUE TO follow the normal approval flow exactly as it does today.

3.2 WHEN the Owner approves an action THEN the system SHALL CONTINUE TO exit 0, and WHEN any error occurs THEN the system SHALL CONTINUE TO deny with exit 2.

3.3 WHEN the Guard runs THEN the system SHALL CONTINUE TO respect the 290 s time budget and SHALL CONTINUE TO use the same Relay protocol, Wallet, binding and decision log as today.

3.4 WHEN the Guard runs THEN the system SHALL CONTINUE TO never call an LLM, never print secrets, and leave the Crew hooks.json unchanged.

3.5 WHEN the Owner approves a challenge in the Wallet THEN the system SHALL CONTINUE TO sign and deliver the approval through the existing Relay path unchanged, and the Guard SHALL CONTINUE TO verify it and exit 0 as today.

3.6 WHEN fewer than the burst threshold of denials are recorded in the cooldown window and the call is not a repeat of a denied action THEN the system SHALL CONTINUE TO follow the normal approval flow.

3.7 WHEN the Guard has no TTT_GUARD_DENIAL_BURST set THEN the system SHALL CONTINUE TO accept every other existing variable and value exactly as today.

3.8 WHEN the Owner presses Deny THEN the Wallet SHALL CONTINUE TO record the outcome locally and the challenge SHALL CONTINUE TO be single-use (a denied challenge cannot later be approved).

## Bug Condition

```pascal
FUNCTION isBugCondition(X)
  INPUT: X of type ToolCallRequest
  OUTPUT: boolean

  // (a) X repeats an action that was denied less than the cooldown ago
  // (b) X arrives while the burst limit is reached (any actions)
  RETURN (EXISTS d IN DenialHistory WHERE
            d.actionHash = SHA256(X.toolName, canonical(X.toolInput))
            AND X.time - d.deniedAt < Cooldown)
         OR COUNT(d IN DenialHistory WHERE X.time - d.deniedAt < Cooldown) >= DenialBurst
END FUNCTION
```

```pascal
FUNCTION isDeclineBugCondition(Y)
  INPUT: Y of type OwnerDecision
  OUTPUT: boolean

  // The Owner pressed Deny on a pending challenge
  RETURN Y.kind = "deny" AND Y.challenge.state = "pending"
END FUNCTION
```

```pascal
// Property: Fix Checking - Repeated Denied Action or Burst Limit
FOR ALL X WHERE isBugCondition(X) DO
  result <- guard'(X)
  ASSERT result.exitCode = 2
         AND relayCalls(result) = 0
         AND ownerNotifications(result) = 0
         AND NOT contains(result.reason, "Ask again")
         AND contains(result.reason, "Do not retry on your own")
         AND length(result.reason) <= 160
         AND (burstReached(X) IMPLIES result.code = "owner_paused")
         AND (result.code = "owner_paused" IMPLIES NOT recorded(result))
END FOR
```

```pascal
// Property: Fix Checking - Burst Limit Covers Variations
FOR ALL H WHERE COUNT(denials in cooldown window of H) >= DenialBurst DO
  FOR ALL X of any sensitive action, including whitespace variations of denied actions DO
    ASSERT guard'(X).code = "owner_paused" AND relayCalls = 0 AND ownerNotifications = 0
  END FOR
END FOR
```

```pascal
// Property: Fix Checking - Explicit Deny Reaches the Guard
FOR ALL Y WHERE isDeclineBugCondition(Y) DO
  wallet'(Y) delivers decline D through the Relay
         WHERE D is signed by the Owner key AND bound to Y.challenge.nonce
  result <- guard'(poll delivers D)
  ASSERT result.exitCode = 2
         AND result.code = "owner_declined"
         AND result is returned on delivery of D, not at the owner_no_answer timeout
         AND recorded(result) = true
END FOR
```

```pascal
// Property: Fix Checking - Invalid Decline Is Ignored
FOR ALL D WHERE D is unsigned OR wrongKey(D) OR wrongNonce(D) OR expired(D) OR malformed(D) DO
  result <- guard'(poll delivers D)
  ASSERT result.code != "owner_declined" AND result.exitCode = 2 only via "owner_no_answer"
         AND the Guard kept waiting until the timeout
END FOR
```

```pascal
// Property: Fix Checking - Deny Reasons
FOR ALL X WHERE guard'(X).exitCode = 2 DO
  ASSERT NOT contains(guard'(X).reason, "Ask again")
         AND contains(guard'(X).reason, "Do not retry on your own")
         AND length(guard'(X).reason) <= 160
END FOR
```

```pascal
// Property: Preservation Checking
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT guard(X).exitCode = guard'(X).exitCode
         AND relayCalls(guard(X)) = relayCalls(guard'(X))
         AND ownerNotifications(guard(X)) = ownerNotifications(guard'(X))
END FOR
```

```pascal
// Property: Preservation Checking - Approval Path
FOR ALL Z WHERE Z is an Owner approval (valid signed response) DO
  ASSERT wallet(Z) = wallet'(Z) AND guard(Z) = guard'(Z)
END FOR
```

Preservation compares the exit code, Relay calls and Owner notifications. It does not compare the deny reason text, which changes by design (2.2), nor the timing of a denial after an explicit Deny, which changes by design (2.7). A missing, unreadable or corrupt denial record counts as no matching denial and zero recorded denials, so those inputs fall under preservation.

**Counterexample:** the same `Bash` call `echo hola desde telegram` sent twice, 285 s apart. The first call is denied by timeout. Today the second call creates a new challenge and notifies the Owner again. After the fix it is denied immediately with exit 2.

**Counterexample (explicit Deny):** the Owner presses Deny on the challenge for `echo hola desde telegram`. Today the Wallet sends nothing and the Guard waits about 280 s for `owner_no_answer`. After the fix the Wallet delivers a signed decline and the Guard denies immediately with `owner_declined`.

**Counterexample (variations):** after three denials in the window, the agent sends `echo hola`, `echo hola ` and `echo  hola`. Today each one is a new action and notifies the Owner. After the fix each one is denied immediately with `owner_paused`, with no Relay call and no notification.
