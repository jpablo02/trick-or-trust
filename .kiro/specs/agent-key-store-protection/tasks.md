# Implementation Plan: Agent Key Store Protection

## Overview

Implementation is TypeScript (strict, Node.js 22) inside `packages/guard`, following the approved design. Work goes bottom-up: seams and pure cores first (key file, ACL, path logic), then the Windows edges (ICACLS, DPAPI), the `ttt-agent` commands, the Guard check modes, the hooks and agent spec, production wiring, the Windows smoke test and the documentation. Every task is required, including tests, property-based tests, the smoke test and docs.

Rules for every task:
- Pure functions live in `packages/guard/src/core/` (no `node:*`, no `Date`, functions of 50 lines or fewer). Side effects live in edge modules reached through `deps.ts`.
- Property tests use fast-check, run at least 100 times, sit in `*.property.test.ts` files next to the code, and carry the comment `Feature: agent-key-store-protection, Property N: <title>`.
- Use pnpm only: `pnpm --filter @trick-or-trust/guard test --run` and `pnpm --filter @trick-or-trust/guard typecheck`. Never use `npx`. Add no dependency to any `package.json`.
- Change nothing under `apps/relay`, `apps/wallet` or `packages/seal`.

## Tasks

- [x] 1. Add the shared seams and small foundations
  - [x] 1.1 Extend `deps.ts`, the Fs adapter and the test helpers
    - In `packages/guard/src/deps.ts` add `RunResult`, `ProcessRunner`, `DpapiErrorCode`, `DpapiResult`, `Dpapi`, `Fs.realpathNative`, and optional `runner?` on `GuardDeps` and `AgentCliDeps`
    - Implement `realpathNative` in `adapters/fs.ts` with `fs.promises.realpath.native`
    - Update `testing/fs.ts` (in-memory `realpathNative` with symlinks, junctions and 8.3 aliases, `platform: 'win32'`), and add a recording fake `ProcessRunner` and a reversible fake `Dpapi` under `testing/`
    - Keep existing tests compiling and passing
    - _Requirements: 5.5, 13.4, 13.5, 16.7, 17.3, 17.6_
  - [x] 1.2 Add the `key_store_off_limits` deny code and the `--check-paths` argument
    - In `core/deny.ts` add the catalog entry `key_store_off_limits` (at most 160 characters with the shared retry hint); keep it out of `COOLDOWN_CODES`
    - In `config/args.ts` add `checkPaths?: ProtectedTool | 'any'`; accept `--check-paths` and `--check-paths=<fs_read|grep|glob>`; combine with `--assume-sensitive`, `--policy` or an unknown tool as `args_invalid`
    - Export the `ProtectedTool` type
    - _Requirements: 12.8, 12.9, 15.1_
  - [x] 1.3 Implement the real process runner adapter
    - Create `adapters/runner.ts` over `node:child_process` `execFile` (argument array, no shell, stdin `input`, timeout, never rejects, stdout capped at 64 KiB)
    - _Requirements: 2.4, 5.2, 5.5, 16.7_

- [x] 2. Implement the versioned key file (pure)
  - [x] 2.1 Create `core/key-file.ts`
    - `parseKeyFile` (total, strips a BOM, checks V2 `did` against `jwkToDid(publicJwk)`, P-256 public key, base64 blob), `printKeyFileV1`, `printKeyFileV2` with field order `v, protection, did, publicJwk, blob`
    - Export `KeyFile`, `KeyFileV1`, `KeyFileV2`
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.7_
  - [x] 2.2 Write property test for the key file round trip
    - File `core/key-file.roundtrip.property.test.ts`
    - **Property 1: Key file round trip**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.6**
  - [x] 2.3 Write property test for malformed key files
    - File `core/key-file.malformed.property.test.ts`
    - **Property 2: Malformed key files are rejected**
    - **Validates: Requirements 6.4, 6.5**

- [x] 3. Implement the ACL logic (pure)
  - [x] 3.1 Create `core/acl.ts`
    - `parseWhoami`, `buildAclCalls` (`/reset`, `/inheritance:r`, `/grant:r` for `*<SID>` and `*S-1-5-18`, `(OI)(CI)F` for directories), `parseIcaclsAces`, `verifyAcl` (ASCII-reduced names, inherited rule), `protectionLevel`, `storeInWorkspace`
    - _Requirements: 2.3, 2.4, 2.5, 2.6, 3.1, 3.4, 3.5, 19.1, 19.4, 19.5, 19.7_
  - [x] 3.2 Write property test for ACL command shape
    - File `core/acl.commands.property.test.ts`
    - **Property 3: ACL commands use SIDs, argument arrays and inheritance removal**
    - **Validates: Requirements 2.3, 2.4, 2.5, 17.1**
  - [x] 3.3 Write property test for the ACL verdict
    - File `core/acl.verdict.property.test.ts`
    - **Property 5: ACL verdict is exactly the two principals with Full control**
    - **Validates: Requirements 3.1**
  - [x] 3.4 Write property test for the protection level
    - File `core/acl.level.property.test.ts`
    - **Property 6: Protection level follows the three conditions**
    - **Validates: Requirements 3.4, 3.5, 19.3**
  - [x] 3.5 Write property test for Store_In_Workspace
    - File `core/acl.workspace.property.test.ts`
    - **Property 21: Store_In_Workspace is a pure containment test**
    - **Validates: Requirements 19.1, 19.2, 19.4, 19.5, 19.7**
  - [x] 3.6 Write unit tests for the ACL parser and verifier
    - File `core/acl.test.ts` with sample icacls outputs: localized `BUILTIN\Administradores`, an inherited entry, an extra user, a missing SYSTEM entry, deny entry; `parseWhoami` samples
    - _Requirements: 3.1, 17.2_

- [x] 4. Implement the ACL edge
  - [x] 4.1 Create `acl.ts`
    - `resolvePrincipals` (`whoami.exe /user /fo csv /nh`, fixed PowerShell script for account names), `hardenStore` (directory and the four known files, 15 s timeout per call), `verifyStore`
    - Use absolute `%SystemRoot%\System32` executable paths; fail closed when `SystemRoot` is unset or the runner is missing
    - Print no SID, path or raw icacls output
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 3.1, 3.2, 3.6_
  - [x] 4.2 Write property test for the SID gate
    - File `acl.edge.property.test.ts`
    - **Property 4: Only a valid SID reaches icacls**
    - **Validates: Requirements 2.6, 3.2**
  - [x] 4.3 Write unit tests for the ACL edge
    - File `acl.test.ts`: call order (reset, inheritance, grant), timeout treated as failure, missing runner, `SystemRoot` unset
    - _Requirements: 2.7, 3.2, 17.1_

- [x] 5. Implement DPAPI and read V2 keys in the key store
  - [x] 5.1 Create `dpapi.ts`
    - `createDpapi(runner, systemRoot)`: absolute `powershell.exe` path, `-NoProfile -NonInteractive -EncodedCommand`, fixed script, data only on stdin, 20 s timeout, output validated as base64 (at most 64 KiB), failure values carry only a fixed code
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8_
  - [x] 5.2 Write property test for DPAPI data routing
    - File `dpapi.stdin.property.test.ts`
    - **Property 7: DPAPI data travels only on stdin**
    - **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.6**
  - [x] 5.3 Write property test for DPAPI failures
    - File `dpapi.failure.property.test.ts`
    - **Property 8: DPAPI failures carry only a fixed code**
    - **Validates: Requirements 5.7**
  - [x] 5.4 Update `keystore.ts` for V1 and V2
    - Add `readKeyFile`; `readAgentIdentity(fs, dir, dpapi?)` accepts V1 and V2; V2 unprotects, derives the DID from the recovered JWK, requires a match, and drops the key at once
    - Any failure, a missing `Dpapi`, or a non-Windows platform returns `unreadable`, mapped by `loadBinding` to `key_store_unreadable`; no fallback source
    - _Requirements: 6.3, 9.1, 9.2, 9.3, 9.4, 9.5, 16.5, 16.6_
  - [x] 5.5 Write unit tests for DPAPI and the key store
    - Files `dpapi.test.ts` and `keystore.test.ts`: fixed arguments, V1 still accepted, V2 DID mismatch, V2 on POSIX, DPAPI timeout, elapsed-time measurement helper used by the README note
    - _Requirements: 9.1, 9.2, 9.4, 9.6, 9.7, 17.3, 17.5_

- [x] 6. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Implement the `ttt-agent` commands
  - [x] 7.1 Create `agent-cli/protect.ts` and `agent-cli/protect-messages.ts`
    - `runProtect`: non-Windows prints the not-applicable message and changes nothing; Windows hardens and verifies the ACL, migrates V1 to V2 with the same DID (protect, unprotect check in memory, atomic write, read back and unprotect again, restore V1 text on failure), is idempotent for V2, evaluates Store_In_Workspace and prints fixed warnings
    - Leave no plaintext copy, backup or temp file
    - _Requirements: 2.2, 3.2, 3.6, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 10.2, 19.1, 19.2, 19.4, 19.5, 19.6_
  - [x] 7.2 Update `agent-cli/init.ts`
    - Windows flow: mkdirp, `hardenStore` on the directory, `dpapi.protect` (failure writes no key file, prints fixed message with code, exit 1), atomic write of V2, `hardenStore` on files, `verifyStore`; ACL failure only warns
    - Print the old Windows warning only when the ACL is not verified; leave an existing V1 untouched with a `ttt-agent protect` hint; POSIX keeps V1 with modes 0700 and 0600
    - _Requirements: 2.1, 3.2, 3.3, 7.1, 7.2, 7.3, 7.4, 10.1, 10.2_
  - [x] 7.3 Update `agent-cli/status.ts` and `agent-cli/index.ts`
    - Add the `protect` command and the `protection: strong|weak|mode-only` line with one remedy line per failed condition; never print keys, blobs, SIDs or icacls output
    - _Requirements: 3.4, 3.5, 3.6, 19.3, 19.6_
  - [x] 7.4 Write property test for `protect`
    - File `agent-cli/protect.property.test.ts`
    - **Property 9: Protect preserves identity, leaves no plaintext and is idempotent**
    - **Validates: Requirements 7.2, 8.1, 8.2, 8.3, 8.4, 8.5, 8.8, 16.6**
  - [x] 7.5 Write property test for non-Windows behavior
    - File `agent-cli/posix.property.test.ts`
    - **Property 11: Off Windows no platform tool runs**
    - **Validates: Requirements 8.7, 10.1, 10.2**
  - [x] 7.6 Write unit tests for the commands
    - Files `agent-cli/init.test.ts`, `protect.test.ts`, `status.test.ts`: init order (directory, ACL, key), DPAPI failure in init, existing V1 hint, `protect` twice changes nothing, missing or garbage key, Store_In_Workspace for a store inside the Crew workspace, inside `TTT_WORKSPACE_ROOT`, equal to each, and outside both (for `protect` and `status`), skipped note without `USERPROFILE`
    - _Requirements: 7.1, 7.3, 7.4, 8.5, 8.6, 17.4, 17.13, 19.4_

- [x] 8. Implement the path and mention logic
  - [x] 8.1 Create `core/store-path.ts` and `core/tool-id.ts`
    - `normalizePathText`, `expandHome`, `isUnder`, `splitGlob`, `globReaches`, `textNamesPath`, `extractPathTokens`; `identifyProtectedTool`, `stringsOf`, `PROTECTED_TOOLS`
    - _Requirements: 12.7, 12.8, 13.2, 13.3, 13.4, 13.6, 14.1, 14.2, 14.3, 15.2_
  - [x] 8.2 Write property test for glob reach
    - File `core/store-path.glob.property.test.ts`
    - **Property 15: Glob reach is decided by the literal prefix and the segments**
    - **Validates: Requirements 14.1, 14.2, 14.3, 14.4, 14.6**
  - [x] 8.3 Create `store-guard.ts`
    - `loadStoreForms`, `resolveCandidate` (textual and `realpathNative` forms, longest existing prefix, non-`ENOENT`/`ENOTDIR` errors count as inside), `pathCheck` (at most 64 candidates, 450 ms budget, `grep` shortcut with no Fs call), `mentionCheck` (text step plus resolved path tokens)
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.7, 12.9, 12.10, 12.11, 13.1, 13.5, 13.7, 13.8, 14.4, 14.5, 15.2, 15.3, 15.7, 15.8_
  - [x] 8.4 Write property tests for the path resolver
    - File `store-guard.resolve.property.test.ts`
    - **Property 12: Every spelling of a store path is inside**
    - **Property 13: Paths outside the store stay outside**
    - **Validates: Requirements 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.8, 13.9, 13.10**
  - [x] 8.5 Write property test for resolution errors
    - File `store-guard.errors.property.test.ts`
    - **Property 14: Resolution errors fail closed**
    - **Validates: Requirements 13.7, 16.8**

- [x] 9. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 10. Wire the checks into the Guard
  - [x] 10.1 Update `guard.ts`
    - Add `pathCheckFlow` after `readInput` when `--check-paths` is set; add the mention step for shell and write tools before classification (split `isSensitive` so the loaded policy is reused); deny with `key_store_off_limits`, set `state.sensitive = true` so `guard.log` gets one line, and create no challenge, Relay call, Telegram message or retry-denial record
    - Pass `Dpapi` to `readAgentIdentity`; map `internal_timeout` for budget overruns
    - _Requirements: 9.1, 9.2, 12.1, 12.6, 12.12, 15.1, 15.4, 15.5, 15.6, 16.1, 16.3, 16.8_
  - [x] 10.2 Write property tests for the path check mode
    - File `path-check.property.test.ts`
    - **Property 16: Path check mode decision**
    - **Property 17: Denials by the two checks have no side effects and log no text**
    - **Validates: Requirements 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 12.9, 12.10, 12.12, 14.5, 15.4, 15.5**
  - [x] 10.3 Write property test for the mention check
    - File `mention-check.property.test.ts`
    - **Property 18: A command that names the store is denied at once**
    - **Validates: Requirements 15.1, 15.2, 15.3, 15.9**
  - [x] 10.4 Write property test for unreadable V2 keys
    - File `key-store.guard.property.test.ts`
    - **Property 10: Unreadable V2 keys always deny without leaks**
    - **Validates: Requirements 3.6, 9.1, 9.2, 9.3, 9.4, 9.5, 16.4**
  - [x] 10.5 Write property test for unchanged decisions
    - File `unchanged-decisions.property.test.ts`
    - **Property 19: Calls that do not name the store keep their decision**
    - **Validates: Requirements 15.6, 16.1, 16.5, 16.6**
  - [x] 10.6 Write unit tests for the Guard checks
    - File `guard.store.test.ts`: live-observed `fs_read` shape (`path`, `offset`, `limit`) for `fs_read` and "Read File" inside and outside the store; `grep` with `query` and `explanation` under "Grep Search" exits 0 with no Fs call; shell and write calls in each spelling exit 2 with no notification, challenge or retry-denial record; a shell call not naming the store reaches the existing flow; extend `messages.catalog.test.ts` for the new code
    - _Requirements: 12.1, 12.2, 12.3, 15.1, 15.6, 17.5, 17.10, 17.11, 17.12_

- [x] 11. Update the hooks, the agent spec and the hook checker
  - [x] 11.1 Update shipped JSON and `hooks-check/validate.ts`
    - `agents/trick-or-trust.json`: `"allowedTools": []`, no `deniedPaths`, keep placeholders
    - `hooks/crew-hooks.json`: keep the three existing hooks, add `trick-or-trust-guard-read`, `-grep`, `-glob` (`PreToolUse`, timeout 300, `--check-paths=<tool>`)
    - `validate.ts`: six Crew hooks, command regex accepts `--assume-sensitive` or `--check-paths=(fs_read|grep|glob)` matching the matcher, report a violation when a protected tool is in `allowedTools`
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7_
  - [x] 11.2 Write property test for the hook checker
    - File `hooks-check/store-protection.property.test.ts`
    - **Property 20: The hook checker enforces the new rules**
    - **Validates: Requirements 11.4, 11.5, 17.9**
  - [x] 11.3 Update existing tests for the new hook count and warning text
    - Fix tests that assert three Crew hooks or the old `win32Warning` text; add unit checks that the shipped files pass the checker
    - _Requirements: 3.3, 11.3, 11.6, 17.9_

- [x] 12. Wire production adapters
  - [x] 12.1 Update `bin/guard.ts` and `bin/agent.ts`
    - Inject the real `ProcessRunner`, `createDpapi(runner, process.env.SystemRoot)` and `realpathNative`; confirm `repo.architecture.test.ts` still passes (pure `core/`, no new dependency, `apps/relay`, `apps/wallet`, `packages/seal` untouched)
    - _Requirements: 5.5, 5.8, 16.2, 16.7_

- [x] 13. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 14. Add the Windows opt-in smoke test
  - [x] 14.1 Write the smoke test
    - File `windows.smoke.test.ts`, runs only on `win32` with `TTT_WINDOWS_SMOKE=1` and is skipped otherwise
    - Apply and read back the ACL on a temp folder, create each store file kind and check its inherited ACL, protect and unprotect a test key with the real runner, measure both calls
    - _Requirements: 4.1, 4.2, 4.3, 17.7, 17.8_

- [x] 15. Write the documentation
  - [x] 15.1 Update `packages/guard/README.md`
    - Describe `ttt-agent protect`, the `protection: strong|weak|mode-only` line, V1 and V2 formats, Path_Check_Mode, the Mention_Check, the Store_In_Workspace warning, the measured DPAPI time per Guard run, that the hooks protect only where the gateway approves the call, and that Windows-only steps leave 0600/0700 in use elsewhere
    - _Requirements: 9.6, 10.3, 11.8, 18.1, 18.9, 18.10_
  - [x] 15.2 Update `docs/local-e2e.md`
    - Add `ttt-agent protect` after `ttt-agent init` and before the first Guard run on Windows
    - _Requirements: 18.2, 18.10_
  - [x] 15.3 Update `docs/threat-model.md`
    - Add the Live_Verification_Record dated 2026-11-23 (Crew 0.13.0, default agent `kirocrew`, empty `acp_backend`, Windows 11; `fs_read`, `grep`, `glob`, shell results; untested `allowedTools` bypass and `deniedPaths`; matcher names versus display names), a layer table, residual risk for same-user malware, the shell path as a separate path, the `grep` workspace limit, the non-ASCII account name limit, and a note on appending later results
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 10.3, 18.3, 18.4, 18.5, 18.6, 18.7, 18.9, 18.10_
  - [x] 15.4 Update `docs/kiro-usage.md`
    - Document the spec, hooks, property-based testing, the check of the Crew docs and the live check
    - _Requirements: 18.8, 18.10_
  - [x] 15.5 Write documentation tests
    - File `docs.test.ts`: assert the README, `threat-model.md` (record facts), `local-e2e.md` and `kiro-usage.md` contain the required statements
    - _Requirements: 1.1, 18.1, 18.2, 18.3, 18.8_

- [x] 16. Final checkpoint - Ensure all tests pass
  - Run `pnpm --filter @trick-or-trust/guard test --run` and `pnpm --filter @trick-or-trust/guard typecheck`. Ensure all tests pass, ask the user if questions arise.

## Notes

- Every task and sub-task is required; none is optional.
- Each correctness property from the design (1 to 21) has its own test sub-task, except Properties 12 and 13 and Properties 16 and 17, which share a file because they run on the same generators.
- Real ACL and DPAPI effects are covered only by the opt-in smoke test (task 14.1).
- Use `pnpm --filter @trick-or-trust/guard <script>`; never use `npx`.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3", "2.1", "3.1", "8.1"] },
    { "id": 2, "tasks": ["2.2", "2.3", "3.2", "3.3", "3.4", "3.5", "3.6", "4.1", "5.1", "8.2"] },
    { "id": 3, "tasks": ["4.2", "4.3", "5.2", "5.3", "5.4", "8.3"] },
    { "id": 4, "tasks": ["5.5"] },
    { "id": 5, "tasks": ["6"] },
    { "id": 6, "tasks": ["7.1", "8.4", "8.5"] },
    { "id": 7, "tasks": ["7.2"] },
    { "id": 8, "tasks": ["7.3"] },
    { "id": 9, "tasks": ["7.4", "7.5", "7.6"] },
    { "id": 10, "tasks": ["9"] },
    { "id": 11, "tasks": ["10.1", "11.1"] },
    { "id": 12, "tasks": ["10.2", "10.3", "10.4", "10.5", "10.6", "11.2", "11.3"] },
    { "id": 13, "tasks": ["12.1"] },
    { "id": 14, "tasks": ["13"] },
    { "id": 15, "tasks": ["14.1"] },
    { "id": 16, "tasks": ["15.1", "15.2", "15.3", "15.4"] },
    { "id": 17, "tasks": ["15.5"] },
    { "id": 18, "tasks": ["16"] }
  ]
}
```
