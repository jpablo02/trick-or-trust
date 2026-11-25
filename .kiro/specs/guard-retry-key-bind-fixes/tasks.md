# Implementation Plan

All tasks are required. Run tests with pnpm package scripts only (for example `pnpm --filter @trick-or-trust/guard test -- --run`), never `npx`.

- [x] 1. Write bug condition exploration tests
  - **Property 1: Bug Condition** - Unstable action hash, protected key read by bind, fingerprint in --owner, doctor expiry
  - **CRITICAL**: These tests MUST FAIL on unfixed code - failure confirms the bugs exist
  - **DO NOT attempt to fix the tests or the code when they fail**
  - **NOTE**: These tests encode the expected behavior - they validate the fix when they pass after implementation
  - **GOAL**: Surface counterexamples that demonstrate each bug exists
  - **Scoped PBT Approach**: Scope properties to the concrete failing cases below so failures are reproducible
  - Put the tests in `packages/guard/src/core/action-key.exploration.property.test.ts`, `packages/guard/src/agent-cli/bind.exploration.test.ts` and `tools/doctor/src/checks/agent.exploration.test.ts` (tests next to the code)
  - H31 descriptive field: for any two strings `a`, `b`, `actionHash('executeBash', {command:'echo a', explanation:a})` equals the hash with `explanation:b` (isBugCondition31)
  - H31 whitespace: `actionHash('executeBash', {command:'echo  a '})` equals `actionHash('executeBash', {command:'echo a'})`
  - H31 Crew-style shell: `actionHash('echo prueba negada', {command:'echo prueba negada', explanation:'x'})` equals `actionHash('echo  prueba negada ', {command:' echo  prueba negada', explanation:'y'})`
  - H33: `runBind` with a v2 key file and a fake `Dpapi` (`createFakeDpapi`) reaches the offer post instead of printing `keyMissing`
  - H33 undecryptable: a v2 file with a failing fake `Dpapi` returns reason `undecryptable`, not `unreadable`; an absent file returns `missing`
  - H32: `runBind` with `--owner C616-3C8C-EBF1-E354` prints the fingerprint hint, exits 1, makes no network call
  - Doctor: `agentBindingCheck` with `binding: 'valid'` and `expires` exactly 7 days after `clock.now()` returns `warn` with fix `Run "ttt-agent bind" again.`
  - Run on UNFIXED code with `pnpm --filter @trick-or-trust/guard test -- --run` and `pnpm --filter @trick-or-trust/doctor test -- --run`
  - **EXPECTED OUTCOME**: Tests FAIL (this is correct - it proves the bugs exist)
  - Document counterexamples found (for example different hashes for `explanation` `x` vs `y`; `bind` exits 1 with `keyMissing` for a valid v2 key; doctor returns `ok` at exactly 7 days)
  - If a test passes unexpectedly, re-hypothesize the root cause as the design describes
  - Mark task complete when the tests are written, run, and the failures are documented
  - _Requirements: 1.1, 1.2, 1.4, 1.6, 1.7, 1.8_

- [x] 2. Write preservation property tests (BEFORE implementing fix)
  - **Property 6: Preservation** - Unchanged decisions, formats and results
  - **IMPORTANT**: Follow observation-first methodology
  - Observe on UNFIXED code for inputs where no bug condition holds: a different command, path, content, cwd or `fs_read` `offset` gives a new hash and a normal approval; byte-identical repeated input gives `retry_cooldown`; burst limit gives `owner_paused`; every verification failure denies; the five decision-log fields and their order; `retry-denials.json` shape `{"version":1,"entries":[{h,at}]}`
  - Observe: `bind` with a v1 key and a valid, absent or invalid non-fingerprint `--owner` (for example `nonsense`) behaves as today, including fingerprint check, QR, pairing code and prompt
  - Observe: `status`, `init`, `protect` and the Guard binding check on v1 and v2 keys with a working `Dpapi`
  - Observe: doctor `agent.binding` for a binding valid for more than 7 days, missing, not valid, `expires` absent, or an absent store
  - Write property-based tests in `packages/guard/src/guard.preservation.property.test.ts` (extend or add alongside the existing file), `packages/guard/src/agent-cli/bind.preservation.property.test.ts` and `tools/doctor/src/checks/agent.preservation.property.test.ts`
  - Properties: for all inputs outside C31, C33, C32 and CD the result equals the observed result (from Preservation Requirements in design)
  - Confirm the existing suites are green on unfixed code: `guard.preservation.property.test.ts`, `unchanged-decisions.property.test.ts`, `cooldown.record.property.test.ts`, `guard.cooldown.property.test.ts`, `guard.burst.property.test.ts`, `bind.property.test.ts`, doctor check tests
  - Run tests on UNFIXED code
  - **EXPECTED OUTCOME**: Tests PASS (this confirms the baseline behavior to preserve)
  - Mark task complete when the tests are written, run, and passing on unfixed code
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9_

- [x] 3. Fix for unstable retry hash, protected key in bind, fingerprint hint and doctor expiry warning

  - [x] 3.1 Add the action key module (H31)
    - Create `packages/guard/src/core/action-key.ts` (pure, no I/O) exporting `DESCRIPTIVE_FIELDS`, `CWD_FIELDS` (including `working_dir`), `isShellCall(toolName, toolInput, kind, policy)` and `actionKey(toolName, toolInput, kind, policy)`
    - Shell by kind or by shape (string `command` AND (kind `shell` OR trimmed `tool_name` equals trimmed `command`)); key is `{command, cwd}` with trimmed, whitespace-collapsed command from `policy.commandFields` joined with `\n`, and the first string cwd found; tool name NOT in the shell key
    - Other tools (including `fs_write`): `toolInput` minus top-level descriptive fields matched case-insensitively; nested values kept
    - Malformed shell input (no string command) falls back to the non-descriptive-fields key with the tool name
    - Update `actionHash(toolName, toolInput, kind = 'other', policy = DEFAULT_POLICY)` in `packages/guard/src/cooldown.ts` to hash `JSON.stringify([ns, canonicalJson(actionKey(...))])` with `ns = 'shell'` for shell calls and the tool name otherwise
    - Update the call site in `packages/guard/src/guard.ts` (around line 377) to pass `toolKind(hook.toolName, policy)` and the loaded policy
    - _Bug_Condition: isBugCondition31(X) where executed content is equal but descriptive fields, shell whitespace or Crew tool_name differ_
    - _Expected_Behavior: same action hash, retry_cooldown, no challenge, no Owner message_
    - _Preservation: different executed content still gives a different hash and a normal approval; burst and cooldown rules unchanged_
    - _Requirements: 2.1, 2.2, 3.1, 3.2_

  - [x] 3.2 Add field names to the decision log (H31 diagnosis)
    - Add `fields?: readonly string[]` to `DecisionLogEntry` in `packages/guard/src/log.ts`
    - `formatLogLine` writes `fields` as sorted, deduplicated names, each redacted with `redact(name, secrets)`, cut to 64 characters, at most 32 names; entries without `fields` write `[]`; the five existing fields and their order stay unchanged
    - Fill `fields` from `Object.keys(hook.toolInput)` for every sensitive decision in `packages/guard/src/guard.ts`
    - Never write `tool_input` values; `retry-denials.json` keeps only hashes and times
    - _Bug_Condition: isBugCondition31(X), log gives no visibility of tool_input field names_
    - _Expected_Behavior: log line has sorted field names, no values, no secrets_
    - _Preservation: existing log fields, redaction and 256-character tool cut unchanged_
    - _Requirements: 2.3, 3.4_

  - [x] 3.3 Split missing and undecryptable key results (H33)
    - In `packages/guard/src/keystore.ts` change `StoreResult` reasons to `'unreadable' | 'missing' | 'malformed' | 'undecryptable'`
    - `readKeyFile` returns `missing` when `fs.exists` is false and `unreadable` when the file exists but cannot be read
    - `identityFromBlob` returns `undecryptable` for no `Dpapi`, non-Windows, `unprotect` failure, DID or key mismatch and bad recovered JWK; it never returns the private key
    - Guard binding check keeps denying with `key_store_unreadable` for every non-ok result
    - `packages/guard/src/agent-cli/status.ts` maps `missing` to `noKey`, `undecryptable` to a new `keyUndecryptable` message, the rest to `keyUnreadable`
    - Keep `init.ts` behavior, a v2 file still counts as an existing key
    - _Bug_Condition: isBugCondition33(X), absent and undecryptable share the reason unreadable_
    - _Expected_Behavior: distinct missing and undecryptable results and messages_
    - _Preservation: status, init, protect and Guard binding check behave as before apart from the wording_
    - _Requirements: 2.6, 3.3, 3.6_

  - [x] 3.4 Wire the Dpapi into bind through a shared helper and audit callers (H33)
    - Create `packages/guard/src/agent-cli/dpapi-wiring.ts` with `resolveAgentDpapi(deps, override?)` returning `override ?? (fs.platform() === 'win32' && deps.runner ? createDpapi(deps.runner, deps.proc.env('SystemRoot')) : undefined)`
    - Replace the inline expression in `status.ts` with the helper
    - Add optional `runner` and `proc` to `BindDeps` and `dpapi?` to `BindOptions`; pass them from `packages/guard/src/agent-cli/index.ts`; `runBind` calls `readAgentIdentity(deps.fs, options.storeDir, resolveAgentDpapi(deps, options.dpapi))`
    - In `bind-messages.ts` add `keyUndecryptable` ("Error: the agent key file exists but cannot be decrypted (protected for another Windows user, or damaged). Do not run "ttt-agent init": it would replace the key."); map `missing` to `keyMissing`, `undecryptable` to `keyUndecryptable`, `unreadable` and `malformed` to `keyUnreadable`
    - Audit: run `grep readAgentIdentity|readKeyFile|createDpapi` over `packages/guard` and `tools/doctor`; for each non-test call site record whether a v2 file can occur and whether a `Dpapi` is passed; fix every caller that omits it; confirm `tools/doctor` `real-ports.ts` runs `runStatus` with a runner so `status` builds a real `Dpapi`; record the audit table in the PR notes and in `docs/kiro-usage.md`
    - _Bug_Condition: isBugCondition33(X) where the v2 key is read without a Dpapi_
    - _Expected_Behavior: bind reads the protected key like status and continues with the offer_
    - _Preservation: bind with a v1 key unchanged; status, init, protect and Guard binding check unchanged_
    - _Requirements: 2.4, 2.5, 2.6, 3.5, 3.6_

  - [x] 3.5 Add the fingerprint hint to bind (H32)
    - In `bind.ts` test `trim(owner)` against `FINGERPRINT_RE = /^[0-9A-Fa-f]{4}(-[0-9A-Fa-f]{4}){3}$/` before `canonicalDid`
    - Add `ownerIsFingerprint` to `bind-messages.ts`: "This looks like a fingerprint. --owner needs your full DID: in the Wallet open Identity and press Copy next to "Your DID (owner)"."; return 1 before any key read or network call
    - Other invalid values keep `ownerInvalid`; valid `did:jwk` and omitted `--owner` are unchanged
    - _Bug_Condition: isBugCondition32(X) where --owner matches XXXX-XXXX-XXXX-XXXX_
    - _Expected_Behavior: fingerprint hint, exit 1, no network call_
    - _Preservation: valid did:jwk, omitted --owner and non-fingerprint invalid values unchanged_
    - _Requirements: 2.7, 3.7_

  - [x] 3.6 Add the doctor 7-day binding expiry WARN
    - In `tools/doctor/src/checks/agent.ts` `agentBindingCheck`: when `binding === 'valid'` and `expires` parses (`Date.parse`, date-only counts as 00:00:00 UTC), compute `remainingMs = expiresMs - ctx.ports.clock.now()`; if `remainingMs <= 7 * 86_400_000` (including already expired) return `warn` with `detail.expiresSoon(isoDate)` and fix `agentBindAgain`
    - In `tools/doctor/src/safe.ts` add `MESSAGES.bindingExpiresSoon`, `detail.expiresSoon(isoDate)` (date shown only when it matches `YYYY-MM-DD`) and `FIXES.agentBindAgain: 'Run "ttt-agent bind" again.'`
    - Missing or unparseable `expires` behaves as today
    - _Bug_Condition: isBugConditionDoctor(X) where the binding expires within 7 days_
    - _Expected_Behavior: warn with fix Run "ttt-agent bind" again._
    - _Preservation: other checks and bindings valid for more than 7 days unchanged_
    - _Requirements: 2.8, 3.8_

  - [x] 3.7 Write unit tests for the new behavior
    - `packages/guard/src/core/action-key.test.ts`: each descriptive name in several cases (`Explanation`, `EXPLANATION`); shell by kind and by shape (tool_name equal to the command with and without surrounding whitespace); a string `command` with a different tool_name and a non-shell kind is NOT shell; the shell hash ignores tool_name; shell cwd including `working_dir`; `fs_write` path, content and operation; `fs_read` `path`, `offset`, `limit`; `grep` `query`; malformed shell input; hash is 64 lowercase hex
    - Update `packages/guard/src/cooldown.test.ts`: the whitespace expectation (around line 20) now expects equal hashes for `echo hola` and `echo hola `; replace any expectation that tool name or raw command text distinguishes shell hashes; add Crew-style cases
    - `packages/guard/src/log.test.ts`: sorted, deduplicated field names, no values (a planted value and a secret never appear), long and secret-like names redacted and cut, entries without `fields` write `[]`
    - `packages/guard/src/keystore.test.ts`: `missing`, `unreadable`, `undecryptable` (no Dpapi, non-Windows, failing Dpapi, DID mismatch); the private key never appears in a result
    - `packages/guard/src/agent-cli/bind.test.ts`: v2 key with a fake Dpapi proceeds to the offer; no Dpapi and no runner gives `keyUndecryptable`; missing key points to `init`; the undecryptable message does not contain `init`; fingerprint hint, exit 1, zero network calls; non-fingerprint invalid keeps `ownerInvalid`; valid DID unchanged
    - v2-key unit tests for every other command that reads the key: `status.test.ts` (`keyUndecryptable` wording, `missing` keeps `noKey`), `init`, `protect`, the Guard binding check (`binding.ts`), and the doctor path through `runStatus`
    - `tools/doctor/src/checks/agent.test.ts`: exactly 7 days warns, 7 days plus 1 second does not, already expired with `binding: 'valid'` warns, `expires` absent unchanged, the fix line is `Run "ttt-agent bind" again.`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9_

  - [x] 3.8 Write property-based tests for the new behavior
    - `packages/guard/src/core/action-key.property.test.ts`, same content same hash: random tool name, kind, executed content, any subset of the eight descriptive names in random case with random values, random leading, trailing and repeated whitespace (tabs and newlines included) in shell commands; assert equal hashes and key-order independence (Property 1)
    - Same file, Crew-style shell calls: `tool_name` equals the command (each independently wrapped in whitespace and with internal whitespace runs), `tool_input.command` with independent whitespace variations, extra descriptive fields, optional cwd under `cwd`, `workdir`, `working_directory`, `workingDirectory` or `working_dir`; assert equal hashes; a different collapsed command or cwd gives a different hash; with kind `shell` the hash is the same whether tool_name is the command or any other string (Property 1)
    - Same file, different content different hash: two inputs differing in exactly one executed element (collapsed command, cwd, `fs_write` path, content or operation, or a non-descriptive field of another tool), filtering inputs equal after normalization (Property 1)
    - Extend `packages/guard/src/guard.cooldown.property.test.ts`: after a decline, a second call with the same executed content and a different `explanation` is denied with `retry_cooldown`, creates no challenge and sends no Owner message; different executed content is not (Properties 1 and 6)
    - `packages/guard/src/log.property.test.ts`: for random `tool_input` objects the parsed log line has `fields` equal to the sorted unique keys (after caps) and the serialized line contains none of the generated values or registered secrets (Property 2)
    - `packages/guard/src/key-readers.property.test.ts`: for each reader (`bind`, `status`, `init`, `protect`, the Guard binding check, the doctor path through `runStatus`) and random key pairs: valid fake Dpapi reads the key; no key file gives `missing` and the message mentions `ttt-agent init`; failing Dpapi or a blob for another key gives `undecryptable` and the message does not mention `ttt-agent init`; the reader list is derived from the audit list so a new reader must be added (Property 3)
    - `packages/guard/src/agent-cli/bind.owner.property.test.ts`: any four hex groups of four characters in any case with surrounding whitespace prints the hint with zero network calls; any string that is neither a fingerprint nor a valid DID prints `ownerInvalid`; a valid `did:jwk` is never classified as a fingerprint (Property 4)
    - `tools/doctor/src/checks/agent.binding.property.test.ts`: for random `now` and offsets, `warn` iff `expires - now <= 7 days` (negative offsets included), `ok` otherwise; the detail has only fixed text and an ISO date (Property 5)
    - _Requirements: 2.1, 2.2, 2.3, 2.5, 2.6, 2.7, 2.8, 2.9_

  - [x] 3.9 Write the architecture test and integration tests
    - Architecture test in the style of `repo.architecture.test.ts`: fail if a non-test file in `packages/guard/src` calls `readAgentIdentity` with fewer than three arguments outside `keystore.ts`, with the `init.ts` v1 path allow-listed and commented
    - Guard end-to-end harness (`src/e2e/harness.ts`): two calls to the same shell command with a changed `explanation`; the first is declined through the fake Relay, the second returns `retry_cooldown` with zero extra Relay posts and zero Owner messages; `guard.log` shows the same tool and the sorted field names for both
    - Protected-key flow with `createFakeDpapi`: `init` (v2), `status`, `bind` with `--owner`, then the Guard binding check, all reading the same key
    - Doctor run through the fake ports with a protected store: a binding with 6 days left gives `warn` and an exit code consistent with existing WARN handling
    - _Requirements: 2.4, 2.5, 2.8, 2.9, 3.3_

  - [x] 3.10 Update the documentation
    - `docs/local-e2e.md`: the `bind` step with a protected key (works after `protect`, no extra flag), `--owner` needs the full DID and the fingerprint hint, the doctor binding-expiry warning at 7 days
    - `packages/guard/README.md`: what the action key covers (executed content only, the list of descriptive fields), the new `fields` decision-log member (names only), `bind` with protected keys, the new messages (fingerprint, missing, undecryptable)
    - `docs/threat-model.md`, "Retry cooldown per action" under "Approval fatigue": the hash covers only executed content (descriptive text and shell whitespace ignored); residual risk that the model can still evade the cooldown by changing the executed content itself, with the burst limit as the control for that case
    - `docs/kiro-usage.md`: a line noting the `guard-retry-key-bind-fixes` bugfix spec, its bug condition exploration and property tests, and the caller audit
    - Extend `packages/guard/src/docs.test.ts` so the three documents (`docs/local-e2e.md`, `packages/guard/README.md`, `docs/threat-model.md`) must contain the new statements
    - _Requirements: 2.10_

  - [x] 3.11 Verify bug condition exploration tests now pass
    - **Property 1: Expected Behavior** - Stable action hash, protected key read, fingerprint hint, doctor expiry warning
    - **IMPORTANT**: Re-run the SAME tests from task 1 - do NOT write new tests
    - The tests from task 1 encode the expected behavior
    - Run the exploration tests with `pnpm --filter @trick-or-trust/guard test -- --run` and `pnpm --filter @trick-or-trust/doctor test -- --run`
    - **EXPECTED OUTCOME**: Tests PASS (confirms the bugs are fixed)
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8_

  - [x] 3.12 Verify preservation tests still pass
    - **Property 6: Preservation** - Unchanged decisions, formats and results
    - **IMPORTANT**: Re-run the SAME tests from task 2 - do NOT write new tests
    - Run the preservation property tests and the existing suites listed in task 2
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions)
    - Confirm all tests still pass after the fix

- [x] 4. Checkpoint - Ensure all tests, typecheck and build pass
  - Run `pnpm --filter @trick-or-trust/guard test -- --run` and `pnpm --filter @trick-or-trust/doctor test -- --run`
  - Run `pnpm --filter @trick-or-trust/guard typecheck` and `pnpm --filter @trick-or-trust/doctor typecheck`
  - Run `pnpm --filter @trick-or-trust/guard build` and `pnpm --filter @trick-or-trust/doctor build`
  - Confirm package names with each `package.json` before running; use pnpm only, never `npx`
  - Ensure all tests pass, ask the user if questions arise.
