# Bugfix Requirements Document

## Introduction

A live run on 2026-11-27 (real Wallet, Telegram, Crew and the Library on `http://localhost:8790`, Base Sepolia test USDC only) is recorded in `docs/threat-model.md`, section "Live verification record (2026-11-27)". The run confirmed the payment design and exposed ten defects. One is severe: the Guard command path redacts every non-empty `guard.env` value, so with `TTT_GUARD_DEV=1` every `1` in a command shown to the Owner became `[redacted]`. `--max-amount 10000` appeared as `--max-amount [redacted]0000` in Telegram and on the Wallet approval screen, with no warning. The Owner could approve a command whose text was not what the agent would run.

The other nine are setup, usability and wording defects, plus one flaky root `pnpm test`.

Branch: `fix/live-run-findings`. Constraints for every clause below: English only, no personal data, no new dependencies, pnpm only (never `npx`), all existing tests keep passing, and every fix comes with tests. A fix of a security property (finding 8, and the redaction and warning parts of it) is tested with a property-based test (`*.property.test.ts`, fast-check).

Bug conditions, used by the clauses below:

- C1(X): X is a checkout where `apps/gatekeeper/data` exists, and `.gitignore` has no rule for it.
- C2(X): X is a Gatekeeper setup that follows `apps/registry/.env.example` and the registry README with `REGISTRY_DATA_DIR` unset, so the revocation routes answer 503.
- C3(X): X is the delivery of the Owner's first mandate, when no revocation list was ever published.
- C4(X): X is a Library start where `GATEKEEPER_REVOCATIONS_URL` is the registry base URL (no `/v1/revocations` path), or a pay tool start where `TTT_REVOCATIONS_URL` is the full form (path already ending in `/v1/revocations`). Each variable accepts only one of the two forms today.
- C5(X): X is a paid response whose decoded body exceeds 2000 characters.
- C6(X): X is a payment (pay tool, ask path or Gatekeeper path) refused with `retry_cooldown`.
- C7(X): X is an approval notice for a request whose real remaining window is not about 240 seconds (for Gatekeeper shops, about 170 seconds).
- C8(X): X is a shell command shown for approval, while `guard.env` holds a non-empty value other than the bot token and the chat id (for example `TTT_GUARD_DEV=1`), and that value occurs inside the command text.
- C9(X): X is a Library rejection with reason `revoked` where the revoked item is a mandate, not the agent binding.
- C10(X): X is a root `pnpm test` (`pnpm -r`, packages in parallel) on a normal machine under load, where a Seal property test passes the 5000 ms default timeout.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN the Library runs and writes `apps/gatekeeper/data` THEN the system shows that directory as untracked in `git status`, because `.gitignore` has no rule for it, and it can be committed by mistake.

1.2 WHEN a developer sets up the Gatekeeper from `apps/registry/.env.example` THEN the system shows `# REGISTRY_DATA_DIR=./data` as a commented, apparently optional line. Without it the revocation routes answer 503 and no Gatekeeper shop works, and neither the example file nor the README says so.

1.3 WHEN the Owner delivers the first mandate THEN the system asks for two passkey checks in a row: one to sign the mandate, then one inside `publishOnFirstMandate` (`apps/wallet/src/flows/revocation-triggers.ts`, called from `MandateForm.tsx`) to sign the empty revocation list.

1.4 WHEN `GATEKEEPER_REVOCATIONS_URL` is set to the registry base URL THEN the Library does not append `/v1/revocations`, cannot fetch the list and refuses every request with `revocation_unavailable` (live test T1). The pay tool is the mirror case: `TTT_REVOCATIONS_URL` (`packages/pay/src/config.ts`, `packages/pay/src/revocations.ts`) always appends `/v1/revocations`, so a full-form value becomes `.../v1/revocations/v1/revocations`, the list cannot be fetched and the pay tool fails closed. The two variables behave differently and no document says so.

1.5 WHEN a paid page body is longer than 2000 characters THEN the system cuts it at `MAX_BODY_CHARS = 2000` (`packages/pay/src/response.ts`), although notebooks are 4524 to 8283 characters and one page is 2261. The cut result does not say that the payment is already made, so the agent may buy the same page again. `.kiro/specs/agent-payments` (`design.md`, `tasks.md`) and `packages/pay/src/MODULES.md` state 2000. The limit includes the banner today (`budget = MAX_BODY_CHARS - UNTRUSTED_BANNER.length`), and `sanitizeBody` is shared with unpaid responses (`packages/pay/src/pay-tool.ts`, about line 373) and Gatekeeper rejection text (about line 476).

1.6 WHEN a payment is refused with `retry_cooldown` THEN the system says "your owner did not approve this exact action a few minutes ago". The cooldown key is `paymentHash` (origin, payTo, amount, asset, network), which also matches a different item with the same price at the same shop, so "exact action" is wrong for payments.

1.7 WHEN the Guard sends an approval notice THEN the system always writes "(about 4 min)" (`APPROVAL_NOTICE_PREFIX` in `packages/guard/src/notifier.ts`). For Gatekeeper shops the real window was about 170 seconds (live test T5, `owner_no_answer` after about 170 s).

1.8 WHEN the Guard builds the text of a shell command for approval THEN the system redacts every non-empty `guard.env` value (`packages/guard/src/guard.ts`, `config/sources.ts`), not only secrets. With `TTT_GUARD_DEV=1`, each `1` in the command is replaced by `[redacted]`. The Owner sees `--max-amount [redacted]0000` instead of `--max-amount 10000` in Telegram and on the Wallet approval screen. The Wallet shows no warning and Approve is enabled.

1.9 WHEN the Library rejects a request with reason `revoked` THEN the system says "The owner crossed this agent off the list." (`apps/gatekeeper/src/reject.ts`), even when only a mandate was revoked and the agent binding is still valid.

1.10 WHEN the root `pnpm test` runs all packages in parallel THEN the system can fail: one run failed with 6 Seal property tests over the 5000 ms default timeout, and a second parallel run passed (Seal 516/516 in 17.9 s). Judges run `pnpm test`, so the result is not reliable.

### Expected Behavior (Correct)

2.1 WHEN `apps/gatekeeper/data` exists THEN the system SHALL ignore it through `.gitignore`, so it never shows as untracked and is never committed. Committed files (`.env.example`, `content/`) SHALL stay tracked.

2.2 WHEN a developer sets up the Gatekeeper THEN `apps/registry/.env.example` SHALL contain `REGISTRY_DATA_DIR=./data` as an explicit, uncommented line with a comment that the Gatekeeper setup requires it, and the registry README SHALL say that without it the revocation routes answer 503 and no Gatekeeper shop works. A test SHALL check that the example file parses with `REGISTRY_DATA_DIR` set.

2.3 WHEN the Owner delivers the first mandate THEN the system SHALL request one passkey gate for both the mandate signature and the signature of the first revocation list, the same way `revokeAndPublish` does. A failure of the list step SHALL still never block delivery of the mandate, and a list already published SHALL not be signed again.

2.4 WHEN `GATEKEEPER_REVOCATIONS_URL` is the registry base URL THEN the Library SHALL append `/v1/revocations` and fetch the list. The full form `.../v1/revocations` SHALL keep working, and a trailing slash SHALL be tolerated. For any base or full form the resulting URL SHALL be the same. WHEN `TTT_REVOCATIONS_URL` (pay tool) is the full form THEN the pay tool SHALL also accept it, using the same rule as the Library (Owner decision): strip trailing slashes, and append `/v1/revocations` unless the path already ends with it. For any base or full form the pay tool request URL SHALL be the same, and never `.../v1/revocations/v1/revocations`. Every value the pay tool rejects today (not HTTPS and not loopback HTTP, user information, query, fragment, too long, unparsable) SHALL stay rejected. The Library README and `.env.example` SHALL document both forms for both variables. A malformed or non-HTTP(S) value SHALL still fail closed with `revocation_unavailable`.

2.5 WHEN a settled paid result (`paid: true`) has a body longer than 2000 characters THEN the system SHALL return a result whose total length, including the untrusted banner, the text, the cut marker and any note, stays within `MAX_BODY_CHARS = 16000` (the Owner's decision), below the 64 KiB fetch cap, keeping the existing sanitizing and the invariant that the banner counts inside the limit. WHEN that paid body is still cut THEN the result SHALL state that the payment is already made and that the agent must not buy it again. That note SHALL appear only on a settled paid result that was cut, never on an unpaid or a rejected result. The 16000 limit SHALL apply only to a settled paid result. WHEN a response is unpaid, or the text is a Gatekeeper rejection text, THEN the limit SHALL stay 2000, so a hostile shop cannot make the agent read 8 times more text without being paid. `.kiro/specs/agent-payments/design.md`, `.kiro/specs/agent-payments/tasks.md` and `packages/pay/src/MODULES.md` SHALL state the 16000 limit for the paid result and the 2000 limit for unpaid and rejected text, where they state 2000 today.

2.6 WHEN a payment is refused with `retry_cooldown` THEN the system SHALL say "a payment of this amount to this shop was declined a few minutes ago" (Owner decision). The cooldown key (`paymentHash`) SHALL stay as it is. The shell-command message "this exact action" SHALL stay as it is.

2.7 WHEN the Guard sends an approval notice THEN the system SHALL show the real remaining time of that request, rounded in a way that never shows more than what is left (about 170 s for a Gatekeeper shop, about 4 min for the default window). The wording SHALL not claim a longer window than the request has.

2.8 WHEN the Guard builds the text of a shell command for approval THEN the system SHALL stop redacting every `guard.env` value (the loop that pushes each value, about line 237 of `packages/guard/src/guard.ts`) and SHALL show every `guard.env` value other than the bot token and the chat id as typed. The bot token and the chat id, including values that come from the process environment, SHALL stay redacted (the existing push at about line 249, as the pay tool does in `packages/pay/src/config.ts`). With `TTT_GUARD_DEV=1`, `--max-amount 10000` SHALL be shown unchanged. A bot token or chat id found in a command SHALL never reach Telegram or the Wallet. WHEN a redaction changes the shown text THEN the Wallet SHALL warn the Owner and keep Approve disabled until the Owner ticks the confirmation box, as it already does for hidden text.

2.9 WHEN the Library rejects with reason `revoked` THEN the text SHALL be accurate for what was revoked: one wording when the agent binding is revoked and a different one when only a mandate is revoked. Where the Library cannot tell which one, the text SHALL be neutral and true in both cases. The rejection code (`revoked`) SHALL not change.

2.10 WHEN the root `pnpm test` runs on a normal machine under load THEN the system SHALL pass reliably. The slow Seal property tests SHALL be found and given an explicit timeout (or a lighter set-up) so they do not hit the 5000 ms default, without reducing what they check and without lowering the number of runs (`numRuns`).

2.11 WHEN the Guard builds the `guard.log` tool field THEN the system SHALL keep redacting the bot token and the chat id. The redacted values SHALL be chosen by key name in one place, so a future secret key is added there. At the time of this fix no other key in `packages/guard/src/config/types.ts` holds a secret.

### Unchanged Behavior (Regression Prevention)

3.1 WHEN a file other than `apps/gatekeeper/data` is checked against `.gitignore` THEN the system SHALL CONTINUE TO track or ignore it as before (`.kiro/` stays committed).

3.2 WHEN `REGISTRY_DATA_DIR` is set THEN the registry and the revocation routes SHALL CONTINUE TO work as before, and other registry variables in `.env.example` SHALL stay unchanged.

3.3 WHEN a mandate is delivered after the first one, or a list already exists THEN the system SHALL CONTINUE TO sign only the mandate. WHEN the Owner revokes THEN `revokeAndPublish` SHALL CONTINUE TO use one gate request. A failed or cancelled passkey SHALL CONTINUE TO deliver nothing.

3.4 WHEN `GATEKEEPER_REVOCATIONS_URL` is the full `.../v1/revocations` form THEN the Library SHALL CONTINUE TO use it as given, and `TTT_REVOCATIONS_URL` SHALL CONTINUE TO accept the base URL and send the same request URL as before for it. Every value `TTT_REVOCATIONS_URL` rejects today SHALL CONTINUE TO be rejected. The Library SHALL CONTINUE TO fail closed when the list cannot be fetched, verified or is rolled back.

3.5 WHEN a paid body is 2000 characters or shorter THEN the system SHALL CONTINUE TO return it complete, with the untrusted banner, the sanitizing and the truncation marker rules unchanged. WHEN a response is unpaid, or the text is a Gatekeeper rejection text, THEN the system SHALL CONTINUE TO cut it at 2000 characters including the banner, with no "payment is already made" note. The 64 KiB fetch cap, the testnet allow-list (Base Sepolia `eip155:84532`, test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`) and every money limit SHALL CONTINUE TO apply.

3.6 WHEN a shell command is refused with `retry_cooldown` THEN the system SHALL CONTINUE TO use the shell-command message unchanged. The cooldown key, duration, burst pause and the `COOLDOWN_CODES` that start a cooldown SHALL CONTINUE TO behave as before.

3.7 WHEN an approval notice is sent THEN the system SHALL CONTINUE TO send the purpose with control characters removed and hidden characters escaped, uncut, followed by the link, and SHALL CONTINUE TO use the same deadline as the approval request. The 20 s minimum before asking SHALL CONTINUE TO apply.

3.8 WHEN a command contains no `guard.env` value other than the bot token and the chat id THEN the system SHALL CONTINUE TO show it as before. WHEN a command contains the bot token or the chat id THEN the system SHALL CONTINUE TO redact them, and the `guard.log` tool field SHALL CONTINUE TO redact them. WHEN the text has hidden characters THEN the Wallet SHALL CONTINUE TO warn and keep Approve disabled until the box is ticked. The Guard SHALL CONTINUE TO fail closed.

3.9 WHEN the Library rejects for any reason other than `revoked` THEN the system SHALL CONTINUE TO use the existing text and code. A rejection SHALL CONTINUE TO reveal nothing about the keys or limits.

3.10 WHEN a Seal property test runs THEN it SHALL CONTINUE TO check the same properties with the same `numRuns`. All existing tests in every package SHALL CONTINUE TO pass.

### Bug Condition and Properties

```pascal
FUNCTION isBugCondition_8(X)
  INPUT: X of type ApprovalCommand (command text, guard.env values)
  OUTPUT: boolean
  RETURN EXISTS v IN X.guardEnvValues WHERE v NOT IN {botToken, chatId}
         AND v IS NOT EMPTY AND v IS SUBSTRING OF X.command
END FUNCTION

// Property: Fix Checking (finding 8)
FOR ALL X WHERE isBugCondition_8(X) DO
  shown <- showCommand'(X)
  ASSERT shown = X.command WITH botToken AND chatId redacted
END FOR

// Property: the secrets never leak (finding 8)
FOR ALL X DO
  ASSERT botToken NOT IN showCommand'(X) AND chatId NOT IN showCommand'(X)
  ASSERT botToken NOT IN guardLogToolField'(X) AND chatId NOT IN guardLogToolField'(X)
  ASSERT (showCommand'(X) != X.command) IMPLIES walletWarns(X) AND approveDisabledUntilTicked(X)
END FOR

// Property: Preservation Checking
FOR ALL X WHERE NOT isBugCondition_8(X) DO
  ASSERT showCommand(X) = showCommand'(X)
END FOR
```

```pascal
// Property: Fix Checking (finding 4)
FOR ALL base IN registryBaseUrls DO
  ASSERT resolveRevocationsUrl'(base) = resolveRevocationsUrl'(base + "/v1/revocations")
  ASSERT payRequestUrl'(base) = payRequestUrl'(base + "/v1/revocations")      // pay tool, same rule
END FOR

// Property: Preservation Checking (finding 4, pay tool)
FOR ALL raw WHERE parseBaseUrl(raw) = 'invalid' DO
  ASSERT parseBaseUrl(raw) = 'invalid'      // parseBaseUrl is unchanged; the fix is revocationsListUrl in revocations.ts
END FOR

// Property: Fix Checking (finding 5)
// limit is 16000 only for a settled paid result, 2000 otherwise
FOR ALL body, kind WHERE kind = PAID_SETTLED AND length(sanitize(body)) > 16000 - length(banner) DO
  result <- formatBody'(body, kind)
  ASSERT length(result) <= 16000          // banner, text, cut marker and note all inside
  ASSERT result CONTAINS "payment is already made"
END FOR
FOR ALL body WHERE kind = PAID_SETTLED AND length(banner + sanitize(body)) <= 16000 DO
  ASSERT formatBody'(body, kind) = banner + sanitize(body)
END FOR
FOR ALL body, kind WHERE kind IN {UNPAID, REJECTED} DO
  result <- formatBody'(body, kind)
  ASSERT length(result) <= 2000
  ASSERT result DOES NOT CONTAIN "payment is already made"
END FOR
```

## Out of Scope

These items from the same run go to a separate design spec and are not changed here:

- The Wallet revoke dialog renders at the bottom of the page, out of view.
- The Bindings list shows "Mandate" without the shop and the limits.
- Two active bindings can exist for the same agent.
- The Owner gets no notice when an approved payment settles.
