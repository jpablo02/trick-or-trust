# Guard

The Guard is a hook command that stops an AI agent from running a sensitive tool call until the Owner signs it on their phone. It is a plain program. It never calls an LLM, and it fails closed: if anything goes wrong, the call is denied.

The package ships two commands:

- `ttt-guard` runs on every `PreToolUse` event. It reads the call from stdin, decides whether the call is sensitive, and for a sensitive call sends the Owner an approval link on Telegram. It allows the call (exit 0) only after the Wallet returns a valid signed response through the Relay.
- `ttt-agent` gives the agent its own key and binds it to its Owner (`init`, `protect`, `bind`, `status`).

Related docs: [threat model](../../docs/threat-model.md), [Kiro usage](../../docs/kiro-usage.md), [Relay](../../apps/relay/README.md) and the ready-to-copy [hook configs](./hooks/README.md).

## Install in your own Kiro

1. Install and build from the repository root:

   ```
   pnpm install
   pnpm --filter @trick-or-trust/guard build
   ```

   The build writes `packages/guard/dist/bin/guard.js` (`ttt-guard`) and `packages/guard/dist/bin/agent.js` (`ttt-agent`).

2. Create the Guard_Env_File and set the required variables (see [Environment variables](#environment-variables)).

3. Create the agent key and bind it to the Owner:

   ```
   node packages/guard/dist/bin/agent.js init
   node packages/guard/dist/bin/agent.js protect
   node packages/guard/dist/bin/agent.js bind
   node packages/guard/dist/bin/agent.js status
   ```

   (In a project that installs the package, `pnpm exec ttt-agent <command>` does the same.)

   - `init` creates the agent key once.
   - `protect` hardens the key store (Windows only, see [Key store protection](#key-store-protection)). It is safe to run again.
   - `bind` shows a QR code. The Owner scans it with the Wallet and signs the binding. Pass `--relay <origin>` or set `TTT_RELAY_ORIGIN`. `--owner <did:jwk>` is optional. Under "Cannot scan?" it prints the Bind_Text on one line (`trickortrust://bind?v=1&did=...&relay=...&id=...`, the same value as the QR code) and an "Agent fingerprint:" line. Copy the one line and paste it into the Wallet's Scan screen, or start from "Bind a new agent" on the Bindings screen. Check that the agent fingerprint matches the one the Wallet shows.
   - `status` shows the agent identity and the binding state.

4. Copy the hook config for your Kiro to its destination path:

   | Kiro | Config file | Copy to |
   |---|---|---|
   | Kiro IDE | [`hooks/ide.json`](./hooks/ide.json) | `<project>/.kiro/hooks/trick-or-trust-guard.json` |
   | Kiro CLI v3 | [`hooks/cli-v3.json`](./hooks/cli-v3.json) | `<project>/.kiro/hooks/trick-or-trust-guard.json` |
   | Kiro CLI, legacy agent config | [`hooks/cli-agent-snippet.json`](./hooks/cli-agent-snippet.json) | merge `hooks.preToolUse` into `~/.kiro/agents/<agent>.json` |
   | Kiro Crew | [`hooks/crew-hooks.json`](./hooks/crew-hooks.json) | `~/.kiro/crew/hooks.json` (Crew Hooks page) |
   | Kiro Crew agent | [`agents/trick-or-trust.json`](./agents/trick-or-trust.json) | your Crew agents directory |

   The IDE and CLI configs run `pnpm exec ttt-guard` from the project root, so the project must have `@trick-or-trust/guard` installed. They use the Policy and need no flag. Details for each file are in [`hooks/README.md`](./hooks/README.md).

## Environment variables

Put these in the Guard_Env_File (below) or in the process environment. The process environment wins over the file. Empty values count as unset.

| Variable | Status | Purpose |
|---|---|---|
| `TTT_RELAY_ORIGIN` | required | Origin of the Relay that carries challenges and responses |
| `TTT_WALLET_URL` | required | Wallet URL used to build the approval link |
| `TTT_TELEGRAM_BOT_TOKEN` | required | Telegram bot token used to send the approval message |
| `TTT_TELEGRAM_CHAT_ID` | required | Telegram chat that receives the approval link |
| `TTT_AGENT_STORE` | optional | Folder with the agent key and binding. Default `~/.trick-or-trust/agent` |
| `TTT_GUARD_POLICY` | optional | Path of a Policy JSON file. Ignored with `--assume-sensitive` |
| `TTT_GUARD_REVOCATIONS` | optional | Path of the local revocation list |
| `TTT_GUARD_LOG` | optional | Path of the Guard log. Default `<store>/guard.log` |
| `TTT_WORKSPACE_ROOT` | optional | Absolute path of the workspace. Needed for Crew, where `cwd` is not the workspace |
| `TTT_GUARD_DEV` | optional | Development switch for local testing |
| `TTT_GUARD_RETRY_COOLDOWN` | optional | Seconds a denied action is refused without asking the Owner again. Integer 1 to 86400, default 600 |
| `TTT_GUARD_DENIAL_BURST` | optional | Number of denials inside the cooldown window that pauses every new request. Integer 1 to 20, default 3 |
| `TTT_GUARD_ENV_FILE` | optional | Path of the Guard_Env_File. Only read from the process environment |

"Required" applies to a sensitive call. If one arrives and a required variable is missing or empty, the Guard denies (exit 2) and names the variable on stderr. Never put secrets in a hook config.

### Guard_Env_File

Create `~/.trick-or-trust/guard.env` (on Windows `%USERPROFILE%\.trick-or-trust\guard.env`) with one `NAME=value` per line:

```
TTT_RELAY_ORIGIN=https://relay.example
TTT_WALLET_URL=https://wallet.example
TTT_TELEGRAM_BOT_TOKEN=<bot token>
TTT_TELEGRAM_CHAT_ID=<chat id>
TTT_WORKSPACE_ROOT=C:\dev\my-project
```

Set `TTT_GUARD_ENV_FILE` in the process environment to use another path. The file may not name itself through `TTT_GUARD_ENV_FILE`. Keep it readable only by you.

## What the Owner sees

The Telegram message is plain text: "🔔 Your agent is waiting for your signature (...): " followed by the command and the approval link. The notice shows the real remaining time, rounded down to 10 s. The link opens the Wallet's approval screen with Approve and Deny.

Only the Telegram bot token (`TTT_TELEGRAM_BOT_TOKEN`) and the chat id (`TTT_TELEGRAM_CHAT_ID`) are redacted. Wherever one of them appears in a command, in Telegram, on stderr or in the `guard.log` tool field, it is replaced by `[redacted]`. Every other `guard.env` value (for example `TTT_GUARD_DEV=1`) is shown as typed, so `--max-amount 10000` reads `--max-amount 10000`. When a command was changed by a redaction, the Wallet shows a warning and keeps Approve disabled until the Owner ticks the acknowledgement box, the same as for hidden characters.

The Guard never hides the end of a command. A Purpose over 256 UTF-16 code units keeps its start and its end, joined by ` … `. The text shown in Telegram contains no control characters. Invisible and direction-changing characters (Trojan Source) are replaced by a visible `<U+XXXX>` escape. When the tool name and the target are the same text, it appears once. The Challenge shape and the Relay protocol do not change: the shortening and the escapes are part of the signed `purpose` text. The Wallet warns about both cases and requires a tick on an acknowledgement checkbox before Approve. The Relay's 404 stays identical for every unknown, expired or answered id.

### Approval line on stderr

When the Guard allows a sensitive call that the Owner approved in the Wallet, it writes one line to stderr: `Approved in your Wallet. Go ahead.` The exit code stays 0 and stdout stays empty.

The line appears only after the Owner's signed answer verified and the decision entry was appended to the Guard log. It never appears:

- when the Guard denies a call, for any reason;
- for a call that is not sensitive;
- in `--check-paths` mode.

In those cases the Guard writes nothing to stderr on an allow, as before. A failure to write the line cannot change the exit code.

## Approval fatigue limits

A compromised or prompt-injected agent can ask again and again until the Owner approves out of habit. The Guard limits this with plain code, no LLM.

- **Retry cooldown.** When the Owner does not approve a sensitive action (no answer, a bad signature, an expired or rejected response, or a Deny), the Guard remembers it. The same action, repeated inside `TTT_GUARD_RETRY_COOLDOWN` seconds, is refused at once with `retry_cooldown`. No challenge is posted and no Telegram message is sent. "Same action" means the same executed content, whatever the key order. The action key covers only what runs: for shell calls the command (trimmed, whitespace runs collapsed) and the working directory, without the tool name; for other tools the tool name and every `tool_input` field except the descriptive ones. The descriptive fields, ignored in any letter case, are `explanation`, `summary`, `description`, `reason`, `title`, `comment`, `note` and `purpose`. A changed explanation or extra spaces in a shell command do not make a new action.
- **Burst pause.** When `TTT_GUARD_DENIAL_BURST` denials of any actions are inside the same window, every new sensitive request is refused with `owner_paused`, so small variations of a command (extra spaces, reordered keys) cannot reach the Owner. The pause ends when the oldest denial leaves the window. Refusals by `retry_cooldown` and `owner_paused` are not recorded, so they never extend the cooldown or the pause.
- **Signed decline.** When the Owner presses Deny in the Wallet, the Wallet sends a signed decline through the Relay. A valid decline ends the wait at once with `owner_declined` and counts as a denial. An invalid decline (unsigned, wrong key, wrong nonce or audience, expired, malformed) is ignored: the Guard keeps waiting and ends with `owner_no_answer` at the normal deadline. A decline never allows anything.
- **Stored data.** The Guard keeps `retry-denials.json` in the agent store folder (file mode 0600). It holds only a SHA-256 hash of the action and a time per denial, at most 256 entries, never the command or any part of `tool_input`. A missing, corrupt or oversized file counts as no denials.
- **Deny reasons.** Every deny text says "Do not retry on your own" and asks the agent to go back to its Owner. New codes: `retry_cooldown`, `owner_declined` and `owner_paused`. The Guard decision log records them like any other reason, without `tool_input`.
- **Decision log `fields`.** Each log line also has a `fields` member: the sorted, deduplicated names of the `tool_input` fields (at most 32 names, each cut to 64 characters, secret-like names redacted). It holds names only, never values. Use it to see which field a tool sends when a retry is not recognized, then report it so it can join the descriptive list.

## Key store protection

The agent store (`~/.trick-or-trust/agent`, or `TTT_AGENT_STORE`) holds the agent private key. Four layers protect it. **The ACL step and DPAPI apply only on Windows.** On macOS and Linux nothing changes: the folder keeps mode 0700, the files keep mode 0600, the key file stays V1, and `ttt-agent` never starts `icacls`, `whoami` or `powershell.exe`.

| Layer | Protects against |
|---|---|
| Restricted ACL (`icacls`, by SID) | Other Windows accounts and inherited groups |
| DPAPI (CurrentUser scope) | A copy of `agent-key.json` read on another user account or machine |
| Path_Check_Mode (`--check-paths`) | The agent reading the store with its own file tools |
| Mention_Check | Shell and write calls that name the store path |

DPAPI and the ACL do not stop malware that runs as the same Windows user. See the [threat model](../../docs/threat-model.md).

### `ttt-agent protect`

Run it on Windows after `init` and before the first Guard run. It does these steps in order:

1. Limits the store folder and every file in it to your user and SYSTEM (inheritance removed, Full control, set by SID and never by a localized group name), then reads the ACL back to check it.
2. If the key file is V1, encrypts the private key with DPAPI, writes a V2 file by an atomic write, unprotects the blob and checks that the key still derives the same DID. If the check fails, the V1 content is kept and the command exits 1. The DID does not change, so `binding.json` stays valid and you do not bind again.
3. Warns when the store lies inside a workspace (below).

Running it on a store that is already V2 changes no key content. It only re-applies and verifies the ACL. On other platforms it changes nothing and says that mode 0600/0700 stays in use. If the ACL cannot be applied or verified, it prints one warning with the failed step and the remedy.

`ttt-agent bind` reads a protected (V2) key through DPAPI like `status` does, so it works after `protect` with no extra flag. Messages:

- **Missing key:** "no agent key found. Run "ttt-agent init" first."
- **Undecryptable key:** the key file exists but cannot be decrypted (protected for another Windows user, or damaged). The message says not to run `ttt-agent init`, because it would replace the key. `status` reports the same case.
- **Fingerprint in `--owner`:** a value like `C616-3C8C-EBF1-E354` prints "This looks like a fingerprint. --owner needs your full DID: in the Wallet, open Identity and press Copy." and exits 1 without any network call. Other invalid values keep the invalid-DID message.

`ttt-agent init` on Windows already writes a V2 key into a folder it has restricted first. If it finds a V1 key it leaves it unchanged and prints a hint to run `protect`.

### `protection:` line of `ttt-agent status`

| Value | Meaning |
|---|---|
| `protection: strong` | Windows, ACL verified, key file V2, store outside any workspace |
| `protection: weak` | Windows, and at least one of those conditions fails. One fix line follows for each failed condition |
| `protection: mode-only` | Not Windows. Only the 0600/0700 modes apply |

`status` re-reads the ACL, the key file version and the workspace condition on every run. It prints fixed text and never the key, the blob, a SID or the store path.

### Key file formats

`agent-key.json` has two formats. The Guard and `ttt-agent` read both. The parser reads at most 64 KiB and returns `malformed` for any other shape.

- **V1** (plaintext, used on every platform except Windows, and left as is on old Windows stores until `protect`): `{"v":1,"privateJwk":{...}}`
- **V2** (Windows): `{"v":2,"protection":"dpapi","did":"<did:jwk>","publicJwk":{...},"blob":"<base64>"}`. The `blob` is the DPAPI-protected UTF-8 JSON of the private JWK. The DID and the public key are in clear. The parser rejects a V2 file whose `did` does not match the DID derived from `publicJwk`, and any `publicJwk` that is not a P-256 public key.

A V2 file is readable only by the same Windows user. If the Guard cannot unprotect the blob, if the recovered key does not match the stored DID, or if it finds a V2 file on a non-Windows platform, it denies the call (exit 2, `key_store_unreadable`). It uses no fallback and no cache, and it does not keep the recovered key.

### DPAPI time per Guard run

DPAPI runs through `powershell.exe -NoProfile -NonInteractive`, started with `execFile`. The data goes through standard input and output only, never through arguments, environment or files, and the child has a 20 s timeout. The extra time was measured with the opt-in smoke test on Windows 11:

| Step | Time |
|---|---|
| DPAPI protect | about 358 ms |
| DPAPI unprotect | about 334 ms |
| Apply the ACL (`hardenStore`) | about 132 ms |
| Verify the ACL (`verifyStore`) | about 489 ms |

A Guard run that reads a V2 key pays one unprotect, so it takes **about 0.3 s more**. That is far inside the 290 s budget. Protect, the ACL steps and the check pay their cost only in `init`, `protect` and `status`. To repeat the measurement, run the smoke test on Windows:

```
$env:TTT_WINDOWS_SMOKE = "1"
pnpm --filter @trick-or-trust/guard test --run
```

Without `TTT_WINDOWS_SMOKE=1`, or on another platform, the smoke test is skipped.

### Path_Check_Mode (`--check-paths`)

Crew's file tools `fs_read`, `grep` and `glob` used to be pre-approved, so they never reached the Guard and a prompt-injected agent could read `agent-key.json`. The Agent_Spec now pre-approves none of them (`allowedTools` is empty), and `hooks/crew-hooks.json` has one hook for each, which runs `guard.js --check-paths=<tool>` (`fs_read`, `grep` or `glob`).

In this mode the Guard only decides whether the call points inside the agent store. It sends no Telegram message, creates no challenge, calls no Relay, calls no LLM and writes no retry-denial record. It answers in well under a second.

- `fs_read`: every string in `tool_input` (any depth, except `explanation`) is a path candidate. A path inside the store exits 2 with a fixed "key store is off limits" reason. Any other path exits 0.
- `grep`: the tool has only `query` and `explanation` and searches only the Crew workspace, so the Guard exits 0 at once. Any other string field is checked like a path.
- `glob`: its fields are not verified live, so every string except `explanation` is checked. A pattern is judged by its literal prefix. A pattern whose base is the store, inside it, or an ancestor of it is denied if it could match a name on the way to the store (for example `**/agent-key*`).
- The tool is recognized by the matcher name and by the display name Crew puts in `tool_name` ("Read File", "Grep Search"). Empty or invalid input, no `tool_input`, an unknown tool, or a store path that cannot be resolved exits 2.
- Paths are compared after expanding `~`, `%USERPROFILE%` and `$HOME`, resolving `.` and `..`, mixed and doubled separators, `\\?\` prefixes, 8.3 short names, symlinks and junctions, and ignoring case on Windows. A path that cannot be resolved for a reason other than "does not exist" counts as inside.
- Each denial adds one `guard.log` line with the tool name and the decision, never the path or the content.

Set `TTT_WORKSPACE_ROOT` so relative paths resolve against the right base.

### Mention_Check

A normal Guard run for a shell or write call first checks every string in `tool_input` (any depth). If one names the store path in any spelling covered above, or the store's real path, the Guard exits 2 at once with a fixed reason. No Owner notification, challenge, Relay call or retry-denial record happens, and the log line has the tool name and the decision but not the command text. Every other shell or write call continues to the normal Owner approval. A path that is built or obfuscated inside a shell command is not caught here. It is covered only by the Owner approval.

### Store_In_Workspace warning

`grep` reaches only the Crew workspace (`%USERPROFILE%\.kiro\crew\workspace`) and the Guard lets it through because it has no path field. A store inside that folder, or inside or equal to `TTT_WORKSPACE_ROOT`, therefore stays reachable by `grep`. On Windows, `protect` prints one warning in that case and still completes its other steps, and `status` prints `protection: weak`. Fix it by setting `TTT_AGENT_STORE` to a folder outside both, then run `ttt-agent protect` again. If `%USERPROFILE%` is not set, only `TTT_WORKSPACE_ROOT` is checked and a note says so. The messages are fixed text and do not print the paths.

### Where the hooks protect

The hooks protect the agent only on the path where the Crew gateway approves the call. A tool listed in `allowedTools` of another agent file is outside this protection: the call never reaches the gate, so no hook runs. Use the Agent_Spec of this package, and see the [threat model](../../docs/threat-model.md) for what was and was not verified live.

## Timeout: 300 s and 290 s

Kiro Crew kills a hook at 300 seconds (`HOOK_TIMEOUT_MAX`). The Guard exits within 290 seconds of starting, so it always answers before Crew would kill it and the Owner gets a clear denial instead of a killed process. Every hook config sets 300 seconds in its own unit (`timeout_ms` is `300000`).

## Kiro Crew

### Crew facts

- Crew runs hook commands with `cmd.exe` on Windows.
- The working directory is the Crew gateway's, for example `C:\Windows\system32`. It is not your workspace, so set `TTT_WORKSPACE_ROOT`.
- The environment is an allow-list: `PATH`, `PATHEXT`, `COMSPEC`, `SYSTEMROOT`, `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP`, `KIROCREW_HOME`, locale, proxy and TLS variables. The `TTT_*` variables are not on it, so the Guard reads them from the Guard_Env_File.
- The command must be a plain `node "<path>/packages/guard/dist/bin/guard.js" --assume-sensitive` (or `--check-paths=<tool>`). Crew's shell deny list rejects `&`, `|`, `;`, `<`, `>`, `^`, `%`, backticks, `$(` and a `NAME=value` prefix.

### Set up the Guard on Crew

1. In [`hooks/crew-hooks.json`](./hooks/crew-hooks.json), replace every `{{GUARD_ROOT}}` with the absolute path of this checkout, for example `C:/dev/trick-or-trust`.
2. Quit Crew completely before you write `~/.kiro/crew/hooks.json` (tray icon, **Quit**, then confirm no Crew process is running), and start it again afterwards. Crew keeps its hooks in memory and writes them back to that file when it exits, so an edit made while it runs is silently overwritten. Closing the Crew window does not stop the gateway, which keeps running in the background with the old hooks. Importing the hooks on the Crew Hooks page avoids the problem.
3. Copy the result to `~/.kiro/crew/hooks.json` or import it on the Crew Hooks page. Merge by hand if the file already has hooks.
4. Use the Hooks page only. Do not configure the Guard through `agent.kiro_hooks` or hooks inside an agent spec: those fail open, so a crash or timeout lets the tool run. A Hooks-page hook fails closed: any exit other than 0, a crash or a timeout blocks the call.

### Title versus canonical id

A Crew hook matcher is compared with three values: the call title, the canonical tool id and the MCP server name. The `tool_name` on stdin carries the title (for a shell call, the command text without the `Running: ` prefix), not the canonical id. The Guard therefore cannot recognize a tool by name. Crew's matcher can, so the config has one hook per canonical id. Three hooks (`execute_bash`, `fs_write` and `*trick-or-trust*`) pass `--assume-sensitive`, so every call that reaches them needs the Owner's signature. Three more (`fs_read`, `grep` and `glob`) run [Path_Check_Mode](#path_check_mode---check-paths) and ask the Owner for nothing.

### Gate coverage

A Hooks-page hook runs at the Crew permission gate:

- for every backend and every turn that admits tools, including Telegram and WhatsApp turns;
- before Crew's own approval;
- also when `/yolo` auto-approve is on;
- failing closed: any exit other than 0, a crash or a timeout blocks the call.

The Guard does not see pre-approved tools: tools in the running agent's `allowedTools`, and tools of an MCP server with `autoApprove` while `mcp.honour_auto_approve` is on. Crew's default agent pre-approves `web_fetch`, `web_search` and `send_message`. The three coverage statements are in the threat model:

- [Calls that reach the permission gate are covered](../../docs/threat-model.md#calls-that-reach-the-crew_permission_gate-are-covered)
- [Pre-approved tools are not covered](../../docs/threat-model.md#pre_approved_tools-are-not-covered)
- [Switching with /agent bypasses the Guard](../../docs/threat-model.md#switching-with-agent-to-a-broader-allowedtools-bypasses-the-guard)

Only a Governance_Ceiling set by an administrator closes the last two gaps.

### Run the Crew bot with the Agent_Spec

Run the Crew bot with the Agent_Spec, [`agents/trick-or-trust.json`](./agents/trick-or-trust.json):

1. Copy it to your Crew agents directory.
2. Replace `{{TTT_MCP_SERVER_PATH}}` with the path of your Trick or Trust MCP server script.
3. Start the Crew bot with the `trick-or-trust` agent.

The spec pre-approves nothing (`allowedTools` is empty) and declares the `trick-or-trust` MCP server without `autoApprove`. Every call reaches the gate and the Guard, including `fs_read`, `grep` and `glob`. Do not add `fs_read`, `grep`, `glob`, `web_fetch`, `web_search`, `send_message` or `@kirocrew-core` to `allowedTools`.

### Approval mode: set it to `auto`

Set the Crew approval mode to `auto` on the Owner's channel. Crew's own approval prompt goes to the same chat that a thief with a hijacked account controls, so a tap on it proves nothing. The signature from the Owner's device, requested by the Guard, is the real approval.

## Development

```
pnpm --filter @trick-or-trust/guard test
pnpm --filter @trick-or-trust/guard typecheck
pnpm --filter @trick-or-trust/guard build
```
