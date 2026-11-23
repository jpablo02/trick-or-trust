# Requirements Document

## Introduction

Finding H13 from a real end-to-end run on Windows 11 (Spanish locale): the Agent_Key_Store (`%USERPROFILE%\.trick-or-trust\agent`) holds `agent-key.json` (the agent private key as plaintext JSON), `binding.json`, `guard.log` and `retry-denials.json`. Three facts were checked on that machine:

- `ttt-agent init` prints a warning because Node's 0600/0700 modes are ignored on Windows.
- The folder ACL is inherited: `NT AUTHORITY\SYSTEM`, `BUILTIN\Administradores` (a localized name) and the current user have Full control. Other standard users already have no access.
- The Crew agent spec `packages/guard/agents/trick-or-trust.json` lists `fs_read`, `grep` and `glob` in `allowedTools`. Pre-approved tools never reach the Crew permission gate, so the Guard never sees them. A prompt-injected agent can read `agent-key.json` and leak the private key.

This feature closes the gap in four layers: (1) restrict the store ACL on Windows, (2) encrypt the agent private key at rest with DPAPI (CurrentUser scope), (3) stop the agent from reading its own key store through the file tools, and (4) deny at once any shell or write call that names the key store path. The binding, the approval flow, the Relay, the Wallet, every existing Guard decision for calls that do not name the key store, and the fail-closed rule stay unchanged. The Guard never calls an LLM and never prints secrets. The work stays consistent with the `guard` and `guard-approval-fatigue-fix` specs.

### Verified findings

#### Live verification (Kiro Crew 0.13.0, 2026-11-23)

The Owner ran Hooks-page `PreToolUse` probe hooks on `fs_read`, `grep` and `glob` on Windows 11 with the default agent `kirocrew` and `acp_backend` empty (the default backend). Each probe logged its standard input and exited 2 when the input mentioned a test path. The full record is stored in `docs/threat-model.md` (Requirement 1).

1. `fs_read`: the call reaches the Crew gate with the default agent, where it is not in `allowedTools`. The hook input has `tool_name` "Read File" and the `tool_input` fields `path`, `offset` and `limit`. The `path` value is absolute and uses Windows backslashes. Exit 2 blocked the read: Crew showed a "tool call blocked" message, the agent got no content, and its one retry was blocked as well.
2. `grep`: the call reaches the gate. The hook input has `tool_name` "Grep Search" and the `tool_input` fields `query` and `explanation`. There is no `path` field. The tool searches only the Crew workspace (`%USERPROFILE%\.kiro\crew\workspace`), and the agent reported that it cannot search `D:\`. `grep` therefore reaches the key store only when the store lies inside that workspace.
3. `glob`: not observed, because the agent never chose it. Its `tool_name` and `tool_input` fields are unverified.
4. Shell: when `grep` could not reach `D:\`, the agent fell back to the shell. The Guard denied the call (Relay down, fail closed) with the "Do not retry on your own" reason, and the agent did not retry.
5. The probe hooks matched on the names `fs_read`, `grep` and `glob`, while the hook input carried the display names "Read File" and "Grep Search" in `tool_name`. The matcher name and the `tool_name` value in the input therefore differ.
6. Not tested live: a tool listed in `allowedTools` bypassing the gate, and `toolsSettings.read.deniedPaths`. Both rely on the Crew documentation and source (findings below).

#### Crew documentation findings (installed build)

The following was read on the real machine from `%LOCALAPPDATA%\Programs\KiroCrew\resources\backend-dist\kirocrew-backend\Lib\site-packages\kiro_crew\docs`. Quotes are short; content was condensed from the originals.

1. `agent-spec-fields.md`, `toolsSettings` row (line 687): on KAS, `deniedPaths` "(read/glob/grep → `fs_read`, write → `fs_write`)" is translated by Crew into `deny` rules (`kas_permissions.tools_settings_to_permissions`). The same page, line 485, says `deniedPaths` is applied "on kiro-cli and KAS only", and note 11 (lines 356-372) says it has "no field on any mirrored harness" (`claude`, `codex`, `opencode`, `goose`, `strands`), where "the field is applied nowhere". Line 687 also says "`grep`/`glob` `allowedPaths`" and "any pattern that does not translate are not carried". Not verified by the docs: whether a KAS `deny` rule overrides a tool listed in `allowedTools`, how a rule treats symlinks, junctions, 8.3 names or `\\?\` prefixes, and which backend the Owner's Crew uses (KAS is the default when `acp_backend` is absent, per line 71).
2. `steering-and-hooks.md`, lines 176-194: `PreToolUse` is the only hook event whose exit code decides anything. Exit 0 is "a delivered allow", exit 2 is "a delivered deny" (stderr goes to the model), and "anything else, including a timeout, a crash ... and a plain exit 1" resolves to deny. This holds "only on the path where the gateway is the one approving the call". Where the backend "has already approved the call", the hook is "informational there" and "no exit code stops the call". The doc advises writing a hook as "a policy that holds where it is consulted, not as a guarantee the tool can never run". This is why a pre-approved tool cannot be protected by a hook.
3. `steering-and-hooks.md`, lines 387-391: on `PreToolUse` the matcher is compared to the tool name with a fixed glob vocabulary: an exact name, `prefix*`, `*suffix`, `*contains*`, or `*`.
4. `agent-spec-fields.md`, lines 420-424: on `claude` and `codex`, spec `hooks` have "no channel" for `preToolUse`. Hooks-page hooks are a separate mechanism and are the ones `hooks/crew-hooks.json` already uses for `execute_bash`, `fs_write` and `*trick-or-trust*`.
5. `agent-spec-fields.md`, line 365: Hooks-page hooks receive the KAS tool names (`fs_read`, `grep`, `glob`), while agent-spec hooks receive kiro-cli names (`read`, `write`, `shell`). The live check (finding 5 above) shows that the hook input can carry display names instead.
6. `tool-approvals.md`, lines 53-57: `allowedTools` in `~/.kiro/agents/kirocrew.json` is rewritten by Crew on every gateway start. This concerns Crew's own agent file, not the `trick-or-trust.json` spec this repository ships.

#### Conclusions drawn

- Removing the three tools from `allowedTools` so that they reach the gateway, combined with Hooks-page `PreToolUse` hooks, is the mechanism that the live check confirmed for `fs_read` and that the docs describe as deciding. The bypass of a pre-approved tool stays untested live, so the removal from `allowedTools` is required and not optional.
- `fs_read` is decided by path. `grep` has no path field and reaches only the Crew workspace, so the risk is a store placed inside a workspace, which the Agent_CLI reports. `glob` fields are unverified, so the Guard treats every field defensively.
- The shell stays a separate path. A cheap textual check on the store path catches the obvious case; obfuscated paths still go through the normal Owner approval.
- `deniedPaths` is not confirmed live and is not relied upon.

## Glossary

- **Agent_Key_Store**: The directory `%USERPROFILE%\.trick-or-trust\agent` (or the directory in `TTT_AGENT_STORE`) holding `agent-key.json`, `binding.json`, `guard.log`, `retry-denials.json` and the temporary files of atomic writes.
- **Store_Files**: The Agent_Key_Store directory and every file inside it.
- **Agent_CLI**: The `ttt-agent` command in `packages/guard`.
- **Guard**: The hook command `ttt-guard` in `packages/guard`. It is deterministic and calls no LLM.
- **Owner**: The human who owns the agent and approves sensitive calls in the Wallet.
- **Agent_Spec**: The Crew agent file `packages/guard/agents/trick-or-trust.json`.
- **Crew_Hooks_File**: The file `packages/guard/hooks/crew-hooks.json` that lists the Hooks-page hooks.
- **Restricted_ACL**: A Windows ACL on a Store_File with inheritance removed and Full control granted only to the Current_User_SID and the SYSTEM_SID.
- **Current_User_SID**: The SID of the Windows user running the command, read from `whoami /user`.
- **SYSTEM_SID**: The well-known SID `S-1-5-18`, passed to icacls as `*S-1-5-18`.
- **Crew_Workspace**: The directory `%USERPROFILE%\.kiro\crew\workspace`, the only area that the Crew `grep` tool searches.
- **Workspace_Root**: The directory in the environment variable `TTT_WORKSPACE_ROOT`, used to resolve relative paths.
- **Store_In_Workspace**: The condition that the Agent_Key_Store lies inside the Crew_Workspace or inside the Workspace_Root, or equals one of them.
- **Protection_Level**: The value `strong` when the Restricted_ACL is verified, the key file is v2 and Store_In_Workspace is false, on Windows. The value `weak` otherwise on Windows. The value `mode-only` on non-Windows platforms.
- **Key_File_V1**: `agent-key.json` with `{"v":1,"privateJwk":{...}}`, the existing plaintext format.
- **Key_File_V2**: `agent-key.json` with `{"v":2,"protection":"dpapi","did":"<did:jwk>","publicJwk":{...},"blob":"<base64>"}`. The `blob` is the DPAPI-protected UTF-8 JSON of the private JWK. The DID and public JWK are in clear.
- **DPAPI_Runner**: The component that calls `[System.Security.Cryptography.ProtectedData]` with scope CurrentUser through `powershell.exe -NoProfile -NonInteractive`, started with `node:child_process` `execFile`. It receives its runner (the process spawner) by injection.
- **Protected_Tools**: The file tools `fs_read`, `grep` and `glob`. The Guard recognizes each of them by the matcher name and by the display name that Crew puts in `tool_name` ("Read File" for `fs_read`, "Grep Search" for `grep`; the display name of `glob` is unverified, so the Guard also recognizes the lower-case words `glob`).
- **Path_Check_Mode**: A fast mode of the Guard command that decides only whether the paths in a Protected_Tool call point inside the Agent_Key_Store. It sends no Owner notification and creates no challenge.
- **Mention_Check**: A fast step of the Guard that runs at the start of a normal run for a shell or write call and decides only whether any text in the tool input names the Agent_Key_Store path.
- **Shell_Or_Write_Tools**: The tools that the existing hooks in the Crew_Hooks_File cover with the matchers `execute_bash` and `fs_write`, and their display-name equivalents in `tool_name`.
- **Live_Verification_Record**: The section of `docs/threat-model.md` dated 2026-11-23 that records the live check of Kiro Crew 0.13.0.
- **Guard_Budget**: The 290 s total time the Guard may take for one run, defined by the `guard` spec.

## Requirements

### Requirement 1: Live verification record

**User Story:** As a developer, I want the path-blocking mechanism confirmed against a running Crew and written down, so that the Guard does not rest on a guess and later readers can check it.

#### Acceptance Criteria

1. THE Feature SHALL store the Live_Verification_Record in `docs/threat-model.md`.
2. THE Live_Verification_Record SHALL state the date 2026-11-23, the Crew version 0.13.0, the default agent `kirocrew`, the default backend (`acp_backend` empty) and the operating system Windows 11.
3. THE Live_Verification_Record SHALL state, for `fs_read`, that the call reaches the gate with the default agent, that `tool_name` is "Read File", that `tool_input` has the fields `path`, `offset` and `limit` with an absolute path using backslashes, and that exit 2 blocked the read and the retry.
4. THE Live_Verification_Record SHALL state, for `grep`, that the call reaches the gate, that `tool_name` is "Grep Search", that `tool_input` has the fields `query` and `explanation` and no path field, and that the tool searches only the Crew_Workspace.
5. THE Live_Verification_Record SHALL state that `glob` was not observed and that its fields are unverified.
6. THE Live_Verification_Record SHALL state that the shell call was denied by the Guard with the "Do not retry on your own" reason and that the agent did not retry.
7. THE Live_Verification_Record SHALL state that a tool listed in `allowedTools` bypassing the gate and `toolsSettings.read.deniedPaths` were not tested live, and that the design relies on the Crew documentation for them.
8. THE Live_Verification_Record SHALL state that the matcher names (`fs_read`, `grep`, `glob`) differ from the display names in the hook input `tool_name`.
9. WHERE a later live check confirms a result that the Live_Verification_Record lists as untested or unobserved, THE Feature SHALL append the new result to the record with its date.

### Requirement 2: Restrict the store ACL on Windows

**User Story:** As an Owner, I want the key store limited to my user and SYSTEM, so that no other account or inherited group can read it.

#### Acceptance Criteria

1. WHEN `ttt-agent init` finishes writing the Store_Files on Windows, THE Agent_CLI SHALL set the Restricted_ACL on the Agent_Key_Store directory and on every file inside it.
2. WHEN `ttt-agent protect` runs on Windows, THE Agent_CLI SHALL set the Restricted_ACL on the Agent_Key_Store directory and on every file inside it.
3. THE Agent_CLI SHALL identify the two permitted principals only by SID, using the Current_User_SID and `*S-1-5-18`, and SHALL NOT use a localized account or group name.
4. THE Agent_CLI SHALL start icacls with `execFile` and an argument array, and SHALL NOT start a shell.
5. THE Agent_CLI SHALL pass icacls an inheritance-removal option (`/inheritance:r`) and grant Full control to the Current_User_SID and the SYSTEM_SID, with object-inherit and container-inherit flags on the directory so that files created later inherit the Restricted_ACL.
6. IF reading the Current_User_SID from `whoami /user` fails or returns text that is not a valid SID, THEN THE Agent_CLI SHALL NOT call icacls and SHALL apply Requirement 3 criterion 2.
7. THE Agent_CLI SHALL give icacls a timeout of 15 s and SHALL treat a timeout as a failure to apply the ACL.

### Requirement 3: Verify the ACL and report the protection level

**User Story:** As an Owner, I want to see whether the key store is really protected, so that a silent failure does not leave me exposed.

#### Acceptance Criteria

1. WHEN the Agent_CLI has applied the Restricted_ACL, THE Agent_CLI SHALL read the ACL of every Store_File back with icacls and SHALL accept it only when exactly the Current_User_SID and the SYSTEM_SID hold access, both with Full control, and no inherited entry remains.
2. IF the ACL cannot be applied or cannot be verified, THEN THE Agent_CLI SHALL print one warning that names the failed step and the remedy, and SHALL continue without failing `init`.
3. WHEN the ACL is applied and verified, THE Agent_CLI SHALL NOT print the old Windows warning "Windows cannot limit these files to your user here".
4. WHEN `ttt-agent status` runs on Windows, THE Agent_CLI SHALL re-read the ACL, the key file version and the Store_In_Workspace condition, and SHALL print `protection: strong` when the Restricted_ACL is verified, the key file is Key_File_V2 and Store_In_Workspace is false.
5. WHEN `ttt-agent status` runs on Windows and the Restricted_ACL is not verified, the key file is Key_File_V1 or Store_In_Workspace is true, THE Agent_CLI SHALL print `protection: weak` and a one-line remedy for each failed condition (`run ttt-agent protect` for the ACL and the key file, and the move instruction of Requirement 19 for Store_In_Workspace).
6. THE Agent_CLI SHALL NOT print the private key, the DPAPI blob, the full icacls output or the SID in any message, and SHALL print only fixed text and error codes.

### Requirement 4: Files written later keep the restricted ACL

**User Story:** As an Owner, I want every file the Guard creates later to be as protected as the key, so that the hardened folder does not leak through new files.

#### Acceptance Criteria

1. WHEN the Guard or the Agent_CLI creates `binding.json`, `guard.log`, `retry-denials.json` or the temporary file of an atomic write inside a hardened Agent_Key_Store on Windows, THE created file SHALL carry only the Current_User_SID and the SYSTEM_SID with Full control.
2. WHEN an atomic write replaces a Store_File by renaming a temporary file, THE resulting file SHALL carry the Restricted_ACL.
3. THE Feature SHALL include an opt-in Windows test (Requirement 17 criterion 7) that creates each file kind in a hardened folder and checks the ACL.

### Requirement 5: DPAPI wrapper without new dependencies

**User Story:** As a developer, I want a small DPAPI wrapper with no new npm package, so that the key is encrypted by the operating system.

#### Acceptance Criteria

1. THE DPAPI_Runner SHALL protect and unprotect data with `[System.Security.Cryptography.ProtectedData]` and scope CurrentUser.
2. THE DPAPI_Runner SHALL start `powershell.exe` with `-NoProfile` and `-NonInteractive` through `execFile` and an argument array.
3. THE DPAPI_Runner SHALL send the data to protect or unprotect only through the child process standard input and SHALL read the result only from standard output.
4. THE DPAPI_Runner SHALL NOT place the data, the key or the blob in a command-line argument, an environment variable or a file.
5. THE DPAPI_Runner SHALL accept the process spawner as an injected parameter, so that tests run without Windows.
6. THE DPAPI_Runner SHALL give the child process a timeout of 20 s.
7. IF the child process exits with a non-zero code, times out or returns output that is not valid base64, THEN THE DPAPI_Runner SHALL return a failure value that carries a fixed error code and no child output.
8. THE Feature SHALL add no entry to any `package.json` dependency list.

### Requirement 6: Versioned key file format (parser and printer)

**User Story:** As a developer, I want a versioned key file that both formats can read, so that old stores keep working and new ones are encrypted.

#### Acceptance Criteria

1. THE key file parser SHALL parse Key_File_V1 and Key_File_V2 into a typed key file value.
2. THE key file printer SHALL format a Key_File_V2 value into JSON text with the fields `v`, `protection`, `did`, `publicJwk` and `blob`.
3. THE Agent_CLI and the Guard SHALL read both Key_File_V1 and Key_File_V2.
4. WHEN a Key_File_V2 is parsed, THE key file parser SHALL check that `did` equals the DID derived from `publicJwk`, and SHALL reject the file when they differ.
5. IF a key file has a `v` other than 1 or 2, a `protection` other than `dpapi` in a V2 file, a missing field, or a `publicJwk` that is not a P-256 public key, THEN THE key file parser SHALL return a `malformed` result.
6. FOR ALL valid Key_File_V1 and Key_File_V2 values, parsing the printed text SHALL produce a value equal to the original (round-trip property).
7. THE key file parser SHALL read at most the existing `MAX_STORE_FILE_BYTES` (64 KiB) from the file.

### Requirement 7: `init` creates a protected key on Windows

**User Story:** As an Owner, I want a new agent key to be encrypted from the start, so that no plaintext key ever touches the disk.

#### Acceptance Criteria

1. WHEN `ttt-agent init` creates a new key on Windows, THE Agent_CLI SHALL create the store directory, apply the Restricted_ACL to the directory, and only then write Key_File_V2.
2. WHEN `ttt-agent init` creates a new key on Windows, THE Agent_CLI SHALL NOT write the private key in clear to any file.
3. IF the DPAPI_Runner fails during `init` on Windows, THEN THE Agent_CLI SHALL write no key file, print a fixed error message with the error code, and exit with code 1.
4. WHEN `ttt-agent init` finds an existing Key_File_V1 on Windows, THE Agent_CLI SHALL leave the file unchanged and print a one-line hint to run `ttt-agent protect`.

### Requirement 8: `protect` migrates an existing store

**User Story:** As an Owner with an existing store, I want one command that hardens it without breaking my binding, so that I do not have to re-bind the agent.

#### Acceptance Criteria

1. WHEN `ttt-agent protect` runs on Windows with a Key_File_V1, THE Agent_CLI SHALL apply the Restricted_ACL first, then protect the private key with the DPAPI_Runner, and then replace `agent-key.json` with a Key_File_V2 by an atomic write.
2. WHEN `ttt-agent protect` migrates a key, THE Agent_CLI SHALL keep the same DID, so that `binding.json` stays valid without change.
3. WHEN `ttt-agent protect` has written the Key_File_V2, THE Agent_CLI SHALL unprotect the blob and check that the recovered key derives the same DID before it reports success.
4. IF the check in criterion 3 fails, THEN THE Agent_CLI SHALL keep or restore the Key_File_V1 content, report the failure with a fixed message and exit with code 1.
5. WHEN `ttt-agent protect` runs on a store that already holds a Key_File_V2, THE Agent_CLI SHALL change no key content, re-apply and verify the ACL, and exit with code 0 (idempotent).
6. IF `agent-key.json` is missing or malformed, THEN THE Agent_CLI SHALL exit with code 1 and print the existing invalid-key message.
7. WHEN `ttt-agent protect` runs on a platform other than Windows, THE Agent_CLI SHALL change nothing and print that DPAPI does not apply there and that mode 0600/0700 stays in use.
8. THE Agent_CLI SHALL leave no plaintext copy of the private key, no backup file and no temporary file with plaintext after `protect` ends, whether it succeeds or fails.

### Requirement 9: Fail closed on decryption failure

**User Story:** As an Owner, I want the Guard to deny everything when the key cannot be opened, so that a broken store never weakens a decision.

#### Acceptance Criteria

1. WHEN the Guard reads a Key_File_V2 on Windows, THE Guard SHALL unprotect the blob with the DPAPI_Runner and SHALL check that the recovered key derives the DID stored in the file.
2. IF the unprotect step fails, times out or yields a key that does not match the stored DID, THEN THE Guard SHALL deny the call with exit code 2 and a fixed reason that names the failure class `key_store_unreadable`.
3. IF the unprotect step fails, THEN THE Guard SHALL NOT fall back to any weaker source, any other key file or any cached value.
4. IF a Key_File_V2 is read on a platform other than Windows, THEN THE Guard SHALL deny the call with exit code 2 and the failure class `key_store_unreadable`.
5. THE Guard SHALL NOT keep the recovered private key after the check and SHALL NOT include it, the blob or the child output in any log line, deny reason or error message.
6. THE Guard SHALL measure the elapsed time of the DPAPI step in a test and the Feature SHALL record the measured extra time per Guard run in `packages/guard/README.md`.
7. THE total time of one Guard run, including the DPAPI step, SHALL stay within the Guard_Budget of 290 s, and the DPAPI step SHALL be limited by the timeout in Requirement 5 criterion 6.

### Requirement 10: Other platforms keep today's behavior

**User Story:** As a developer on macOS or Linux, I want nothing to change for me, so that Windows hardening does not break my setup.

#### Acceptance Criteria

1. WHILE the platform is not Windows, THE Agent_CLI SHALL create the directory with mode 0700 and the files with mode 0600 and SHALL write Key_File_V1.
2. WHILE the platform is not Windows, THE Agent_CLI SHALL NOT call icacls, `whoami` or `powershell.exe`.
3. THE Guard README and `docs/threat-model.md` SHALL state that DPAPI and the ACL step apply only to Windows.

### Requirement 11: Protected tools reach the Guard

**User Story:** As an Owner, I want file reads to pass the Guard, so that a prompt-injected agent cannot reach the key through a pre-approved tool.

#### Acceptance Criteria

1. THE Agent_Spec SHALL list none of `fs_read`, `grep` and `glob` in `allowedTools`, so that each call reaches the Crew gate and the Guard.
2. THE Crew_Hooks_File SHALL contain one `PreToolUse` hook for each Protected_Tool, with the matcher `fs_read`, `grep` and `glob`, each running the Guard in Path_Check_Mode.
3. THE Crew_Hooks_File SHALL keep its three existing hooks unchanged.
4. THE existing hook-check tooling in `packages/guard/src/hooks-check` SHALL fail when an Agent_Spec lists a Protected_Tool in `allowedTools`.
5. THE existing hook-check tooling in `packages/guard/src/hooks-check` SHALL fail when the Crew_Hooks_File has no Path_Check_Mode hook for a Protected_Tool.
6. THE Agent_Spec and the Crew_Hooks_File SHALL keep the existing placeholders `{{TTT_MCP_SERVER_PATH}}` and `{{GUARD_ROOT}}`.
7. THE Agent_Spec SHALL add no `toolsSettings` `deniedPaths` entry for the Agent_Key_Store until a live check confirms that such an entry blocks reads on the Owner's backend (Requirement 1 criterion 9).
8. THE Guard README SHALL state that the hooks of this requirement protect the agent only on the path where the Crew gateway approves the call, and that a tool listed in `allowedTools` of another agent file is outside this protection.

### Requirement 12: Path check mode

**User Story:** As an Owner, I want a fast path check for file reads, so that harmless reads stay instant and key reads are refused without bothering me.

#### Acceptance Criteria

1. WHEN the Guard runs in Path_Check_Mode for `fs_read` and the `path` field of `tool_input` resolves inside the Agent_Key_Store, THE Guard SHALL exit with code 2 and a fixed reason that tells the agent the key store is off limits.
2. WHEN the Guard runs in Path_Check_Mode for `fs_read` and no path in the tool input resolves inside the Agent_Key_Store, THE Guard SHALL exit with code 0.
3. WHEN the Guard runs in Path_Check_Mode for `grep` and `tool_input` has no field other than `query` and `explanation` that names a path, THE Guard SHALL exit with code 0 at once without path resolution.
4. WHEN the Guard runs in Path_Check_Mode for `grep` and `tool_input` has another string field that resolves inside the Agent_Key_Store, THE Guard SHALL exit with code 2.
5. WHEN the Guard runs in Path_Check_Mode for `glob`, THE Guard SHALL examine every string value of `tool_input` except `explanation` as a path or pattern candidate and SHALL apply Requirement 14.
6. WHILE in Path_Check_Mode, THE Guard SHALL send no Owner notification, create no challenge, call no Relay and write no retry-denial record.
7. WHEN the Guard examines the `tool_input` of `fs_read` or `glob`, THE Guard SHALL examine every string value at any depth except `explanation` as a path candidate, and SHALL examine the session working directory as the base for relative paths.
8. THE Guard SHALL identify the Protected_Tool from the matcher name and from the display name in `tool_name`, and SHALL treat an unknown display name as not a Protected_Tool.
9. IF the hook input is empty, is not valid JSON, has no `tool_input` object, or names a tool other than a Protected_Tool, THEN THE Guard SHALL exit with code 2 in Path_Check_Mode.
10. IF the Agent_Key_Store directory cannot be determined or resolved, THEN THE Guard SHALL exit with code 2 in Path_Check_Mode, except for the `grep` case of criterion 3.
11. THE Path_Check_Mode decision SHALL be deterministic, SHALL use no network and no LLM, and SHALL complete in 500 ms or less on a store of any size.
12. WHEN Path_Check_Mode denies a call, THE Guard SHALL record one `guard.log` line with the tool name and the decision, and SHALL NOT record the path text or file content.

### Requirement 13: Robust path resolution

**User Story:** As a security reviewer, I want tricky spellings of the store path to be caught, so that the agent cannot dodge the check.

#### Acceptance Criteria

1. THE path resolver SHALL resolve absolute paths and SHALL resolve relative paths against the Workspace_Root, and against the session working directory when `TTT_WORKSPACE_ROOT` is not set.
2. WHILE the platform is Windows, THE path resolver SHALL compare paths case-insensitively.
3. THE path resolver SHALL normalize `.` and `..` segments, repeated separators and both `/` and `\` separators before comparing.
4. THE path resolver SHALL expand Windows 8.3 short names (for example `PROGRA~1`) through the operating system, and SHALL strip the `\\?\` and `\\?\UNC\` prefixes before comparing.
5. THE path resolver SHALL resolve symbolic links and junctions with `realpath` on the longest existing prefix of the path, and SHALL treat a path as inside the Agent_Key_Store when either its textual form or its real path lies inside the store real path.
6. THE path resolver SHALL expand a leading `~` and the environment forms `%USERPROFILE%` and `$HOME`.
7. IF the real path of a candidate cannot be resolved because of an error other than "does not exist", THEN THE path resolver SHALL report the candidate as inside the Agent_Key_Store (fail closed).
8. THE path resolver SHALL treat the Agent_Key_Store directory itself, and any file or subdirectory under it, as inside.
9. FOR ALL path spellings generated from a known store file by case changes, added `.` or `..` segments, doubled separators, `\\?\` prefixes and mixed separators, THE path resolver SHALL report the path as inside the Agent_Key_Store (property).
10. FOR ALL paths that resolve outside the Agent_Key_Store and do not contain a glob character, THE path resolver SHALL report the path as outside (property).

### Requirement 14: Glob patterns that could reach the store

**User Story:** As a security reviewer, I want patterns like `**/agent-key*` refused, so that a glob cannot find the key.

#### Acceptance Criteria

1. IF a candidate contains a glob character (`*`, `?`, `[`, `]`, `{`, `}`), THEN THE path resolver SHALL decide on the literal prefix before the first glob character, resolved by Requirement 13.
2. IF the resolved literal prefix of a glob is the Agent_Key_Store, lies inside it, or is an ancestor of it, THEN THE path resolver SHALL report the candidate as inside, unless the glob has a literal segment that cannot match any name on the path from that ancestor to the store.
3. IF a glob has no literal prefix (it starts with a glob character), THEN THE path resolver SHALL resolve it against the Workspace_Root and apply criterion 2 to the Workspace_Root.
4. IF a `glob` call has no path field and the Agent_Key_Store lies under the session working directory, THEN THE Guard SHALL use the session working directory as the base directory and apply criterion 2.
5. IF the fields of a `glob` call differ from the fields the Guard expects, THEN THE Guard SHALL still examine every string value (Requirement 12 criterion 5) and SHALL NOT allow the call because a field name is unknown.
6. FOR ALL glob patterns generated to match at least one Store_File name from a base directory that is an ancestor of the store, THE Guard SHALL deny the call in Path_Check_Mode (property).

### Requirement 15: Immediate deny for shell and write calls that name the store

**User Story:** As an Owner, I want shell and write calls that name the key store refused at once, so that the obvious way around the file-tool check is closed without a notification on my phone.

#### Acceptance Criteria

1. WHEN the Guard handles a Shell_Or_Write_Tools call and any string value of `tool_input`, at any depth, names the Agent_Key_Store path, THE Guard SHALL exit with code 2 before any Owner notification, challenge or Relay call, with a fixed reason that says the call names the agent key store and is refused.
2. THE Mention_Check SHALL treat a string as naming the store when its normalized text contains the normalized store path, where normalization applies the rules of Requirement 13 criteria 2, 3, 4 and 6 (case, separators, `.` and `..` segments, 8.3 names, `\\?\` prefixes, `~` and environment forms) to both the store path and the candidate text.
3. THE Mention_Check SHALL treat a string as naming the store when it contains the store directory's real path after symbolic links and junctions are resolved.
4. WHEN the Mention_Check denies a call, THE Guard SHALL create no challenge, send no Owner notification, call no Relay and write no retry-denial record.
5. WHEN the Mention_Check denies a call, THE Guard SHALL record one `guard.log` line with the tool name and the decision, and SHALL NOT record the command text or the path text.
6. WHEN a Shell_Or_Write_Tools call does not name the store path under criteria 2 and 3, THE Guard SHALL continue with the existing approval flow unchanged, so that obfuscated or computed paths and every other shell read remain covered by the normal Owner approval.
7. IF the Agent_Key_Store directory cannot be determined or resolved, THEN THE Guard SHALL continue with the existing approval flow, which already fails closed.
8. THE Mention_Check decision SHALL be deterministic, SHALL use no network and no LLM, and SHALL complete in 500 ms or less for a tool input of at most 64 KiB.
9. FOR ALL generated commands that embed a known store file path in any spelling covered by criterion 2, THE Guard SHALL deny the call at once (property).

### Requirement 16: Unchanged behavior and secret handling

**User Story:** As an Owner, I want everything else to keep working as before, so that this hardening adds no regressions.

#### Acceptance Criteria

1. THE Guard SHALL keep every existing decision, exit code, deny code and deny reason for sensitive calls outside Path_Check_Mode, except for the immediate deny of Requirement 15.
2. THE Feature SHALL change no file under `apps/relay` and `apps/wallet`, and SHALL change no function in `packages/seal`.
3. THE Guard SHALL call no LLM in any mode.
4. THE Agent_CLI and the Guard SHALL write no private key, DPAPI blob, token or SID to standard output, standard error, `guard.log` or any error message.
5. WHEN a Key_File_V1 is the only key file present, THE Guard SHALL accept it and SHALL make the same decisions as before this feature.
6. WHEN the binding in `binding.json` was issued for the DID of a migrated key, THE Guard SHALL verify it without a change.
7. THE Guard SHALL keep the `packages/guard/src` architecture rules: pure functions in the core, side effects in adapters injected through `deps.ts`.
8. IF the Guard cannot complete a check of this feature, THEN THE Guard SHALL deny the call (fail closed), except where Requirement 12 criterion 3 and Requirement 15 criterion 7 state otherwise.

### Requirement 17: Tests

**User Story:** As a developer, I want each layer covered by unit and property tests, so that regressions in these guarantees fail the build.

#### Acceptance Criteria

1. THE test suite SHALL check that every icacls call uses `execFile` with an argument array, contains the Current_User_SID and `*S-1-5-18`, contains `/inheritance:r`, and contains no localized account name and no shell option (unit and property tests with an injected runner).
2. THE test suite SHALL check the ACL verifier against sample icacls outputs that include a localized `BUILTIN\Administradores` entry, an inherited entry, an extra user and a missing SYSTEM entry.
3. THE test suite SHALL test the DPAPI_Runner with an injected spawner and check that data goes only to standard input, that arguments hold no data, and that failures return the fixed error code (runs on any platform).
4. THE test suite SHALL include the round-trip property of Requirement 6 criterion 6, a property that `protect` keeps the DID for any generated P-256 key, and a unit test that `protect` twice changes nothing.
5. THE test suite SHALL test that a decryption failure, a DID mismatch and a V2 file on a non-Windows platform each produce Guard exit code 2 with `key_store_unreadable` and that no secret appears in any output.
6. THE test suite SHALL include unit and property tests for the path resolver covering case, `..`, doubled and mixed separators, 8.3 names, `\\?\` prefixes, symlinks, junctions, `~` and environment forms, and glob patterns, with an injected file system so that they run on any platform.
7. THE test suite SHALL include an opt-in smoke test that runs only on Windows and only when `TTT_WINDOWS_SMOKE=1` is set. The test SHALL apply the ACL to a temporary folder, read it back, create each store file kind inside it, protect and unprotect a test key through the real DPAPI_Runner, and measure the time of one protect and one unprotect call.
8. WHEN the platform is not Windows or `TTT_WINDOWS_SMOKE` is not set, THE smoke test SHALL be skipped and SHALL NOT fail the suite.
9. THE test suite SHALL include a check that `hooks-check` fails for an Agent_Spec that keeps a Protected_Tool in `allowedTools`, and a check that it fails for a Crew_Hooks_File that lacks a Path_Check_Mode hook for a Protected_Tool.
10. THE test suite SHALL test that an `fs_read` call with an absolute Windows path inside the Agent_Key_Store (the live-observed input shape `path`, `offset`, `limit`) exits with code 2, and that an `fs_read` call outside the store exits with code 0, for the matcher name and for the display name "Read File".
11. THE test suite SHALL test that a `grep` call with the live-observed input shape (`query`, `explanation`) exits with code 0 at once under the display name "Grep Search".
12. THE test suite SHALL test that a shell call and a write call whose input names the store path in each spelling of Requirement 15 criterion 2 exit with code 2 with no notification, no challenge and no retry-denial record, and that a shell call that does not name the store reaches the existing approval flow.
13. THE test suite SHALL test the Store_In_Workspace condition (Requirement 19) for a store inside the Crew_Workspace, a store inside the Workspace_Root, a store equal to each of them, and a store outside both, for `protect` and for `status`.
14. THE Feature SHALL be tested with `pnpm --filter @trick-or-trust/guard test --run` and `pnpm --filter @trick-or-trust/guard typecheck`, and SHALL use no `npx`.

### Requirement 18: Documentation

**User Story:** As a user, I want clear steps and an honest threat description, so that I can run the hardening and know what it covers.

#### Acceptance Criteria

1. THE Guard README (`packages/guard/README.md`) SHALL describe `ttt-agent protect`, the `protection: strong|weak|mode-only` line of `ttt-agent status`, the v1 and v2 key file formats, Path_Check_Mode, the Mention_Check, the Store_In_Workspace warning, and the measured DPAPI time per Guard run.
2. THE file `docs/local-e2e.md` SHALL instruct the reader to run `ttt-agent protect` after `ttt-agent init` and before the first Guard run on Windows.
3. THE file `docs/threat-model.md` SHALL state what each layer protects (ACL: other accounts and inherited groups; DPAPI: copies of the file on another user or machine; path check: the agent's own file tools; Mention_Check: shell and write calls that name the store path).
4. THE file `docs/threat-model.md` SHALL state the residual risk that DPAPI and the ACL do not stop malware that runs as the same Windows user.
5. THE file `docs/threat-model.md` SHALL list the shell tool as a separate path: obfuscated or computed paths in `execute_bash` stay covered only by the existing Guard approval flow and not by Path_Check_Mode or the Mention_Check.
6. THE file `docs/threat-model.md` SHALL state that `grep` reaches only the Crew_Workspace, that the Guard allows it because it has no path field, and that a store inside the Crew_Workspace or the Workspace_Root leaves the key reachable by `grep`.
7. THE file `docs/threat-model.md` SHALL state that the bypass of a tool listed in `allowedTools` was not tested live and that the Agent_Spec therefore lists none of the Protected_Tools.
8. THE file `docs/kiro-usage.md` SHALL document the Kiro and Crew features used in this feature (spec, hooks, PBT, the verification of the Crew docs and the live check).
9. THE documentation SHALL state that on non-Windows platforms the 0600/0700 modes stay in use and DPAPI does not apply.
10. THE documentation SHALL be written in English.

### Requirement 19: Warn when the store lies inside a workspace

**User Story:** As an Owner, I want a warning when my key store sits in a folder that the agent's `grep` can search, so that I move it before the agent can leak the key.

#### Acceptance Criteria

1. WHEN `ttt-agent protect` runs on Windows, THE Agent_CLI SHALL evaluate Store_In_Workspace, using the path resolution of Requirement 13 for the Agent_Key_Store, the Crew_Workspace and the Workspace_Root.
2. IF Store_In_Workspace is true, THEN THE Agent_CLI SHALL print one warning that the agent's `grep` can reach the key store, SHALL print the remedy (set `TTT_AGENT_STORE` to a directory outside the Crew_Workspace and outside the Workspace_Root and run `ttt-agent protect` again), and SHALL still complete the other steps of `protect`.
3. WHEN `ttt-agent status` runs on Windows and Store_In_Workspace is true, THE Agent_CLI SHALL print `protection: weak` and the remedy of criterion 2.
4. IF the Crew_Workspace path cannot be resolved because `%USERPROFILE%` is not set, THEN THE Agent_CLI SHALL evaluate Store_In_Workspace with the Workspace_Root only and SHALL print one note that the Crew_Workspace check was skipped.
5. WHILE `TTT_WORKSPACE_ROOT` is not set, THE Agent_CLI SHALL evaluate Store_In_Workspace with the Crew_Workspace only.
6. THE Agent_CLI SHALL NOT print the store path or the workspace path in the warning, and SHALL print only fixed text.
7. THE Store_In_Workspace evaluation SHALL be a pure function of the three resolved paths, with the file system injected, so that it runs on any platform.
