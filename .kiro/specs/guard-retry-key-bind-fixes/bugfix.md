# Bugfix Requirements Document

## Introduction

A real end-to-end run (Kiro Crew over Telegram, Wallet on Edge, protected agent store) exposed three defects in `packages/guard`, plus one missing date-safety warning in `pnpm ttt-doctor`.

- **H31 (security): the retry cooldown does not recognize a repeated action.** `actionHash` in `packages/guard/src/cooldown.ts` hashes `[toolName, canonicalJson(toolInput)]`, and `packages/guard/src/guard.ts` calls it with the whole `tool_input`. Any field the model writes in free text and changes between attempts (for example `explanation`) changes the hash. The Owner asked twice for `echo prueba negada` and declined twice. `guard.log` shows the same tool both times, yet `retry-denials.json` holds two different hashes (`bd2a43f6…` at 8:29:59 and `2b7a27eb…` at 8:33:17), and the second request notified the Owner again. This defeats the approval-fatigue control. The decision log does not store `tool_input` field names, so the extra field in the shell tool's input is not directly observable today; the code path above is the confirmed mechanism.
- **H33 (functional): `ttt-agent bind` cannot read a protected key.** `packages/guard/src/agent-cli/bind.ts` calls `readAgentIdentity(deps.fs, options.storeDir)` without a `Dpapi`. For a v2 key file (after `ttt-agent protect`) the read returns `unreadable`, and `bind` maps that to "no agent key found. Run "ttt-agent init" first." while `ttt-agent status` and the Guard read the same key. `keystore.ts` also reports a v2 key that cannot be decrypted with the same `unreadable` reason as a missing file, so no command can tell the two apart.
- **H32 (UX): `--owner` with a fingerprint gives a misleading error.** `--owner C616-3C8C-EBF1-E354` prints "the --owner value is not a valid did:jwk identifier." The Owner pasted the short fingerprint shown in the Wallet and gets no hint about what to paste instead.
- **Date safety:** an agent binding expires after 30 days, and nothing warns the Owner before it does. `pnpm ttt-doctor` should warn in advance.

Bug conditions, used by the clauses below:

- C31(X): X is a Guard `PreToolUse` call whose executed content (command and working directory for shell tools; path and content or operation for `fs_write`; every non-descriptive field for other tools) equals that of an earlier denied call, but whose `tool_input` differs in a descriptive free-text field (`explanation`, `summary`, `description`, `reason`, `title`, `comment`, `note`, `purpose`, case-insensitive) or in whitespace around or inside a shell command.
- C33(X): X is a run of any `ttt-agent` command, or any other caller of `readAgentIdentity`, `readKeyFile` or the key store, against a v2 (DPAPI-protected) key file without a `Dpapi` wired in.
- C32(X): X is a `--owner` value that matches `XXXX-XXXX-XXXX-XXXX` (four groups of four hexadecimal characters).
- CD(X): X is a `pnpm ttt-doctor` run where the agent binding expires within 7 days.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN the same shell command (or the same executed content of any tool) is requested again after an Owner denial and the model changed a descriptive free-text field of `tool_input` THEN the system computes a different action hash, does not apply the retry cooldown, and sends a new approval request to the Owner.

1.2 WHEN the same shell command differs between attempts only in leading, trailing or repeated whitespace THEN the system computes a different action hash for it.

1.3 WHEN the Guard writes a decision-log line THEN the system records only the five named fields and gives no way to see which `tool_input` field names the tool sent, so an unstable hash cannot be diagnosed in a real run.

1.4 WHEN `ttt-agent bind` runs against a v2 (protected) key file THEN the system prints "Error: no agent key found. Run "ttt-agent init" first." and exits with code 1, although the key exists and `ttt-agent status` and the Guard read it.

1.5 WHEN any caller of `readAgentIdentity`, `readKeyFile` or the key store runs without the `Dpapi` against a v2 key file (audit: `agent-cli/bind.ts` confirmed; `agent-cli/init.ts` handles v2 through `readKeyFile` and v1 through `readAgentIdentity`; `agent-cli/status.ts`, `binding.ts` and the Guard pass a `Dpapi`) THEN the system treats the key as unreadable.

1.6 WHEN a key file exists but cannot be decrypted (protected for another Windows user, or damaged) THEN the system reports the same "no agent key found" outcome as for a missing key file, so the Owner is sent to `ttt-agent init`, which would overwrite or conflict with the existing key.

1.7 WHEN `--owner` is a fingerprint such as `C616-3C8C-EBF1-E354` THEN the system prints "Error: the --owner value is not a valid did:jwk identifier." and does not say that a fingerprint was given or where to find the full DID.

1.8 WHEN the agent binding expires within 7 days THEN `pnpm ttt-doctor` reports no warning about it.

### Expected Behavior (Correct)

2.1 WHEN an action has the same executed content as an earlier denied action, whatever the descriptive free-text fields of `tool_input` contain THEN the system SHALL compute the same action hash, deny the call with `retry_cooldown` while the cooldown lasts, and create no challenge and no Owner message. The action key SHALL cover only what is executed:
- shell tools: the command, trimmed and with whitespace collapsed, plus the working directory if the input has one;
- `fs_write`: the path and the content or operation;
- other tools: every field except descriptive free text (`explanation`, `summary`, `description`, `reason`, `title`, `comment`, `note`, `purpose`, matched case-insensitively).

2.2 WHEN two shell commands differ after trimming and whitespace collapsing, or differ in working directory, or two `fs_write` calls differ in path, content or operation, or two other tools differ in any non-descriptive field (for example `fs_read` `path`, `offset` or `limit`; `grep` `query`), THEN the system SHALL compute different action hashes.

2.3 WHEN the Guard writes a decision-log line for a sensitive decision THEN the system SHALL also record the sorted list of `tool_input` field names (names only, never values), so the stability of the action key can be checked in real runs. The log SHALL still contain no `tool_input` values and no secrets, and `retry-denials.json` SHALL still contain only hashes and times.

2.4 WHEN `ttt-agent bind` runs against a v2 key file THEN the system SHALL read the key with the same `Dpapi` wiring as `ttt-agent status` (a real `Dpapi` on Windows when a process runner is available, an injected `Dpapi` otherwise) and SHALL continue with the binding offer.

2.5 WHEN any other caller of `readAgentIdentity`, `readKeyFile` or the key store reads a key file THEN the system SHALL pass the `Dpapi` wherever a v2 file can occur. The implementation SHALL audit every such caller in `packages/guard` and in `tools/doctor` and fix each one that omits it.

2.6 WHEN a key file is absent THEN the system SHALL say that no key file exists and point to `ttt-agent init`. WHEN a key file exists but cannot be decrypted THEN the system SHALL say that the key file exists but cannot be decrypted (protected for another Windows user or damaged) and SHALL NOT suggest `ttt-agent init` as the fix. The keystore result SHALL carry enough information for every command to tell the two cases apart.

2.7 WHEN `--owner` matches `XXXX-XXXX-XXXX-XXXX` (hexadecimal groups) THEN the system SHALL print: "This looks like a fingerprint. --owner needs your full DID: in the Wallet open Identity and press Copy next to "Your DID (owner)"." and SHALL exit with code 1 before any network call. WHEN `--owner` is any other invalid value THEN the system SHALL print the existing invalid-DID message.

2.8 WHEN the agent binding expires within 7 days THEN `pnpm ttt-doctor` SHALL report a WARN for the binding with the fix "run ttt-agent bind again".

2.9 The fix SHALL ship with these tests (Vitest, with fast-check for properties, run through `pnpm --filter @trick-or-trust/guard test` style package scripts, never `npx`):
- a property test (`*.property.test.ts`) that the same executed content gives the same hash for any variation of the descriptive free-text fields and, for shell commands, of surrounding and repeated whitespace;
- a property test that a different executed command (or path, content, working directory, or non-descriptive field) gives a different hash;
- a property test that every command that reads the key (`bind`, `status`, `init`, `protect`, the Guard binding check, and the doctor check) reads a v2 key correctly with a valid `Dpapi`, and distinguishes "no key file" from "cannot be decrypted";
- unit tests with a v2 key for `bind` and for every other command that reads the key;
- unit tests for the fingerprint message of `--owner` and for the doctor binding-expiry warning at the 7-day boundary (exactly 7 days warns, more than 7 days does not, already expired is not hidden);
- a unit test that the decision log records sorted `tool_input` field names and no values.

2.10 The following documents SHALL be updated to match the new behavior: `docs/local-e2e.md` (the `bind` step with a protected key, `--owner` needs the full DID, the doctor binding-expiry warning), the Guard README (`packages/guard/README.md`: what the action key covers, the new decision-log field, `bind` with protected keys, the error messages), and `docs/threat-model.md` (the "Retry cooldown per action" mitigation under "Approval fatigue" now hashes only executed content, plus the residual risk that the model can still evade the cooldown by changing the executed content itself).

### Unchanged Behavior (Regression Prevention)

3.1 WHEN a call is made to a different tool or with a different executed content than any recent denial THEN the system SHALL CONTINUE TO treat it as a new action and request Owner approval as before.

3.2 WHEN the number of recent denials reaches the burst limit THEN the system SHALL CONTINUE TO pause with `owner_paused`, and WHEN the Owner declines a request THEN the system SHALL CONTINUE TO record the denial under the same cooldown rules, codes and durations (`TTT_GUARD_RETRY_COOLDOWN`, denial burst).

3.3 WHEN verification cannot complete for any reason (Relay down, timeout, bad signature, missing configuration, unreadable key or binding) THEN the system SHALL CONTINUE TO deny the call (fail closed), and every other Guard decision and exit code SHALL stay as it is.

3.4 WHEN the decision log is written THEN the system SHALL CONTINUE TO write one JSON line per sensitive decision with the existing fields, with the tool name redacted and cut to 256 characters, and SHALL CONTINUE TO write no `tool_input` values and no secrets. The existing `retry-denials.json` format (`{"version":1,"entries":[{h,at}]}`) SHALL CONTINUE TO be readable; old entries simply stop matching new hashes and expire.

3.5 WHEN `ttt-agent bind` runs against a v1 (unprotected) key file THEN the system SHALL CONTINUE TO read it and bind as before, including the Owner fingerprint check, the QR code, the pairing code and the confirmation prompt.

3.6 WHEN `ttt-agent status`, `init`, `protect`, or the Guard binding check read a key THEN the system SHALL CONTINUE TO behave as they do now, apart from the clearer "missing" versus "cannot be decrypted" wording.

3.7 WHEN `--owner` is a valid `did:jwk` identifier, or is omitted THEN the system SHALL CONTINUE TO accept it and pin the Owner as before. WHEN `--owner` is invalid and not a fingerprint THEN the system SHALL CONTINUE TO print the existing invalid-DID message.

3.8 WHEN the agent binding is valid for more than 7 days, or is missing, or the agent store is absent THEN `pnpm ttt-doctor` SHALL CONTINUE TO report the same results, exit codes and fix lines as today for every other check.

3.9 The Relay protocol, the Wallet, the Seal, the Registry and the Gatekeeper SHALL CONTINUE TO work unchanged, and no custom cryptography SHALL be added.
