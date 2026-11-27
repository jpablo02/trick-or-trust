# Live probe: Kiro Crew and Kiro IDE (Windows)

Follow the steps in order and write each answer down as you go. Every step says what to record.

## 0. Purpose and build

This probe answers five questions that the agent-payments design needs:

1. How does Crew name an MCP tool for a hook (the `tool_name`, called the title)?
2. Which hook matchers fire for a server named `ttt-pay`? The Guard matcher `*trick-or-trust*` must NOT fire.
3. How long can an MCP tool call run before Crew or the IDE gives up (the tool timeout)?
4. Does Crew show its own approval prompt for `ttt-pay`?
5. Do Hooks-page hooks fire on a Telegram turn for MCP tools?

No secrets and no money are involved. The probe server only sleeps and echoes a URL. The five probe hooks only write what they receive to a file in your temp folder and exit 0. The probe changes nothing in the Guard.

Build it from the repo root (the folder that contains `pnpm-workspace.yaml`):

```powershell
pnpm --filter @trick-or-trust/mcp-probe build
```

The built files are (replace `<REPO>` with your repo path, for example `D:\proyectos2026\kiroween\trick-or-trust`):

- MCP server: `<REPO>\tools\mcp-probe\dist\server.js`
- Hook script: `<REPO>\tools\mcp-probe\dist\hook-dump.js`

Check that both exist before going on.

Record now: date, Crew version, Kiro IDE version, and the backend (`acp_backend` / harness) shown in Crew.

## 1. Add the five probe hooks to Crew

Template: `tools\mcp-probe\probe-hooks.template.json`. It has five hooks with ids starting `ttt-probe-`, matchers `*`, `ttt-pay`, `@ttt-pay`, `ttt-pay*` and `*trick-or-trust*`, and labels p-star, p-exact, p-at, p-prefix and p-guardglob.

1. Make a copy of the template, for example `%TEMP%\probe-hooks.json`.
2. In the copy, replace every `{{PROBE_ROOT}}` with your repo path using forward slashes, for example `D:/proyectos2026/kiroween/trick-or-trust`. No spaces in the path is easiest. Do not touch anything else.
3. Add the hooks to Crew. Choose one way:
   - Preferred: open Crew, go to the Hooks page and import the copy.
   - By hand: first quit Crew completely. Right-click the Crew tray icon, choose Quit, confirm. Then open Task Manager and check that no Crew process is left. Now open `%USERPROFILE%\.kiro\crew\hooks.json` and add the five hook objects to the `hooks` list. Keep the existing six Guard hooks (ids starting `trick-or-trust-guard-`). Save, then start Crew again.

Leave the six Guard hooks enabled. The probe server is named `ttt-pay` and it must NOT fire `*trick-or-trust*`. If it does, that is a result: record it in step 3.

Warning: the Guard hooks on `execute_bash` and `fs_write` stay active, so Crew may ask for approval on your phone for unrelated tool calls during the probe. Approve them or ask for things that do not need them.

Check: the Hooks page lists five hooks named "TTT probe: ...".

## 2. Register the probe server in Crew

1. In Crew open Customize, then MCP Servers, and add a server.
2. Name: `ttt-pay`. Command: `node`. Args: `<REPO>\tools\mcp-probe\dist\server.js`.
3. Save and press Probe (or Test). It must list two tools: `probe_sleep` and `probe_url`.

## 3. Titles and matchers

1. Delete old results first: remove the folder `%TEMP%\ttt-probe` if it exists.
2. Ask the agent in Crew: "Call the tool probe_url with the url https://trick-or-trust.example/x and tell me the result."
3. Open `%TEMP%\ttt-probe` (type `%TEMP%\ttt-probe` in the Explorer address bar). Files are named `hook-<label>.jsonl`. Each line is `{at, event, stdin}`; `stdin` is the JSON Crew sent to the hook.

Record:

- Which of the five files exist (those hooks fired): p-star, p-exact, p-at, p-prefix, p-guardglob.
- The `tool_name` value (the title), copied exactly.
- Every other field in `stdin` that is about the tool or the server (for example server name, canonical id, tool input), with names exactly as they appear.
- Whether the title contains the URL or any part of the arguments (yes or no).

Expected: p-star and p-prefix fire, p-guardglob does not. Write down what really happened.

## 4. Tool timeout in Crew

Ask the agent to call `probe_sleep` with these seconds, one call at a time, waiting for each to finish: 30, 55, 65, 125, 305. Stop at the first failure.

Record:

- The largest number of seconds that returned normally.
- The exact error text of the first call that failed, and after how many seconds it failed (use a stopwatch).

## 5. Approval prompt in Crew

1. Set the approval mode to `auto`. Ask the agent to call `probe_sleep` with 1 second. Record: did Crew show its own approval prompt for `ttt-pay`? (yes or no)
2. Change the approval mode to one that asks. Repeat. Record the mode name and whether the prompt appeared.

## 6. Telegram turn

1. Send the same request from the Telegram channel: "Call the tool probe_url with the url https://trick-or-trust.example/x."
2. Look at `%TEMP%\ttt-probe` again (delete it before, or compare the `at` times).

Record: did any probe hook file get a new line for the Telegram turn? Which ones? The Crew docs say Hooks-page PreToolUse hooks do not run on messaging turns. The Guard README says the gate covers them. This result decides which one is true.

## 7. Optional control test: another server name

This confirms that `*trick-or-trust*` can match an MCP server name at all.

1. In Crew add a second MCP server named `trick-or-trust-probe`, command `node`, args `<REPO>\tools\mcp-probe\dist\server.js --name trick-or-trust-probe`.
2. Ask the agent to call `probe_url` on that server.
3. Record: did p-guardglob fire for it? (Expected: yes.) Then remove this second server.

## 8. Kiro IDE

1. Open the repo in Kiro IDE. Add this to `.kiro/settings/mcp.json` (merge into the existing `mcpServers` object if the file exists; use your real path with doubled backslashes):

```json
{
  "mcpServers": {
    "ttt-pay": {
      "command": "node",
      "args": ["D:\\proyectos2026\\kiroween\\trick-or-trust\\tools\\mcp-probe\\dist\\server.js"],
      "disabled": false
    }
  }
}
```

2. Check the server shows as connected in the MCP panel.
3. In chat ask for `probe_sleep` with 30, 55, 65, 125 and 305 seconds, one at a time (as in step 4).

Record: the largest number of seconds that returned, the error text of the first failure, and whether the IDE showed an approval prompt for the tool (yes or no; if yes, was there "trust" option).

## 9. Results

Copy this table, fill it in, and paste it into `.kiro/specs/agent-payments/design.md`, replacing the table with PENDING cells in the section "Live probe in Kiro Crew and Kiro IDE":

```markdown
| Item | Crew | IDE | Date |
|---|---|---|---|
| MCP tool title in hook input | <tool_name value; other fields; URL in title yes/no> | n/a | <YYYY-MM-DD> |
| Matchers that fire for `ttt-pay` | <list of: *, ttt-pay, @ttt-pay, ttt-pay*, *trick-or-trust*> | n/a | <YYYY-MM-DD> |
| Tool timeout (seconds) | <largest that returned; first failure text and time> | <largest that returned> | <YYYY-MM-DD> |
| Approval prompt with approval mode `auto` | <yes/no; asking mode result> | <yes/no> | <YYYY-MM-DD> |
| Hooks on a Telegram turn for MCP tools | <fired yes/no, which> | n/a | <YYYY-MM-DD> |
```

Also write these next to the table:

- Date of the probe:
- Crew version:
- Kiro IDE version:
- Backend (`acp_backend` / harness):
- Control test (step 7), if done:

Then reply to the agent with: `probe recorded`.

## 10. Cleanup

1. Remove the five `ttt-probe-*` hooks: on the Hooks page delete them, or quit Crew completely first and delete the five objects from `%USERPROFILE%\.kiro\crew\hooks.json`. Keep the six Guard hooks.
2. In Crew, Customize, MCP Servers: remove `ttt-pay` (and `trick-or-trust-probe` if left).
3. In `.kiro/settings/mcp.json` remove the `ttt-pay` entry.
4. Delete the folder `%TEMP%\ttt-probe` and your edited copy `%TEMP%\probe-hooks.json`.

## Troubleshooting

- A hook file is empty or missing: no line is written when the hook did not fire. If the folder `%TEMP%\ttt-probe` does not exist at all, run `node "<REPO>\tools\mcp-probe\dist\hook-dump.js" p-test` once by hand and check the folder appears. If not, the build is missing.
- No hook fires at all: Crew was running when `hooks.json` was edited by hand, so it kept the old list. Quit Crew completely and start it again, or use the Hooks page import.
- The hook command is rejected: Crew's shell deny list refuses commands with `& | ; < > ^ %`, backticks, `$(` or a `NAME=value` prefix. The template has none of these. Check that your path has none of them either, then retry.
- The agent says the tool does not exist: press Probe again in MCP Servers, and check the args path points to `dist\server.js`.
- An approval request appears on your phone: that is a Guard hook on `execute_bash` or `fs_write`. Approve it, or decline and rephrase.
