# Guard hook configs

Ready-to-copy configs that run the Guard (`ttt-guard`, built to `packages/guard/dist/bin/guard.js`) on every `PreToolUse`. Build first: `pnpm --filter @trick-or-trust/guard build`.

| File | Target | Copy to | Timeout field | Value | Classification |
|---|---|---|---|---|---|
| `ide.json` | Kiro IDE | `<project>/.kiro/hooks/trick-or-trust-guard.json` | `hooks[].timeout` (seconds) | `300` | Policy (no flag) |
| `cli-v3.json` | Kiro CLI v3 | `<project>/.kiro/hooks/trick-or-trust-guard.json` | `hooks[].timeout` (seconds) | `300` | Policy (no flag) |
| `cli-agent-snippet.json` | Kiro CLI legacy agent config | merge `hooks.preToolUse` into `~/.kiro/agents/<agent>.json` | `timeout_ms` (milliseconds) | `300000` | Policy (no flag) |
| `crew-hooks.json` | Kiro Crew | `~/.kiro/crew/hooks.json` (Crew Hooks page), after replacing the placeholder | `hooks[].timeout` (seconds, max 300) | `300` | `--assume-sensitive` |
| `../agents/trick-or-trust.json` | Kiro Crew agent | Crew agent directory (see below) | n/a | n/a | n/a |

The IDE and CLI configs run `pnpm exec ttt-guard` from the project root, so the project must have `@trick-or-trust/guard` installed. The IDE file is also valid for the CLI v3 loader.

## Timeout: why 300

Kiro Crew kills a hook at 300 seconds (`HOOK_TIMEOUT_MAX`). The Guard exits within 290 seconds of starting, so every config sets 300 seconds in the unit of its format (`timeout_ms` is 300000).

## Crew setup

1. Open `crew-hooks.json` and replace every `{{GUARD_ROOT}}` with the absolute path of this repository checkout (forward or back slashes both work). Example: `C:/dev/trick-or-trust`. Keep the command as a plain `node "<path>/packages/guard/dist/bin/guard.js" --assume-sensitive`: no `&`, `|`, `;`, `<`, `>`, `^`, `%`, backticks, `$(` or `NAME=value` prefix, or the Crew shell deny list rejects it.
2. Copy the result to `~/.kiro/crew/hooks.json`, or import it on the Crew Hooks page. Merge by hand if the file already has hooks.
3. Do not configure the Guard for Crew through `agent.kiro_hooks` or through hooks inside an agent spec. Those fail open (a crash or timeout logs a warning and lets the tool run). Hooks-page hooks fail closed: any exit other than 0, a crash or a timeout blocks the call.

### Why six hooks

Crew compares a hook matcher with the call title, the canonical tool id and the MCP server name. `tool_name` on stdin carries the title, not the canonical id, so the Guard cannot filter by name. The file therefore has one hook per id:

- `execute_bash`, `fs_write` and `*trick-or-trust*` pass `--assume-sensitive`, so every call that reaches the Guard needs the Owner's signature.
- `fs_read`, `grep` and `glob` pass `--check-paths=<tool>` (Path_Check_Mode). They only refuse a call that points inside the agent key store (exit 2). Any other call exits 0 with no Owner notification, challenge or Relay call. See "Path_Check_Mode" in the [Guard README](../README.md#key-store-protection).

These hooks protect only where the Crew gateway approves the call. A tool listed in `allowedTools` of another agent file never reaches the gate, so it is outside this protection.

### Coverage

A Hooks-page hook runs at the Crew permission gate for every backend and every turn that admits tools, including Telegram and WhatsApp turns, before Crew's own approval and also under `/yolo`. It does not see pre-approved tools (listed in the running agent's `allowedTools`, or in an MCP server with `autoApprove` while `mcp.honour_auto_approve` is on). Run the bot with the Agent_Spec below to keep that list empty. See the gap statements in `docs/threat-model.md`.

### Agent_Spec

`agents/trick-or-trust.json` pre-approves nothing (`allowedTools` is empty) and declares the `trick-or-trust` MCP server without `autoApprove`, so `fs_read`, `grep` and `glob` reach the gate and the Path_Check_Mode hooks. Copy it to your Crew agents directory and run the Crew bot with it. Replace `{{TTT_MCP_SERVER_PATH}}` with the path of your Trick or Trust MCP server script. To pay x402 sellers, also replace `{{TTT_PAY_PATH}}` with the path of `packages/pay` (its `dist/bin/ttt-pay.js` must exist). The `ttt-pay` server has no `autoApprove`. Keep the name `ttt-pay`: Crew matches hook matchers against the tool title `@<server>/<tool>`, and a server name that contains `trick-or-trust` would make the `*trick-or-trust*` Guard hook ask for a signature on every payment (the hooks checker rejects such a name). Do not add `fs_read`, `grep`, `glob`, `web_fetch`, `web_search`, `send_message` or `@kirocrew-core` to `allowedTools`.

### Crew approval mode

Set the Crew approval mode to `auto` on the Owner's channel. Crew's own approval prompt goes to the same chat that a thief with a hijacked account controls, so a tap on it proves nothing. The signature from the Owner's device, requested by the Guard, is the real approval.

### Crew runtime environment

Crew runs hook commands with `cmd.exe` on Windows, from the Gateway's working directory (for example `C:\Windows\system32`), with an allow-listed environment: `PATH`, `PATHEXT`, `COMSPEC`, `SYSTEMROOT`, `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP`, `KIROCREW_HOME`, locale, proxy and TLS variables. The Guard variables are not in that list, so put them in the Guard_Env_File. Never write secrets into `hooks.json`.

## Guard_Env_File

Create `~/.trick-or-trust/guard.env` (on Windows `%USERPROFILE%\.trick-or-trust\guard.env`), one `NAME=value` per line. Set `TTT_GUARD_ENV_FILE` in the process environment to use another path. Process environment values win over the file. Empty values count as unset.

| Variable | Status | Purpose |
|---|---|---|
| `TTT_RELAY_ORIGIN` | required | Origin of the Relay that carries challenges and responses |
| `TTT_WALLET_URL` | required | Wallet URL used to build the Approval_Link |
| `TTT_TELEGRAM_BOT_TOKEN` | required | Telegram bot token used to send the approval message |
| `TTT_TELEGRAM_CHAT_ID` | required | Telegram chat that receives the approval link |
| `TTT_AGENT_STORE` | optional | Path of the Agent_Key_Store (agent key and binding) |
| `TTT_GUARD_POLICY` | optional | Path of a Policy JSON file (ignored with `--assume-sensitive`) |
| `TTT_GUARD_REVOCATIONS` | optional | Path of the local revocation list |
| `TTT_GUARD_LOG` | optional | Path of the Guard log file |
| `TTT_WORKSPACE_ROOT` | optional | Absolute path of the workspace; needed for Crew, where `cwd` is not the workspace |
| `TTT_GUARD_DEV` | optional | Development switch for local testing |

If a sensitive call arrives and a required variable is missing or empty, the Guard denies (exit 2) and names the variable on stderr.
