# Guard Retry, Key and Bind Fixes Bugfix Design

## Overview

A real end-to-end run exposed three defects in `packages/guard` and one missing warning in `pnpm ttt-doctor`:

- **H31 (security).** `actionHash` hashes the whole `tool_input`. A free-text field the model rewrites between attempts (for example `explanation`) changes the hash, so the retry cooldown does not recognize a repeated denied action and the Owner is asked again. The fix replaces the hash input with an **action key** that covers only what is executed, and adds the sorted `tool_input` field names to the decision log so stability can be checked in real runs.
- **H33 (functional).** `ttt-agent bind` calls `readAgentIdentity` without a `Dpapi`, so a protected (v2) key looks unreadable and is reported as "no agent key found". The keystore also reports a missing key file and an undecryptable one with the same `unreadable` reason. The fix wires the same `Dpapi` as `status` through a shared helper, audits every caller, and splits the result into distinct `missing` and `undecryptable` outcomes.
- **H32 (UX).** `--owner C616-3C8C-EBF1-E354` prints the generic invalid-DID message. The fix detects the fingerprint shape and tells the Owner to copy the full DID from the Wallet.
- **Doctor date safety.** `agent.binding` reports `ok` until the binding expires. The fix adds a WARN when the binding expires within 7 days.

The fix is small and local. The Seal, Relay, Wallet, Registry and Gatekeeper are untouched, and no cryptography is added. All decisions stay deterministic code, and the Guard still fails closed.

## Glossary

- **Bug_Condition (C)**: Inputs that trigger a defect. C31, C33, C32 and CD are defined in `bugfix.md` and formalized below.
- **Property (P)**: Desired behavior for inputs where C holds.
- **Preservation**: Behavior for inputs where C does not hold. It must stay identical.
- **Action key**: The normalized value hashed by `actionHash`. It contains only executed content: for shell tools the trimmed, whitespace-collapsed command plus working directory (and NOT the tool name); for other tools the tool name and every non-descriptive field.
- **Shell by shape**: A call is treated as the shell kind when `tool_input` has a string `command` field AND (`toolKind(toolName)` is `shell` OR the trimmed `tool_name` equals the trimmed `command`). Needed because in Kiro Crew `tool_name` is the visible title, which for the shell tool is the command text itself (`guard.log` shows `"tool": "echo prueba negada"`), not the canonical id.
- **Descriptive field**: A top-level `tool_input` field the model writes as free text and that is not executed: `explanation`, `summary`, `description`, `reason`, `title`, `comment`, `note`, `purpose`, matched case-insensitively.
- **Tool kind**: Result of `toolKind(toolName, policy)` in `packages/guard/src/core/classify.ts`: `read_only`, `sensitive`, `file_write`, `shell`, `other`.
- **actionHash**: Function in `packages/guard/src/cooldown.ts` that returns the lowercase hex SHA-256 stored in `retry-denials.json`.
- **readAgentIdentity / readKeyFile**: Functions in `packages/guard/src/keystore.ts` that read `agent-key.json`. v1 is a plain key, v2 is a DPAPI-protected blob.
- **Dpapi**: Port in `packages/guard/src/deps.ts`, implemented by `createDpapi(runner, SystemRoot)` in `packages/guard/src/dpapi.ts` (Windows only).
- **Fingerprint**: Short owner identifier `XXXX-XXXX-XXXX-XXXX` (four hexadecimal groups) shown in the Wallet. It is not a DID.
- **Decision log**: `guard.log`, one JSON line per sensitive decision, written by `packages/guard/src/log.ts`.

## Bug Details

### Bug Condition

**H31.** The bug manifests when a call repeats the executed content of an earlier denied call but `tool_input` differs in a descriptive field, or (for shell tools) in whitespace. `guard.ts` (line 377) calls `actionHash(hook.toolName, hook.toolInput)`, which hashes `canonicalJson` of the entire input, so any byte of a descriptive field changes the hash and `isCoolingDown` finds no match.

**Formal Specification:**
```
FUNCTION isBugCondition31(X)
  INPUT: X of type { earlier: ToolCall, later: ToolCall }   // both PreToolUse calls, earlier was denied
  OUTPUT: boolean

  RETURN ( isShellByShape(X.earlier) AND isShellByShape(X.later)
           OR X.earlier.toolName = X.later.toolName )
         AND executedContent(X.earlier) = executedContent(X.later)
         AND ( descriptiveFields(X.earlier.toolInput) != descriptiveFields(X.later.toolInput)
               OR X.earlier.toolName != X.later.toolName     // Crew: tool_name is the command text
               OR ( isShellByShape(X.earlier)
                    AND X.earlier.command != X.later.command
                    AND collapse(X.earlier.command) = collapse(X.later.command) ) )
END FUNCTION
```

where `isShellByShape(C)` holds when `C.toolInput.command` is a string AND (`toolKind(C.toolName)` = `shell` OR `trim(C.toolName)` = `trim(C.toolInput.command)`), and `executedContent` is the command and working directory for shell tools, the path and content or operation for `fs_write`, and every non-descriptive field for other tools; `collapse(s)` trims `s` and replaces each run of whitespace with one space.

**H33.**
```
FUNCTION isBugCondition33(X)
  INPUT: X of type KeyRead   // any call to readAgentIdentity, readKeyFile or the key store
  OUTPUT: boolean

  RETURN keyFileVersion(X.storeDir) = 2
         AND X.dpapi = undefined
         AND X.caller IN { bind, any caller that omits the Dpapi }
END FUNCTION
```

A second symptom shares the same entry point: for a v2 file, `keystore.ts` returns `unreadable` both for "file absent" (`readKeyFile` catches the read error) and for "cannot decrypt" (`identityFromBlob`), so no caller can tell them apart.

**H32.**
```
FUNCTION isBugCondition32(X)
  INPUT: X of type string   // the --owner value
  OUTPUT: boolean

  RETURN trim(X) MATCHES /^[0-9A-Fa-f]{4}(-[0-9A-Fa-f]{4}){3}$/
END FUNCTION
```

**Doctor.**
```
FUNCTION isBugConditionDoctor(X)
  INPUT: X of type { status: AgentStatus, now: number }
  OUTPUT: boolean

  RETURN X.status.keyReadable
         AND X.status.binding = 'valid'
         AND parse(X.status.expires) - X.now <= 7 days
END FUNCTION
```

### Examples

- **H31, descriptive change.** Attempt 1: `{ "command": "echo prueba negada", "explanation": "Prueba" }`, denied. Attempt 2: `{ "command": "echo prueba negada", "explanation": "Prueba de nuevo" }`. Today: different hash (`bd2a43f6…` vs `2b7a27eb…`), new Owner message. Expected: same hash, `retry_cooldown`, no challenge, no message.
- **H31, whitespace.** `echo  hola ` and `echo hola` today hash differently. Expected: same hash.
- **H31, Crew tool_name.** In Crew, `tool_name` is `echo prueba negada` and `tool_input.command` is `echo prueba negada`. A retry arrives as `tool_name` `echo  prueba negada ` with the same command modulo whitespace. Today: different hash (the raw command enters the hash through `toolName`, and `toolKind` does not return `shell`). Expected: same hash.
- **H31, still different.** `echo hola` vs `echo adios`, or same command in a different `cwd`, or `fs_write` with a different `path`, `content` or `operation`. Expected: different hashes (new action, normal approval).
- **H31, other tool.** `fs_read { path: "/a", offset: 0 }` vs `{ path: "/a", offset: 10 }`. Expected: different hashes. `grep { query: "x", explanation: "a" }` vs `{ query: "x", explanation: "b" }`. Expected: same hash.
- **H33.** After `ttt-agent protect`, `ttt-agent bind --owner did:jwk:…` prints "no agent key found. Run "ttt-agent init" first." and exits 1. Expected: reads the key through `Dpapi` and shows the QR.
- **H33, undecryptable.** v2 file protected for another Windows user. Today: "no agent key found". Expected: "key file exists but cannot be decrypted (protected for another Windows user or damaged)", with no `ttt-agent init` suggestion.
- **H32.** `--owner C616-3C8C-EBF1-E354` gives the generic invalid-DID error. Expected: the fingerprint hint, exit 1, no network call. `--owner nonsense` keeps the old message.
- **Doctor edge.** Binding expiring in exactly 7 days: WARN. In 7 days and 1 second: `ok`. Already expired but reported valid: WARN, not hidden.

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- A different tool or different executed content is a new action and gets a normal approval request (3.1).
- Burst limit `owner_paused`, denial recording, `TTT_GUARD_RETRY_COOLDOWN` and `TTT_GUARD_DENIAL_BURST` rules, codes and durations (3.2).
- Fail closed on every verification failure; all other decisions and exit codes (3.3).
- Decision-log fields, tool-name redaction and 256-character cut, no `tool_input` values, no secrets. `retry-denials.json` keeps `{"version":1,"entries":[{h,at}]}`; old entries stop matching and expire (3.4).
- `bind` with a v1 key: fingerprint check, QR, pairing code and confirmation prompt (3.5).
- `status`, `init`, `protect` and the Guard binding check behave as today, apart from the clearer missing versus undecryptable wording (3.6).
- Valid `did:jwk` for `--owner`, omitted `--owner`, and invalid non-fingerprint values (3.7).
- Doctor results, exit codes and fix lines for every other check, and for bindings valid for more than 7 days, missing, or with an absent store (3.8).
- Relay protocol, Wallet, Seal, Registry, Gatekeeper; no new cryptography (3.9).

**Scope:**
All inputs outside C31, C33, C32 and CD are unaffected. This includes:
- First-time calls and calls whose executed content differs from every recorded denial.
- Reads of v1 key files, and v2 reads that already pass a working `Dpapi`.
- `--owner` values that are valid DIDs or are not fingerprint-shaped.
- Doctor runs with a binding valid for more than 7 days.

## Hypothesized Root Cause

1. **H31: hash input is too broad.** `actionHash` hashes the whole `tool_input` via `canonicalJson`. Confirmed in `cooldown.ts` and `guard.ts` line 377. Whitespace sensitivity follows from hashing the raw command string. A second cause is confirmed from `guard.log`: in Kiro Crew `tool_name` is the visible title, which for the shell tool is the command text itself (`"tool": "echo prueba negada"`). So `toolKind(hook.toolName)` does not return `shell` for Crew calls, whitespace collapsing would not apply, and the raw command would still enter the hash through `toolName`. Shell must therefore also be detected by shape, and the tool name must stay out of the shell hash. Unconfirmed in a real run: which descriptive field the Crew shell tool sends. `guard.log` does not record field names, which is why the log change is part of the fix. The action key must therefore treat the descriptive list as best-effort and rely on the field-name log to extend it.
2. **H33: missing wiring.** `bind.ts` line 162 calls `readAgentIdentity(deps.fs, options.storeDir)` with no `Dpapi`, and `BindDeps` has no `runner` or `proc` to build one. `status.ts` already builds `Dpapi` as `options.dpapi ?? (win32 && runner ? createDpapi(runner, SystemRoot) : undefined)`. Audit result of non-test callers: `bind.ts` omits it (defect); `status.ts` and `binding.ts` pass it; `init.ts` handles v2 through `readKeyFile` and v1 through `readAgentIdentity` (a `Dpapi` is not needed there); `protect.ts` parses the file itself and builds `Dpapi`. `tools/doctor` has no direct key read: it uses the Guard's `runStatus` through the agent port, so the audit must confirm `real-ports.ts` runs `runStatus` with a runner so that `status` builds a real `Dpapi`.
3. **H33: lossy result type.** `readKeyFile` maps any read error to `unreadable`, and `identityFromBlob` maps "no Dpapi", "not Windows", "DPAPI failure" and "DID mismatch" to the same `unreadable`. `bind.ts` line 164 then maps `unreadable` to `keyMissing`. `StoreResult` already declares `missing` but `readKeyFile` never returns it.
4. **H32: no shape check.** `canonicalDid` returns `undefined` for any non-DID string and `runBind` prints `ownerInvalid` without inspecting the value.
5. **Doctor: no date logic.** `agentBindingCheck` returns `ok` for `binding === 'valid'` and never compares `status.expires` to `ctx.ports.clock.now()`.

## Correctness Properties

Property 1: Bug Condition - Action key covers only executed content

_For any_ two tool calls where the bug condition holds (isBugCondition31 returns true), the fixed `actionHash` SHALL return the same hash for both, so the Guard denies the later call with `retry_cooldown` while the cooldown lasts and creates no challenge and no Owner message. The hash SHALL vary with the executed content: trimmed and whitespace-collapsed command and working directory for shell tools (detected by canonical tool kind or by shape, with `tool_name` excluded from the hash, so Crew calls whose `tool_name` is the command text, including whitespace variations of that `tool_name`, hash the same), path and content or operation for `fs_write`, every non-descriptive field for other tools.

**Validates: Requirements 2.1, 2.2**

Property 2: Bug Condition - Decision log records field names only

_For any_ sensitive decision, the fixed Guard SHALL write a decision-log line that also contains the sorted list of `tool_input` field names, and SHALL NOT write any `tool_input` value or secret. `retry-denials.json` SHALL still hold only hashes and times.

**Validates: Requirements 2.3**

Property 3: Bug Condition - Every key reader reads a protected key and tells missing from undecryptable

_For any_ command that reads the agent key (`bind`, `status`, `init`, `protect`, the Guard binding check, the doctor check) and any v2 key file with a valid `Dpapi`, the fixed code SHALL read the key and continue. _For any_ store with no key file the result SHALL be `missing` with a message pointing to `ttt-agent init`. _For any_ v2 key file that cannot be decrypted the result SHALL be `undecryptable` with a message that does not suggest `ttt-agent init`.

**Validates: Requirements 2.4, 2.5, 2.6**

Property 4: Bug Condition - Fingerprint passed to --owner gets a hint

_For any_ `--owner` value that is a fingerprint (isBugCondition32 returns true), the fixed `runBind` SHALL print the fingerprint hint, exit 1 and make no network call. _For any_ other invalid value it SHALL print the existing invalid-DID message.

**Validates: Requirements 2.7**

Property 5: Bug Condition - Doctor warns when the binding expires within 7 days

_For any_ doctor run where the bug condition holds (isBugConditionDoctor returns true), the fixed `agent.binding` check SHALL return `warn` with the fix "run ttt-agent bind again". Exactly 7 days remaining SHALL warn, more than 7 days SHALL NOT warn, and an already expired binding SHALL NOT be reported as `ok`.

**Validates: Requirements 2.8**

Property 6: Preservation - Unchanged decisions, formats and results

_For any_ input where the bug condition does NOT hold, the fixed code SHALL produce the same result as the original code: new actions get normal approval, burst and cooldown rules and codes are unchanged, every verification failure still denies, the decision-log fields and `retry-denials.json` format are unchanged, `bind` with a v1 key and a valid or absent `--owner` works as before, other doctor checks and bindings valid for more than 7 days report as before.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9**

## Fix Implementation

### Changes Required

Assuming the root cause analysis is correct.

**H31: action key and log fields**

**File**: `packages/guard/src/core/action-key.ts` (new, pure, no I/O)

**Function**: `actionKey(toolName, toolInput, kind, policy)`

1. **Descriptive set.** Export `DESCRIPTIVE_FIELDS = ['explanation','summary','description','reason','title','comment','note','purpose']`. A top-level field is descriptive when its lowercased name is in the set. Nested objects are not stripped: nested values are executed content (for example a `content` object).
2. **Shell kind, detected by kind or by shape.** Export `isShellCall(toolName, toolInput, kind, policy)`: true when `toolInput` has a string `command` field AND (`kind` is `shell` OR `trim(toolName)` equals `trim(toolInput.command)`). In Crew the `tool_name` is the visible title, which for the shell tool is the command text, so `toolKind(toolName)` alone does not identify it. For the shell kind the key is `{ command, cwd }` and the tool name is NOT hashed. `command` is the strings found in `policy.commandFields` (in policy order), each trimmed and whitespace-collapsed with `/\s+/g`, joined with `\n`. `cwd` is the first string value among `cwd`, `workdir`, `working_directory`, `workingDirectory`, `working_dir` (constant `CWD_FIELDS`, with `working_dir` added), trimmed, or absent. The cwd is not path-resolved: two spellings of one directory give different keys, which is safe (a new approval).
3. **Other kinds, including `file_write`.** Key is `toolInput` without descriptive fields. `canonicalJson` (existing, `core/cooldown.ts`) still sorts keys and handles nesting.
4. **Hash.** `actionHash(toolName, toolInput, kind = 'other', policy = DEFAULT_POLICY)` in `packages/guard/src/cooldown.ts` hashes `JSON.stringify([ns, canonicalJson(actionKey(...))])`, where for shell calls (by kind or by shape) `ns` is the constant `'shell'` and the tool name is left out, and for every other call `ns` is the tool name. Existing two-argument test calls keep working (kind `other`; shell by shape still applies when `tool_name` equals the command). A shell-kind input with no string command falls back to the non-descriptive-fields key with the tool name, so a malformed input never collapses to an empty key shared by unrelated calls.
5. **Cooldown and guard.ts call site.** `cooldown.ts` `actionHash` delegates shell detection to `isShellCall`. `guard.ts` line 377 passes `toolKind(hook.toolName, policy)` and the loaded policy; the shape check runs inside `actionKey` so the call site needs no extra logic. Because the existing `cooldown.test.ts` expectations assume the tool name is hashed and whitespace is not collapsed, they MUST be updated (see Testing Strategy).

**File**: `packages/guard/src/log.ts` and the append call in `packages/guard/src/guard.ts`

6. **Log field names.** `DecisionLogEntry` gets `fields?: readonly string[]`. `formatLogLine` writes `fields` as the deduplicated, sorted list, each name passed through `redact(name, secrets)` and cut to 64 characters, at most 32 names. Names only, never values. The existing five fields and their order are unchanged. Entries without `fields` write `[]`. `guard.ts` fills `fields` from `Object.keys(hook.toolInput)` for every sensitive decision.

**H33: Dpapi wiring and distinct results**

**File**: `packages/guard/src/keystore.ts`

1. **New reason.** `StoreResult` reasons become `'unreadable' | 'missing' | 'malformed' | 'undecryptable'`. `readKeyFile` returns `missing` when `fs.exists` is false and `unreadable` when the file exists but cannot be read. `identityFromBlob` returns `undecryptable` for: no `Dpapi`, non-Windows platform, `unprotect` failure, wrong DID or key mismatch, bad recovered JWK. It still never returns the private key.
2. **Caller handling.** The Guard binding check keeps denying with `key_store_unreadable` for every non-ok result (fail closed, code unchanged). `status.ts` maps `missing` to `noKey`, `undecryptable` to a new `keyUndecryptable` message, and the rest to `keyUnreadable`. `init.ts` is unchanged except that `existingDid` still treats a v2 file as existing. The current status mapping `reason === 'unreadable' ? noKey : keyUnreadable` is corrected to the new reasons.

**File**: `packages/guard/src/agent-cli/dpapi-wiring.ts` (new)

3. **Shared helper.** `resolveAgentDpapi(deps, override?)` returns `override ?? (fs.platform() === 'win32' && deps.runner ? createDpapi(deps.runner, deps.proc.env('SystemRoot')) : undefined)`. `status.ts` uses it in place of its inline expression.

**File**: `packages/guard/src/agent-cli/bind.ts`, `bind-messages.ts`, `index.ts`

4. **Bind wiring.** `BindDeps` gains optional `runner` and `proc` (already present on `AgentCliRunDeps`, passed by `index.ts` line 82). `BindOptions` gains `dpapi?` as a test seam. `runBind` calls `readAgentIdentity(deps.fs, options.storeDir, resolveAgentDpapi(deps, options.dpapi))`.
5. **Messages.** `identity.reason` maps: `missing` to `keyMissing` ("no agent key found. Run "ttt-agent init" first."), `undecryptable` to new `keyUndecryptable` ("Error: the agent key file exists but cannot be decrypted (protected for another Windows user, or damaged). Do not run "ttt-agent init": it would replace the key."), `unreadable` and `malformed` to `keyUnreadable`.
6. **Audit gate.** The implementation task lists every call site found by `grep readAgentIdentity|readKeyFile|createDpapi` in `packages/guard` and `tools/doctor`, and records for each whether a v2 file can occur and whether a `Dpapi` is passed. A test in `repo.architecture.test.ts` style fails if a non-test file in `packages/guard/src` calls `readAgentIdentity` with fewer than three arguments outside `keystore.ts` itself, except `init.ts` v1 path (allow-listed with a comment).

**H32: fingerprint hint**

**File**: `packages/guard/src/agent-cli/bind.ts`, `bind-messages.ts`

7. **Shape check first.** Before `canonicalDid`, `runBind` tests `trim(owner)` against `FINGERPRINT_RE = /^[0-9A-Fa-f]{4}(-[0-9A-Fa-f]{4}){3}$/` and prints `ownerIsFingerprint` ("This looks like a fingerprint. --owner needs your full DID: in the Wallet open Identity and press Copy next to "Your DID (owner)"."), returns 1 before any read or network call. Other invalid values keep `ownerInvalid`. A valid `did:jwk` never matches the regex (it starts with `did:jwk:`).

**Doctor: binding expiry WARN**

**Files**: `tools/doctor/src/checks/agent.ts`, `tools/doctor/src/safe.ts`

8. **Warn logic.** In `agentBindingCheck`, when `binding === 'valid'` and `expires` parses (`Date.parse`; a date-only value counts as 00:00:00 UTC of that day), compute `remainingMs = expiresMs - ctx.ports.clock.now()`. If `remainingMs <= 7 * 86_400_000` return `{ status: 'warn', detail: detail.expiresSoon(isoDate), fix: fix('agentBindAgain') }`. This includes already expired values. If `expires` is missing or unparseable the check behaves as today.
9. **Safe text.** Add `MESSAGES.bindingExpiresSoon` and `detail.expiresSoon(isoDate)` (date shown only if it matches the existing `YYYY-MM-DD` pattern) and `FIXES.agentBindAgain: 'Run "ttt-agent bind" again.'` in `safe.ts`, following the existing fixed-text rules so no free text reaches the output.

**Documentation**

10. **`docs/local-e2e.md`:** the `bind` step with a protected key (works after `protect`, no extra flag), `--owner` needs the full DID and the fingerprint hint, the doctor binding-expiry warning at 7 days.
11. **`packages/guard/README.md`:** what the action key covers (executed content only, list of descriptive fields), the new `fields` decision-log member (names only), `bind` with protected keys, the new error messages (fingerprint, missing, undecryptable).
12. **`docs/threat-model.md`, "Retry cooldown per action" under "Approval fatigue":** the hash now covers only executed content (descriptive free text and shell whitespace are ignored). Add the residual risk: the model can still evade the cooldown by changing the executed content itself (a different command, path or argument), which then counts as a new action. The burst limit across all actions remains the control for that case.
13. **`docs/kiro-usage.md`:** one line noting this bugfix spec and its property tests, per project rules.

## Testing Strategy

### Validation Approach

Two phases: surface counterexamples on unfixed code, then verify the fix and preservation. Commands use pnpm package scripts only, for example `pnpm --filter @trick-or-trust/guard test -- --run` and `pnpm --filter @trick-or-trust/doctor test -- --run`. Never `npx`. Tests live next to the code; properties are in `*.property.test.ts`.

### Exploratory Bug Condition Checking

**Goal**: Show the failures on UNFIXED code and confirm or refute the root causes.

**Test Plan**: Write the tests below first and run them against the current code.

**Test Cases**:
1. **Descriptive field**: `actionHash('executeBash', {command:'echo a', explanation:'x'})` equals the hash with `explanation:'y'` (fails on unfixed code).
2. **Whitespace**: `'echo  a '` equals `'echo a'` (fails on unfixed code).
2a. **Crew-style shell**: `actionHash('echo prueba negada', {command:'echo prueba negada', explanation:'x'})` equals `actionHash('echo  prueba negada ', {command:' echo  prueba negada', explanation:'y'})` (fails on unfixed code, and would still fail with a fix that only relies on `toolKind(toolName)`).
3. **Bind with v2 key**: `runBind` with a v2 key file and a fake `Dpapi` reaches the offer post (fails: prints `keyMissing`).
4. **Undecryptable key**: v2 file with a failing fake `Dpapi` returns `undecryptable`, not `unreadable` (fails: same reason as missing).
5. **Fingerprint**: `runBind` with `--owner C616-3C8C-EBF1-E354` prints the hint (fails: prints `ownerInvalid`).
6. **Doctor boundary**: binding expiring in exactly 7 days gives `warn` (fails: `ok`).

**Expected Counterexamples**:
- Different hashes for inputs that differ only in `explanation` or whitespace.
- `bind` exits 1 with `keyMissing` for a valid v2 key.
- Possible causes if a test passes unexpectedly: the Crew shell tool uses a field outside the descriptive list (re-hypothesize; use the new `fields` log to find it), or `status`-only wiring already covers `bind` through another path.

### Fix Checking

**Goal**: For all inputs where the bug condition holds, the fixed code produces the expected behavior.

**Pseudocode:**
```
FOR ALL X WHERE isBugCondition31(X) DO
  ASSERT actionHash_fixed(X.earlier) = actionHash_fixed(X.later)
END FOR

FOR ALL X WHERE isBugCondition33(X) DO
  result := readKey_fixed(X with Dpapi wired)
  ASSERT result.ok
END FOR

FOR ALL X WHERE isBugCondition32(X) DO
  ASSERT runBind_fixed(X).stderr = ownerIsFingerprint AND exit = 1 AND networkCalls = 0
END FOR

FOR ALL X WHERE isBugConditionDoctor(X) DO
  ASSERT agentBindingCheck_fixed(X).status = 'warn' AND fix = agentBindAgain
END FOR
```

### Preservation Checking

**Goal**: For all inputs where the bug condition does NOT hold, the fixed code matches the original.

**Pseudocode:**
```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT original(X) = fixed(X)
END FOR
```

**Testing Approach**: Property-based testing, because it generates many inputs and finds edge cases that hand-written examples miss.

**Test Plan**: Keep the existing suites green (`guard.preservation.property.test.ts`, `unchanged-decisions.property.test.ts`, `cooldown.record.property.test.ts`, `guard.cooldown.property.test.ts`, `guard.burst.property.test.ts`, `bind.property.test.ts`, doctor check tests) and add the cases below.

**Test Cases**:
1. **v1 bind preservation**: `bind` with a v1 key and valid, absent or invalid non-fingerprint `--owner` behaves as before.
2. **Cooldown preservation**: denial recording, `owner_paused`, `retry_cooldown` for byte-identical inputs and fail-closed paths are unchanged.
3. **Log shape preservation**: the five existing fields are unchanged; only `fields` is added.
4. **Doctor preservation**: a binding valid for more than 7 days, none, unreadable or not valid returns the same outcome as today.

### Unit Tests

- `action-key.test.ts`: each descriptive name in several cases (`Explanation`, `EXPLANATION`); shell detection by kind and by shape (`tool_name` equal to the command, with and without surrounding whitespace; a string `command` whose `tool_name` differs and whose kind is not shell is NOT shell); the shell hash does not depend on `tool_name`; shell `cwd` including the `working_dir` spelling; `fs_write` path, content and operation; `fs_read` `path`, `offset`, `limit`; `grep` `query`; malformed shell input; hash is 64 lowercase hex.
- `cooldown.test.ts`: the existing expectations MUST be updated to the new behavior: the whitespace expectation (line 20) now expects equal hashes for `echo hola` and `echo hola `, and any expectation that the tool name or raw command text distinguishes shell hashes is replaced (shell hashes ignore `tool_name`; a different command or `cwd` still differs). Add Crew-style cases (`tool_name` equal to the command).
- `log.test.ts`: the line holds sorted, deduplicated field names, no values (a value planted in `tool_input` and a secret never appear), long and secret-like names are redacted and cut.
- `keystore.test.ts`: `missing` (no file), `unreadable` (read error), `undecryptable` (no `Dpapi`, non-Windows, failing `Dpapi`, DID mismatch); the private key never appears in the result.
- `bind.test.ts`: v2 key with a fake `Dpapi` proceeds to the offer; no `Dpapi` and no runner gives `keyUndecryptable`; missing key points to `init`; undecryptable message does not contain `init`; fingerprint hint, exit 1, zero network calls; invalid non-fingerprint keeps `ownerInvalid`; valid DID unchanged.
- `status.test.ts`: new `keyUndecryptable` wording; `missing` keeps `noKey`.
- Doctor `agent.test.ts`: expiry at exactly 7 days warns, at 7 days plus 1 second does not, already expired with `binding: 'valid'` warns, `expires` absent unchanged, the fix line is `Run "ttt-agent bind" again.`
- `docs.test.ts`: the three documents contain the new statements (existing pattern in `packages/guard/src/docs.test.ts`).

### Property-Based Tests

All use fast-check with the repo's existing arbitraries and `numRuns` conventions.

- `action-key.property.test.ts`, **same content, same hash**: generate a tool name, a kind, executed content, and a variation of descriptive fields (any subset of the eight names in random case with random string values) and, for shell, random leading, trailing and repeated whitespace (`\s` characters including tabs and newlines inside the command). Assert equal hashes and key-order independence. (Property 1)
- `action-key.property.test.ts`, **Crew-style shell calls**: generate a command, then two calls where `tool_name` equals the command (each independently wrapped in random surrounding whitespace and with random internal whitespace runs), `tool_input.command` is the command with independent whitespace variations, `tool_input` carries extra descriptive fields (random subset, random case, random values) and optionally a cwd under any of `cwd`, `workdir`, `working_directory`, `workingDirectory`, `working_dir`. Assert equal hashes. Also assert that a different collapsed command, or a different cwd, gives a different hash, and that the hash is the same whether `tool_name` is the command or any other string when the kind is `shell`. (Property 1)
- `action-key.property.test.ts`, **different content, different hash**: generate two inputs that differ in exactly one executed element (a command after collapsing, `cwd`, an `fs_write` path, content or operation, or any non-descriptive field of another tool). Assert different hashes. Include a guard against generator collisions by filtering inputs that are equal after normalization. (Property 1)
- `guard.cooldown.property.test.ts` (extended), **end to end**: after a decline, a second call with the same executed content and different `explanation` is denied with `retry_cooldown`, creates no challenge and sends no Owner message; a call with different executed content is not. (Properties 1 and 6)
- `log.property.test.ts`, **names only**: for random `tool_input` objects, the parsed log line has `fields` equal to the sorted unique keys (after the length and count caps) and the serialized line contains none of the generated values or the registered secrets. (Property 2)
- `key-readers.property.test.ts`, **every reader, v2 key**: for each reader (`bind`, `status`, `init`, `protect`, the Guard binding check, the doctor path through `runStatus`) and random key pairs, with a valid fake `Dpapi` the key is read; with no key file the outcome is `missing` and the message mentions `ttt-agent init`; with a `Dpapi` that fails or a blob for another key the outcome is `undecryptable` and the message does not mention `ttt-agent init`. The set of readers is derived from the audit list so a new reader must be added. (Property 3)
- `bind.owner.property.test.ts`, **fingerprint**: any four hexadecimal groups of four characters, in any letter case and with surrounding whitespace, prints the hint and makes zero network calls; any string that is neither a fingerprint nor a valid DID prints `ownerInvalid`; any valid `did:jwk` is never classified as a fingerprint. (Property 4)
- Doctor `agent.binding.property.test.ts`, **boundary**: for random `now` and random offsets, `warn` iff `expires - now <= 7 days` (including negative offsets); `ok` otherwise; the detail contains only fixed text and an ISO date. (Property 5)

### Integration Tests

- Guard end-to-end harness (`src/e2e/harness.ts`): two calls to the same shell command with a changed `explanation`; the first is declined through the fake Relay, the second returns `retry_cooldown` with zero extra Relay posts and zero Owner messages. `guard.log` shows the same tool and the sorted field names for both.
- Protected-key flow with `createFakeDpapi`: `init` (v2), `status`, `bind` with `--owner`, then Guard binding check, all reading the same key.
- Doctor run through the fake ports with a protected store: binding with 6 days left yields `warn` and a non-failing exit code consistent with existing WARN handling.
- Manual check on Windows (Edge Wallet, Crew over Telegram): repeat the `echo prueba negada` scenario and confirm one Owner message, and read `fields` in `guard.log` to confirm the real shell tool's input names. Run `pnpm ttt-doctor` with a binding close to expiry.
