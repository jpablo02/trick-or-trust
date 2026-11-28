# Live Run Findings Bugfix Design

## Overview

The live run of 2026-11-27 (see `docs/threat-model.md`, "Live verification record (2026-11-27)") exposed ten defects. This document designs one fix per finding. All fixes sit on branch `fix/live-run-findings`, add no dependency, and use pnpm only.

One defect is severe. Finding 8: the Guard redacts every non-empty value of `guard.env`, not only the Telegram bot token and chat id. With `TTT_GUARD_DEV=1` every `1` in a command shown to the Owner becomes `[redacted]`, so `--max-amount 10000` reads `--max-amount [redacted]0000` in Telegram and in the Wallet, and the Wallet shows no warning. The fix narrows the redacted set to the two secrets, chosen by key name in one place, and makes the Wallet warn (Approve stays disabled until the Owner ticks the box) whenever a redaction changed the text.

The other nine are small and independent:

| # | Finding | Fix in one line |
|---|---|---|
| 1 | `apps/gatekeeper/data` shows as untracked | One `.gitignore` rule |
| 2 | `REGISTRY_DATA_DIR` looks optional | Uncomment it in `.env.example`, document it, test the file |
| 3 | Two passkey checks on the first mandate | New grant `['mandate', 'revocation-list']`, one check |
| 4 | `GATEKEEPER_REVOCATIONS_URL` base URL fails, and `TTT_REVOCATIONS_URL` full form fails | Both variables accept base and full form. Library: resolved in its config. Pay tool: new pure `revocationsListUrl` in `revocations.ts`, `parseBaseUrl` unchanged |
| 5 | Paid body cut at 2000 characters | 16000 for a settled paid result, plus an "already paid" note on a cut |
| 6 | `retry_cooldown` text says "exact action" for payments | Pay-only message override |
| 7 | Notice always says "about 4 min" | Compute the real remaining window |
| 9 | `revoked` text blames the agent only | Neutral text true for person, binding and mandate |
| 10 | Flaky root `pnpm test` | Explicit timeout for the slow Seal tests, `numRuns` unchanged |

Strategy: keep each change at the module that owns the behavior, keep decisions in pure functions, and prove each fix with a test that fails on the current code. Security properties (finding 8, and the URL and body-limit rules) use fast-check in `*.property.test.ts`.

## Glossary

- **Bug_Condition (C)**: The condition that triggers a defect. `C1` to `C10` are defined in `bugfix.md`; each is restated in "Bug Details".
- **Property (P)**: The behavior required when the Bug_Condition holds.
- **Preservation**: Behavior outside the Bug_Condition that must not change (clauses 3.1 to 3.10).
- **guard.env**: The Guard_Env_File (`~/.trick-or-trust/guard.env` by default), parsed by `loadEnvSources` in `packages/guard/src/config/sources.ts`.
- **Secret keys**: The two variables whose values must never reach Telegram, the Wallet or `guard.log`: `TTT_TELEGRAM_BOT_TOKEN` (`VAR_BOT_TOKEN`) and `TTT_TELEGRAM_CHAT_ID` (`VAR_CHAT_ID`).
- **redact(text, secrets)**: `packages/guard/src/core/deny.ts`. Replaces every occurrence of each non-empty secret by `[redacted]` (`REDACTED`), longest first.
- **flow.state.secrets**: The list of values the Guard passes to `redact` (`packages/guard/src/guard.ts`).
- **PurposeInspection**: `packages/guard/src/wire/purpose-inspect.ts`. What the Wallet learns from a purpose text: `shortened`, `hiddenFound`. Gates Approve through `needsAcknowledgement` in `apps/wallet/src/ui/approval-gate.ts`.
- **Notice**: The Telegram message built by `buildApprovalText` in `packages/guard/src/notifier.ts`.
- **Approval window**: `min(challenge.expiresAt, deadlineAt) - now` in `owner-approval.ts`. The time the Owner really has.
- **Settled paid result**: A pay-tool result with `paid: true` (status 2xx and settlement success) built in `resultOf` of `packages/pay/src/pay-tool.ts`.
- **MAX_BODY_CHARS / MAX_PAID_BODY_CHARS**: Limits of `packages/pay/src/response.ts`, banner included. 2000 for unpaid and rejected text, 16000 for a settled paid result.
- **Grant / GrantSteps**: The one-passkey-check token of the Wallet (`apps/wallet/src/unlock/grant-ledger.ts`) and the ordered steps it allows.
- **Base form / full form (of a revocations URL)**: `https://host` versus `https://host/v1/revocations`.

## Bug Details

### Bug Condition

Each finding has its own condition. Formal forms:

```
FUNCTION isBugCondition_1(X)          // X: checkout
  RETURN dirExists(X, "apps/gatekeeper/data") AND NOT gitIgnores(X, "apps/gatekeeper/data/")
END FUNCTION

FUNCTION isBugCondition_2(X)          // X: Gatekeeper setup from registry .env.example
  RETURN X.followsExample AND X.REGISTRY_DATA_DIR IS UNSET      // revocation routes answer 503
END FUNCTION

FUNCTION isBugCondition_3(X)          // X: delivery of the Owner's first mandate
  RETURN X.publishedVersion IS UNDEFINED AND X.signedList IS UNDEFINED
         AND passkeyChecks(X) = 2                                // expected: 1
END FUNCTION

FUNCTION isBugCondition_4(X)          // X: Library start or pay tool start
  RETURN (X.tool = LIBRARY
          AND pathOf(X.GATEKEEPER_REVOCATIONS_URL) NOT ENDING IN "/v1/revocations"
          AND isSecureUrl(X.GATEKEEPER_REVOCATIONS_URL))
      OR (X.tool = PAY
          AND pathOf(X.TTT_REVOCATIONS_URL) ENDING IN "/v1/revocations"
          AND isAcceptedBaseUrl(X.TTT_REVOCATIONS_URL))       // today the pay tool appends the path again
END FUNCTION

FUNCTION isBugCondition_5(X)          // X: pay-tool response
  RETURN X.kind = PAID_SETTLED AND length(visibleText(X.body)) > 2000 - length(BANNER)
END FUNCTION

FUNCTION isBugCondition_6(X)          // X: payment refused
  RETURN X.code = "retry_cooldown" AND X.source IN {pay_tool, ask_path, gatekeeper_path}
END FUNCTION

FUNCTION isBugCondition_7(X)          // X: approval notice
  RETURN approvalWindowSeconds(X) NOT IN [240, 240]              // notice text always says "about 4 min"
END FUNCTION

FUNCTION isBugCondition_8(X)          // X: shell command shown for approval
  RETURN EXISTS v IN X.guardEnvValues WHERE v NOT IN {botToken, chatId}
         AND v IS NOT EMPTY AND v IS SUBSTRING OF X.command
END FUNCTION

FUNCTION isBugCondition_9(X)          // X: Library rejection
  RETURN X.code = "revoked" AND X.revokedItem = MANDATE
END FUNCTION

FUNCTION isBugCondition_10(X)         // X: root pnpm test under load
  RETURN EXISTS t IN sealTests WHERE duration(t, load) > 5000 AND t.timeout = DEFAULT_5000
END FUNCTION
```

### Examples

- **8**: `guard.env` has `TTT_GUARD_DEV=1`, token `123456:ABC`, chat id `424242`. Command `ttt-pay mandate receive --max-amount 10000`. Today the Owner reads `--max-amount [redacted]0000`. Expected: `--max-amount 10000`. If the command contains `123456:ABC`, it is shown as `[redacted]`, and the Wallet warns.
- **3**: A fresh Wallet delivers its first mandate. Today: passkey prompt for `mandate`, then a second prompt inside `publishOnFirstMandate`. Expected: one prompt.
- **4**: `GATEKEEPER_REVOCATIONS_URL=http://localhost:8787`. Today the adapter requests `http://localhost:8787/?did=...`, gets no list and rejects every request with `revocation_unavailable` (live test T1). Expected: it requests `http://localhost:8787/v1/revocations?did=...`.
- **4 (pay tool)**: `TTT_REVOCATIONS_URL=http://localhost:8787/v1/revocations`. Today the pay tool requests `http://localhost:8787/v1/revocations/v1/revocations?did=...`, gets no list and fails closed. Expected: it requests `http://localhost:8787/v1/revocations?did=...`, the same URL as for `http://localhost:8787`. `http://example.com` (not HTTPS, not loopback) stays rejected.
- **5**: A notebook page of 6000 characters is paid. Today the agent gets 1939 characters plus `[truncated]` and nothing says the payment is made. Expected: all 6000 characters. A 20000 character page returns at most 16000 characters including banner, marker and a note "payment is already made, do not buy it again".
- **6**: A second payment of 0.01 USDC to the same shop (a different page) after a decline. Today the agent reads "did not approve this exact action". Expected: "a payment of this amount to this shop was declined a few minutes ago".
- **7**: A Gatekeeper-shop approval with 170 s left. Today: "(about 4 min)". Expected: "(about 170 s)".
- **9**: Owner revokes only the mandate, binding still valid. Today: "The owner crossed this agent off the list." Expected: a text that is true for any revoked paper.
- **10**: Parallel run, 6 Seal property tests over 5000 ms. Expected: all pass under the same load.
- **Edge (8)**: `guard.env` has `TTT_GUARD_DEV=1` and the command has no secret. Output equals the command exactly, and no warning is shown.
- **Edge (5)**: A paid body of exactly 16000 - banner characters is returned whole, with no note.

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- `.kiro/`, `.env.example`, `content/` and every other path keep their ignore status (3.1).
- Registry routes, other registry variables, and the registry when `REGISTRY_DATA_DIR` is set (3.2).
- A mandate after the first one, or with a list already published, signs only the mandate with `['mandate']`. `revokeAndPublish` keeps its one `['revoke', 'revocation-list']` request. A failed or cancelled passkey delivers nothing (3.3).
- The full `.../v1/revocations` URL is used as given by the Library. `TTT_REVOCATIONS_URL` keeps accepting the base URL and sends the same request URL for it. `parseBaseUrl` is unchanged, so every value it rejects today stays rejected. The Library still fails closed on fetch, verify and rollback failures (3.4).
- A paid body of 2000 characters or less is returned whole. Unpaid and Gatekeeper-rejection text stay at 2000 including banner, with no "already made" note. The 64 KiB fetch cap, the testnet allow-list and every money limit are untouched (3.5).
- Shell-command `retry_cooldown` text, the cooldown key, duration, burst pause and `COOLDOWN_CODES` (3.6).
- The notice still strips controls, escapes hidden characters, never cuts the purpose, and ends with the link. Same deadline as the approval request. The 20 s minimum (3.7).
- A command with no `guard.env` value besides the two secrets is shown as before. Token and chat id stay redacted in the command and in `guard.log`. The hidden-character warning stays. The Guard fails closed (3.8).
- Every rejection other than `revoked` keeps its text and code. A rejection reveals nothing about keys or limits (3.9).
- Seal property tests check the same properties with the same `numRuns`. All existing tests pass (3.10).

**Scope:**
All inputs outside the ten Bug_Conditions are unaffected. In particular: commands whose `guard.env` has only the two secrets, mandates after the first, full-form revocations URLs, paid bodies up to 2000 characters, unpaid and rejected bodies, shell-command cooldowns, rejections other than `revoked`, and every Seal test other than the slow ones.

## Hypothesized Root Cause

1. **Finding 8, over-broad secret set** (confirmed by reading the code). `loadConfig` in `packages/guard/src/guard.ts` runs `flow.state.secrets.push(...sources.value.secrets)`. `loadEnvSources` fills `secrets` with every non-empty file value (`Object.values(parsed.value).filter(...)` in `config/sources.ts`). The file also holds non-secret settings (`TTT_GUARD_DEV=1`, URLs, paths, numbers), so each of those becomes a redaction target for the purpose, the stderr reason and the log. The Wallet cannot see the redaction: `inspectPurpose` looks only at hidden characters and the shortened marker, so there is no warning.
2. **Finding 1/2, missing rule and wrong example.** `.gitignore` covers `apps/registry/data/` but not `apps/gatekeeper/data/` (default `GATEKEEPER_DATA_DIR=./data`). `apps/registry/.env.example` keeps `# REGISTRY_DATA_DIR=./data` commented, copied from when the revocation store was optional.
3. **Finding 3, two flows glued together.** `deliverMandate` requests `['mandate']` and releases the grant in `finally`. `MandateForm.tsx` then calls `publishOnFirstMandate`, which calls `signAndPublish` without a grant, so `gate.request(['revoke', 'revocation-list'])` runs again. `validSteps` in `unlock/gate.ts` allows only the pairs `['challenge','mandate']` and `['revoke','revocation-list']`, so no grant can span mandate plus list.
4. **Finding 4, two URL contracts.** The pay tool treats `TTT_REVOCATIONS_URL` as a base: `parseBaseUrl` in `packages/pay/src/config.ts` validates it and strips trailing slashes (correct, and not the cause), but the request URL in `packages/pay/src/revocations.ts` is built by always appending `/v1/revocations`, so a full-form value is requested as `.../v1/revocations/v1/revocations`. The Library's `loadConfig` only validates the URL (`secureUrl`), and `revocationPorts.fetchList` uses it as the full URL (`${baseUrl}?did=...`). The `RevocationPorts` doc comment in `packages/revocation` even says `<baseUrl>/v1/revocations`, so the three disagree, and each variable accepts only one form.
5. **Finding 5, one limit for two risks.** `MAX_BODY_CHARS = 2000` protects the agent from hostile unpaid text, and it is also applied to a body the Owner paid for. `sanitizeBody` has no notion of "paid", and a cut result has no note.
6. **Finding 6, a shared message.** `payErrorMessage` returns `denyReason(code)` for Guard codes, so pay reuses the shell-command text for `retry_cooldown`. The pay cooldown key is `paymentHash` (origin, payTo, amount, asset, network), so "exact action" is wrong for payments.
7. **Finding 7, a constant.** `APPROVAL_NOTICE_PREFIX` hard-codes "about 4 min". `publish` in `owner-approval.ts` knows `challenge.expiresAt` and the caller's `deadlineAt`, but never passes them to `buildApprovalText`.
8. **Finding 9, one code for three causes.** The Seal returns the single reason `revoked` for a revoked person, binding or mandate (`chain.ts`, `verifyBinding`, `verifyMandate`). The Library maps it to the single code `revoked` and the single text, which names the agent only. The Library cannot tell which item was revoked without a Seal change.
9. **Finding 10, default timeout.** The slow Seal property tests generate keys per run (ECDSA key generation) and run 100 chain builds. A quiet run of `vitest --run` in `packages/seal` measured the slowest tests: `signer.isolation` 7.1 s, `signer.chain` 5.5 s, `signer.equivalence` 4.7 s, `chain.preservation` 3.4 s and 2.6 s, `chain.property` 2.2 s to 2.9 s, `presentation.property` 1.1 s to 2.2 s. The first three already carry 60 or 120 s timeouts. Under parallel load the others cross the 5000 ms default. A test without its own timeout and over about 1 s unloaded is at risk.

## Correctness Properties

Property 1: Bug Condition - Guard shows every non-secret value as typed

_For any_ shell command and any `guard.env` content where `isBugCondition_8` holds (a non-secret, non-empty value occurs inside the command), the fixed Guard SHALL build the shown purpose from the command with only the bot token and chat id replaced by `[redacted]`. In particular, every non-secret `guard.env` value in the command appears unchanged.

**Validates: Requirements 2.8**

Property 2: Bug Condition - Secrets never leak and a redaction always warns

_For any_ command, `guard.env` and process environment, the fixed Guard SHALL NOT put the bot token or the chat id into the purpose sent to the Relay, into the Telegram text, into stderr, or into the `guard.log` tool field. WHEN the shown purpose differs from the command because of a redaction, `inspectPurpose` SHALL report it, `needsAcknowledgement` SHALL be true, and `canApprove` SHALL be false until `acknowledged` is true.

**Validates: Requirements 2.8, 2.11**

Property 3: Preservation - Guard text without non-secret values in the command

_For any_ command and `guard.env` where `isBugCondition_8` does NOT hold, the fixed Guard SHALL produce the same purpose, stderr text and log line as the original Guard, and the Wallet gate SHALL behave as before for inputs without `[redacted]`.

**Validates: Requirements 3.8**

Property 4: Bug Condition - One revocations URL for base and full form

_For any_ valid secure base URL `b` (with or without trailing slashes), the fixed Library config SHALL resolve `b` and `b + "/v1/revocations"` (with or without a trailing slash) to the same URL, and that URL SHALL end in `/v1/revocations`. _For any_ such `b` the fixed pay tool SHALL send the same request URL (`<b>/v1/revocations?did=...`) for `b` and for `b + "/v1/revocations"` (with or without a trailing slash), and that URL SHALL never contain `/v1/revocations/v1/revocations`. For any malformed or non-HTTP(S) value the Library config SHALL still fail closed with `GATEKEEPER_REVOCATIONS_URL` named, and the pay tool config with `TTT_REVOCATIONS_URL` named (`parseBaseUrl` is unchanged).

**Validates: Requirements 2.4**

Property 5: Preservation - Full-form revocations URL and rejected values

_For any_ full-form URL accepted by the original Library config, the fixed config SHALL resolve it to the same string as before, and SHALL reject every value the original rejected. _For any_ value `parseBaseUrl` rejects, the pay tool config SHALL still reject it, because `parseBaseUrl` is unchanged. _For any_ base-form value it accepts, the request URL SHALL equal the original one. `revocationsListUrl` SHALL be idempotent: applying it to its own result returns the same string.

**Validates: Requirements 3.4**

Property 6: Bug Condition - Paid body limit, banner and note

_For any_ body on a settled paid result whose sanitized text plus banner exceeds 16000 characters, the fixed `sanitizeBody` SHALL return at most 16000 characters including banner, text, cut marker and note, and the result SHALL contain "payment is already made". _For any_ settled paid body whose banner plus sanitized text is at most 16000 characters, the result SHALL be exactly `banner + sanitized text`, with no note.

**Validates: Requirements 2.5**

Property 7: Preservation - Unpaid and rejected body limit

_For any_ body on an unpaid result or a Gatekeeper rejection, the fixed `sanitizeBody` SHALL return the same string as the original: at most 2000 characters including the banner, never containing "payment is already made" (unless the seller wrote it inside the 2000-character text, which the sanitizing keeps as seller text), and for any paid body of 2000 characters or less the result SHALL equal the original.

**Validates: Requirements 2.5, 3.5**

Property 8: Bug Condition - Payment cooldown wording

_For any_ payment refused with `retry_cooldown` (pay tool, ask path, Gatekeeper path), the message SHALL say that a payment of this amount to this shop was declined a few minutes ago and SHALL still contain the "Do not retry on your own" hint.

**Validates: Requirements 2.6**

Property 9: Preservation - Shell-command cooldown wording and cooldown rules

_For any_ shell command refused with `retry_cooldown`, the Guard text SHALL be unchanged ("this exact action"). For any payment hash, the cooldown key, duration, burst pause and `COOLDOWN_CODES` SHALL be unchanged.

**Validates: Requirements 3.6**

Property 10: Bug Condition - The notice never claims more time than remains

_For any_ approval window of at least 20 s, the notice SHALL show a duration `d` with `d <= window` (in seconds), `window - d < 10`, and SHALL show whole minutes only when `d` is a multiple of 60. For a window of exactly 240 s the text SHALL say "about 4 min"; for exactly 170 s, "about 170 s".

**Validates: Requirements 2.7**

Property 11: Preservation - Notice body

_For any_ purpose and link, the part of the notice after the prefix SHALL equal the original: controls removed, hidden characters escaped, no length cut, a newline, the link.

**Validates: Requirements 3.7**

Property 12: Bug Condition - Neutral revoked text

_For any_ rejection with code `revoked`, the text SHALL be at most 160 characters, free of `FORBIDDEN_MESSAGE_CHARS` and banned terms, and SHALL NOT say that only the agent was revoked; it SHALL be true when a person credential, the binding or a mandate is revoked. The code SHALL stay `revoked`.

**Validates: Requirements 2.9**

Property 13: Preservation - Other rejections

_For any_ rejection code other than `revoked`, text and code SHALL equal the original, and no text SHALL contain a key, a limit or a request value.

**Validates: Requirements 3.9**

Property 14: Bug Condition - One passkey check for the first mandate

_For any_ first-mandate delivery (no list published, none stored), the fixed Wallet SHALL request the gate exactly once, with steps `['mandate', 'revocation-list']`, and SHALL use that grant for both signatures. WHEN the list step fails, the mandate SHALL stay delivered.

**Validates: Requirements 2.3**

Property 15: Preservation - Later mandates and revocation

_For any_ mandate delivery where a list is already published or stored, the fixed Wallet SHALL request `['mandate']` only and sign no list. `revokeAndPublish` SHALL make exactly one `['revoke', 'revocation-list']` request. WHEN the passkey fails or is cancelled, nothing SHALL be delivered or published. A grant SHALL never be left unspent and unreleased.

**Validates: Requirements 3.3**

Property 16: Bug Condition and Preservation - Seal property tests

_For any_ Seal property test, the fixed suite SHALL pass under parallel load, using the same properties and the same `numRuns`.

**Validates: Requirements 2.10, 3.10**

Property 17: Bug Condition - Ignore rule and example file

_For any_ path under `apps/gatekeeper/data/`, `git check-ignore` SHALL report it ignored; for `apps/gatekeeper/.env.example`, `apps/gatekeeper/content/**` and `.kiro/**` it SHALL NOT. `apps/registry/.env.example` SHALL parse to a configuration with `REGISTRY_DATA_DIR` set.

**Validates: Requirements 2.1, 2.2, 3.1, 3.2**

## Fix Implementation

### Changes Required

Assuming the root causes above are correct.

**Finding 8 (severe). Files**: `packages/guard/src/config/sources.ts`, `packages/guard/src/config/types.ts`, `packages/guard/src/guard.ts`, `packages/guard/src/wire/purpose-inspect.ts`, `apps/wallet/src/ui/approval-gate.ts`, `apps/wallet/src/ui/screens/GuardApproval.tsx`, `apps/wallet/src/ui/messages.ts`.

1. **One place that names the secrets.** In `config/types.ts` add `export const SECRET_KEYS = [VAR_BOT_TOKEN, VAR_CHAT_ID] as const`. `loadEnvSources` computes `secrets` as the non-empty file values of `SECRET_KEYS` only. A future secret key is added to this list and nowhere else.
2. **Guard seeding reuses the list.** The early seed in `guard.ts` (`['TTT_TELEGRAM_BOT_TOKEN', 'TTT_TELEGRAM_CHAT_ID']` read from the process environment) iterates `SECRET_KEYS`. `loadConfig` keeps `push(...sources.value.secrets)` (now two keys at most) and keeps `push(config.value.telegramBotToken, config.value.telegramChatId)` for values from the process environment. A token in the file that the environment overrides stays redacted (defense in depth).
3. **No loop over every value.** Nothing else pushes `guard.env` values into `flow.state.secrets`. `approve`, `recordDecision` and the stderr path keep calling `redact(..., flow.state.secrets)`, so the purpose, the log reason and the log tool field all use the narrowed list.
4. **The Wallet learns about the redaction.** `PurposeInspection` gains `redactedFound: boolean`, true when the purpose contains the literal `[redacted]` (`REDACTED`). The constant moves to (or is mirrored in) `wire/` so the browser bundle imports it without Node code. `needsAcknowledgement` returns `shortened || hiddenFound || redactedFound`. `GuardApproval.tsx` shows a new alert `guardApproval.warnRedacted` ("Part of this command was replaced by [redacted] because it matches a secret. Only approve if you expected this.") next to the existing two, with the same acknowledgement box. A purpose that already holds a literal `[redacted]` typed by someone else also warns, which fails safe.
5. **Telegram.** The Telegram text is built from the same redacted purpose, so no separate change. The fixed `[redacted]` text in Telegram is the cue; the Wallet carries the enforced warning.

**Finding 1. File**: `.gitignore`. Add, under the registry data rule: `# Gatekeeper (Lab Library) data directory: daily ledger and revocation cache` and `apps/gatekeeper/data/`. Nothing else changes.

**Finding 2. Files**: `apps/registry/.env.example`, `apps/registry/README.md`. Replace the commented line by:

```
# Directory for the owner-signed revocation lists (persistent disk, outside Git).
# REQUIRED for the Gatekeeper setup: without it /v1/revocations answers 503 and no Gatekeeper shop works.
REGISTRY_DATA_DIR=./data
```

In the README variable table, change `REGISTRY_DATA_DIR` "Required" from `no` to `yes, for the Gatekeeper`, and add one sentence to "Persistence": without it the revocation routes answer 503 and no Gatekeeper shop works. The registry already ignores `apps/registry/data/`.

**Finding 3. Files**: `apps/wallet/src/unlock/grant-ledger.ts`, `apps/wallet/src/unlock/gate.ts`, `apps/wallet/src/flows/mandate-offer.ts`, `apps/wallet/src/flows/revocation-triggers.ts`, `apps/wallet/src/flows/publish-revocations.ts`, `apps/wallet/src/ui/screens/MandateForm.tsx`.

1. **New step pair.** `GrantSteps` gains `readonly ['mandate', 'revocation-list']`. `validSteps` in `gate.ts` accepts it. `signs` in `run` already treats it as signing (only `['revoke']` alone does not).
2. **List due check.** Export `firstListDue(store)` from `revocation-triggers.ts` (true when `getPublishedVersion()` and `getSignedList()` are both undefined; false on a read error, as today).
3. **Grant stays alive through delivery.** `deliverMandate` takes a new dep `withListGrant?: true`, which makes it request `['mandate', 'revocation-list']` instead of `['mandate']`. On success it returns the unspent grant in the result (like `revokeCredential` with `withListGrant`); on any failure it releases the grant, as the `finally` does today. The caller owns the grant after a success.
4. **Signing the list with a given grant.** `signAndPublishNow` takes `ledger.take(grant, 'revoke')` only when `grant.steps[0] === 'revoke'`. For a mandate grant the first step was spent by the mandate signer, so the list signer's `take(..., 'revocation-list')` sees the right cursor.
5. **Trigger.** `publishOnFirstMandate(deps, grant?)` re-checks `firstListDue`. With a grant it calls `signAndPublish(deps, { grant })`. When the list is no longer due it releases the grant and returns `undefined`. Without a grant it behaves as today (the sign path asks its own check), so the existing function stays usable.
6. **Form.** `MandateForm` computes `due = publishDepsFrom(services) !== undefined && await firstListDue(services.store)` before delivery, passes `withListGrant: due`, and after a successful delivery calls `publishOnFirstMandate(publishDeps, result.value.grant)`. Its failure never changes the `ok: true` result. When the Wallet has no valid config (`publishDepsFrom` is undefined) the form requests `['mandate']` only, as today.
7. **Timing.** A grant lives 60 s (`GRANT_TTL_MS`). The Relay POST has a 10 s timeout, so the list signing normally falls inside the window. If it does not, the list step fails with `sign_failed`, the mandate stays delivered, and the existing retry paths (`retryPublish`, `syncOnOpen`) apply.

**Finding 4. Files**: `apps/gatekeeper/src/config.ts`, `apps/gatekeeper/README.md`, `apps/gatekeeper/.env.example`, `apps/gatekeeper/src/adapters.ts` (comment only), `packages/revocation/src/verifier.ts` (comment only), `packages/pay/src/revocations.ts`, `packages/pay/src/MODULES.md`. `packages/pay/src/config.ts` is not changed.

1. **Pure resolver.** Add `resolveRevocationsUrl(raw: string): string | undefined` in `config.ts`. It validates with `secureUrl` (so non-HTTP(S), user information, a fragment and plain `http` on a non-local host still fail), removes trailing slashes from the path, and appends `/v1/revocations` unless the path already ends with it. A base with a path prefix (`https://host/registry`) gets the suffix appended, the same as the pay tool does.
2. **Use it.** `loadConfig` stores the resolved URL in `Config.revocationsUrl`. Everything downstream (`createRevocationVerifier`, `revocationPorts`) keeps treating it as the full URL, so no adapter logic changes. Fix the adapter and verifier doc comments so they all say "full list URL; config resolves a base URL to it".
3. **Pay tool, same rule (Owner decision).** `parseBaseUrl` in `packages/pay/src/config.ts` is NOT changed, so every rejection stays exactly as today. In `packages/pay/src/revocations.ts` add the exported pure function `revocationsListUrl(baseUrl: string): string`: it strips trailing slashes, then appends `/v1/revocations` unless the path already ends with that segment. The request URL in `fetchList` is built through it (the query `?did=...` is added after), so the base form and the full form (with or without trailing slash) give the same URL and it is never doubled. The segment match is exact on the path end (`/v1/revocations`, not `/xv1/revocations`). `RevocationSetup.baseUrl` may hold either form, and its comment says so.
4. **Docs.** The Library README table and `.env.example` document both forms and say that `TTT_REVOCATIONS_URL` (pay tool) takes the same two forms by the same rule. The example keeps the full form. `MODULES.md` states the same for `revocationsUrl`.

**Finding 5. Files**: `packages/pay/src/response.ts`, `packages/pay/src/pay-tool.ts`, `packages/pay/src/MODULES.md`, `.kiro/specs/agent-payments/design.md` (line 238), `.kiro/specs/agent-payments/tasks.md` (line 134).

1. **Constants.** Keep `MAX_BODY_CHARS = 2000`. Add `MAX_PAID_BODY_CHARS = 16000` and `PAID_CUT_NOTE`, a fixed text starting with a newline: `\n[Note from the pay tool: the payment is already made. Do not buy this page again.]`. It is below the 64 KiB cap and fits in the MCP result.
2. **Option, not a new function.** `BodyInput` gains `readonly paid?: true`. Default (absent) is today's behavior at 2000. With `paid: true` the limit is `MAX_PAID_BODY_CHARS`.
3. **Budget rule.** The cut decision stays `total > limit - banner.length`, so a body that fits is returned whole. When it is cut with `paid: true`, the kept text budget is `limit - banner.length - marker.length - note.length`, and the result is `banner + text + marker + note`, so the total never exceeds 16000. Without `paid`, the cut stays `banner + text + marker` at 2000 with no note. Non-text bodies are unchanged and never get a note.
4. **Only the settled path.** In `resultOf`, the unpaid branch (`!state.signed`) still calls `sanitizeBody` without `paid`. The call moves so that `paid: true` is used only after `settled` is true and just before the `paid: true` result is built. `payment_failed` returns before any body is read. `rejectedResult` (Gatekeeper text) is not changed, so it stays at 2000.
5. **Why the note cannot be forged to harm.** The seller's text has line breaks turned into spaces, so a seller cannot start a line that looks like the note. A seller that writes the same words inside its text only tells the agent not to pay again, which costs nothing.
6. **Docs.** `MODULES.md` (lines 92 and 104) and the two `agent-payments` documents say: 16000 for the paid result, 2000 for unpaid and rejected text, banner counted in both.

**Finding 6. File**: `packages/pay/src/errors.ts`.

1. Add `const GUARD_MESSAGE_OVERRIDES: Partial<Record<PayGuardCode, string>>` with `retry_cooldown: 'Denied again: a payment of this amount to this shop was declined a few minutes ago. ' + NO_RETRY`. `payErrorMessage` checks the override before calling `denyReason`.
2. `packages/guard/src/core/deny.ts` and its catalog test keep the shell-command text. `RETRY_HINT` stays in the override, so every pay reason still holds it.

**Finding 7. Files**: `packages/guard/src/notifier.ts`, `packages/guard/src/owner-approval.ts`.

1. **Pure formatter.** Add `formatApprovalWindow(seconds: number): string`. It floors to a multiple of 10 s (never more than what is left). A multiple of 60 s is shown as `about N min`, anything else as `about N s`. Examples: 240 gives "about 4 min", 170 gives "about 170 s", 239 gives "about 230 s", 25 gives "about 20 s". A non-finite or negative input gives the 0 s case "about 0 s" (the 20 s minimum means it is not reached in practice).
2. **Prefix from the window.** Replace the constant `APPROVAL_NOTICE_PREFIX` by `approvalNoticePrefix(seconds)` = `🔔 Your agent is waiting for your signature (${formatApprovalWindow(seconds)}): `. `buildApprovalText(purpose, link, windowSeconds)` takes the window as a third argument. The body after the prefix is unchanged.
3. **Real window.** In `publish`, compute `windowSeconds = Math.floor((Math.min(challenge.expiresAt, deadlineAt) - clock.now()) / 1000)` where `deadlineAt` is passed from `askOwner` (`request.deadlineAt`). This is the same deadline `awaitResponse` uses (`Math.min(challenge.expiresAt, deadlineAt)`), so notice and request agree. Pay's Gatekeeper path passes its capped deadline through `askOwner` already, which gives the 170 s in live test T5.
4. **Rounding trade-off.** Flooring means a real default window of 239 s reads "about 230 s" rather than "about 4 min". The requirement ("never shows more than what is left") wins over a rounder number.

**Finding 9. File**: `apps/gatekeeper/src/reject.ts` (and the content that quotes it, if any).

1. The Library cannot tell which item was revoked: the Seal returns the single reason `revoked` for person, binding and mandate, and the rejection must reveal nothing more. A Seal change would add a public reason, so it is out of scope. Use one neutral text.
2. Replace the `revoked` message by `The owner took back one of this agent\u2019s papers, so the door stays shut. Ask the owner for a fresh one.` (under 160 characters, no forbidden characters, no banned term). It is true for a revoked person credential, binding or mandate.
3. Code `revoked` and `REASON_CODES.revoked` stay. Search tests, `docs/` and `content/` for the old sentence and update quotes.

**Finding 10. Files**: `packages/seal/vitest.config.ts`, `packages/seal/src/testing/config.ts`.

1. **Find them.** The measured list above names the slow tests. The rule: every test that runs `fc.assert` with `asyncProperty` over key generation or chain building and takes over about 1 s unloaded must have an explicit timeout.
2. **Give a timeout.** Export `PROPERTY_TIMEOUT_MS = 60_000` from `src/testing/config.ts` next to `RUNS`, and set `testTimeout: PROPERTY_TIMEOUT_MS` in `packages/seal/vitest.config.ts`. The config-level value covers every current and future Seal property test with one number, and the existing per-test `60_000` and `120_000` values stay (they are larger or equal). Add per-test timeouts only if a test needs more than 60 s.
3. **Do not touch the checks.** `RUNS = 100`, the 25 in the two approval tests, and every property body stay as they are. No test is skipped or weakened.
4. **Optional lighter set-up.** Key pools (`keyPool()` in `chain.preservation.property.test.ts`) already reuse keys. Do not restructure other tests unless the timeout alone does not make the root run reliable.

## Testing Strategy

### Validation Approach

Two phases. First write tests that fail on the current code and show the counterexample for each finding. Then apply the fix and check that those tests pass and the existing suites still pass. Commands: `pnpm --filter <pkg> test`, `pnpm --filter <pkg> typecheck`, then the root `pnpm test`. No `npx`.

### Exploratory Bug Condition Checking

**Goal**: Show the defect on the unfixed code and confirm or refute each root cause.

**Test Plan**: One failing test per finding, written against the current code.

**Test Cases**:
1. **Redaction of a non-secret** (`packages/guard`): fake process with `guard.env` holding `TTT_GUARD_DEV=1`, run the Guard on a shell command with `--max-amount 10000`, read the purpose posted to the fake Relay (will fail: it shows `[redacted]0000`).
2. **Gate for a changed text** (`apps/wallet`): `canApprove` for a purpose containing `[redacted]` with `acknowledged = false` (will fail: returns true).
3. **Two passkey checks** (`apps/wallet`): a rig counting `gate.request` calls during first-mandate delivery plus `publishOnFirstMandate` (will fail: 2 calls).
4. **Base revocations URL** (`apps/gatekeeper`): `loadConfig` with the base URL, then `config.revocationsUrl` (will fail: no `/v1/revocations`). A bootstrap-style test against a fake registry that serves only `/v1/revocations` shows `revocation_unavailable`. Pay tool (`packages/pay`): `TTT_REVOCATIONS_URL` in the full form, then the URL the fake `net.request` receives from `syncRevocations` (will fail: `.../v1/revocations/v1/revocations`).
5. **Long paid body** (`packages/pay`): a 6000 character paid body (will fail: cut at 2000, no note).
6. **Cooldown text** (`packages/pay`): pay `retry_cooldown` message (will fail: contains "exact action").
7. **Notice window** (`packages/guard`): a 170 s window (will fail: "about 4 min").
8. **Revoked text** (`apps/gatekeeper`): `revoked` message (will fail: names the agent only).
9. **Ignore rule and example** : `git check-ignore apps/gatekeeper/data/x` (exit 1 on current code), and parse of `apps/registry/.env.example` (will fail: no `REGISTRY_DATA_DIR`).
10. **Seal under load**: run `pnpm test` at the root several times, and `vitest --run` in `packages/seal` with a CPU-bound neighbor, to confirm which tests cross 5000 ms (may fail on unfixed code; flaky by nature).

**Expected Counterexamples**:
- The shown command differs from the real one whenever a non-secret `guard.env` value occurs in it (confirms root cause 1).
- The gate call count is 2 for the first mandate (confirms root cause 3).
- The adapter requests `<base>?did=` with no path, and the pay tool requests `<full>/v1/revocations?did=` (confirms root cause 4).
- Possible alternative causes if a test does not fail as predicted: a second redaction site in `purpose.ts`, or a gate that mints per step. Re-read the code and re-hypothesize before fixing.

### Fix Checking

**Goal**: For every input where a Bug_Condition holds, the fixed code gives the expected behavior.

**Pseudocode:**
```
FOR ALL X WHERE isBugCondition_8(X) DO
  shown := showCommand'(X)
  ASSERT shown = X.command WITH botToken AND chatId redacted
END FOR

FOR ALL X DO
  ASSERT botToken NOT IN showCommand'(X) AND chatId NOT IN showCommand'(X)
  ASSERT botToken NOT IN guardLogToolField'(X) AND chatId NOT IN guardLogToolField'(X)
  ASSERT (showCommand'(X) != X.command) IMPLIES walletWarns(X) AND approveDisabledUntilTicked(X)
END FOR

FOR ALL base IN registryBaseUrls DO
  ASSERT resolveRevocationsUrl'(base) = resolveRevocationsUrl'(base + "/v1/revocations")
  ASSERT payRequestUrl'(base) = payRequestUrl'(base + "/v1/revocations")
END FOR

FOR ALL body WHERE kind = PAID_SETTLED AND length(banner + sanitize(body)) > 16000 DO
  result := sanitizeBody'(body, paid)
  ASSERT length(result) <= 16000 AND result CONTAINS "payment is already made"
END FOR

FOR ALL window >= 20 DO
  d := shownSeconds(formatApprovalWindow'(window))
  ASSERT d <= window AND window - d < 10
END FOR
```

### Preservation Checking

**Goal**: For every input where no Bug_Condition holds, the fixed code gives the same result as the original.

**Pseudocode:**
```
FOR ALL X WHERE NOT isBugCondition_8(X) DO
  ASSERT showCommand(X) = showCommand'(X)
END FOR

FOR ALL body, kind WHERE kind IN {UNPAID, REJECTED} OR length(banner + sanitize(body)) <= 2000 DO
  ASSERT sanitizeBody(body, kind) = sanitizeBody'(body, kind)
END FOR
```

**Testing Approach**: Property-based testing, because the input spaces (commands, bodies, URLs, windows) are large and edge cases (a secret inside a longer word, a body exactly at the limit, a trailing slash) are where such bugs hide.

**Test Plan**: Observe the original behavior first (keep the original function in the test as an oracle, in the style of `chain.preservation.property.test.ts`), then compare.

**Test Cases**:
1. **Guard text preservation**: commands without non-secret values give the same purpose, stderr and log line.
2. **Body preservation**: unpaid, rejected and short paid bodies give identical strings.
3. **URL preservation**: Library full-form URLs give the same string, and all rejected values stay rejected, in the Library and in the pay tool (`parseBaseUrl` is unchanged and the test pins its rejections, and base-form values give the same request URL through `revocationsListUrl`).
4. **Grant preservation**: later mandates request `['mandate']` once; `revokeAndPublish` requests `['revoke','revocation-list']` once.
5. **Message preservation**: shell `retry_cooldown` text, every other rejection text and the notice body are unchanged.

### Unit Tests

- `loadEnvSources`: `secrets` holds only the token and chat id values; file values with `TTT_GUARD_DEV=1` are not in it (`config` tests).
- `inspectPurpose`: `redactedFound` for `[redacted]`, false otherwise; `needsAcknowledgement` and `canApprove` truth table.
- `formatApprovalWindow` table: 240, 239, 170, 60, 25, 20, and a non-finite input.
- `resolveRevocationsUrl`: base, full, trailing slash, path prefix, `http` on a non-local host, user information, garbage.
- Pay `loadConfig` (`revocationsUrl`): base, full, full with trailing slash, path prefix with and without the suffix, `.../xv1/revocations` (kept as a base), plus rejected values (`http` on a non-local host, user information, query, fragment, over-long, garbage) that stay `invalid`.
- `sanitizeBody`: unpaid at 2000, paid at 2000, paid at 2001, paid at the 16000 boundary, paid over 16000, non-text, capped body, a seller body containing the note words.
- `payErrorMessage('retry_cooldown')` and `denyReason('retry_cooldown')` differ; both contain the retry hint.
- `REJECTION_MESSAGES.revoked`: length, forbidden characters, banned terms.
- `grant-ledger` and `gate`: the new pair is valid, mints, and spends in order; wrong order is `wrong_step`.
- `.gitignore` and `apps/registry/.env.example` (see Integration Tests).

### Property-Based Tests

All use fast-check and live in `*.property.test.ts` next to the code.

- `packages/guard/src/purpose-redaction.property.test.ts`: generate `guard.env` maps (random non-secret keys and short values such as `1`, `0`, `true`, path fragments), a token and a chat id, and commands that embed them. Assert Properties 1, 2 and 3 on the purpose, stderr, log tool field and the Telegram text. Include values that are substrings of the secret and secrets that are substrings of each other (longest first stays).
- `apps/wallet/src/ui/approval-gate.property.test.ts`: for any purpose, `canApprove` is false without acknowledgement whenever the text has `[redacted]`, a hidden character or the shortened marker, and true with it (other inputs fixed).
- `apps/gatekeeper/src/config.property.test.ts`: Properties 4 and 5 for the Library.
- `packages/pay/src/revocations-url.property.test.ts`: Properties 4 and 5 for the pay tool. Generate secure base URLs (HTTPS hosts, loopback HTTP, optional path prefix, optional trailing slashes) and assert that the base and the full form (with or without trailing slash) give the same request URL through `revocationsListUrl` and through `syncRevocations` with a fake `net.request`, that `revocationsListUrl` is idempotent, that the URL ends in `/v1/revocations?did=...` and never holds `/v1/revocations/v1/revocations`. Generate arbitrary strings and URL-like values and assert that `parseBaseUrl` still rejects the same values (it is unchanged).
- `packages/pay/src/response.property.test.ts`: Properties 6 and 7, with arbitrary text, controls, hidden characters, multi-byte characters and arbitrary lengths around 2000 and 16000. Assert the total length including banner, marker and note, no cut inside a `<U+XXXX>` escape, and the note only on cut paid results.
- `packages/guard/src/notifier.property.test.ts`: Properties 10 and 11.
- `apps/gatekeeper/src/reject.property.test.ts` (extend the existing file): Property 13 over every code, plus Property 12.
- `apps/wallet/src/flows/first-mandate.property.test.ts`: Properties 14 and 15 with a rig that varies list state (none, stored, published), passkey result (ok, denied, timeout) and publish outcome (ok, network failure). Assert the gate call count and steps, that nothing is delivered on denial, and that every minted grant ends consumed or released.
- Seal: no new property. The existing ones keep their `numRuns`; a plain test asserts `RUNS` is unchanged (100, and 25 in the two approval tests) so nobody lowers it to fix the flake.

### Integration Tests

- **Guard end to end** (`packages/guard/src/e2e`): the harness already sets `TTT_GUARD_DEV=1`. Run a command with `--max-amount 10000` and assert the Relay challenge and the Telegram text hold it unchanged, and that a command containing the token is redacted in both and in the log.
- **Wallet**: render `GuardApproval` with a `[redacted]` purpose. The warning shows, Approve is disabled, ticking the box enables it.
- **Wallet first mandate**: the existing `revocation-triggers.test.ts` rig plus `MandateForm`: one passkey prompt, the list is published, a second mandate asks once and publishes nothing.
- **Library start-up** (`apps/gatekeeper/src/bootstrap.test.ts` style): config with the base URL against a fake registry serving `/v1/revocations`; a request passes the revocation step. Pay tool: `ttt-pay revocations sync` with `TTT_REVOCATIONS_URL` in the full form against a fake host that serves only `/v1/revocations` writes the Guard file.
- **Pay tool**: a fake x402 seller returns a 6000 character body after payment; the result is whole. A 20000 character body is cut with the note and stays within 16000. An unpaid 402 body and a Gatekeeper rejection stay at 2000.
- **Repository checks** (`apps/gatekeeper/src/repo-files.test.ts`): run `git check-ignore` through `spawnSync` for `apps/gatekeeper/data/ledger.json` (ignored) and for `apps/gatekeeper/.env.example`, `apps/gatekeeper/content/lab-notes/x.md` and `.kiro/specs/x.md` (not ignored); skip with a clear message when `git` is missing. `apps/registry/src/env-example.test.ts` reads `.env.example`, parses uncommented `KEY=VALUE` lines, fills the secret placeholders, and checks that the registry `loadConfig` yields a data directory.
- **Root run**: run `pnpm test` at the repository root three times in a row (parallel, as judges do) and expect no timeout. This is a manual acceptance step, recorded in the PR, since load cannot be forced in a unit test.
- **Docs**: update `docs/kiro-usage.md` with this spec and its property tests, and add a short line to `docs/threat-model.md` under the live-run record that findings 1 to 10 are fixed on this branch.
