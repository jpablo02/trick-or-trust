# Local end-to-end run on Windows

## Start here: run the Doctor

Before you do anything else, run the Doctor from the repository root:

```powershell
pnpm ttt-doctor
```

It reads your setup and prints one `OK`, `WARN`, `FAIL` or `SKIP` line per check, with a one-line fix under each failure. It never prints a secret and never changes a file. **Run `pnpm ttt-doctor` again after each numbered setup step below** (add `--online` once the services from step 5 run). Many checks fail until their step is done, so an early `FAIL` is expected. `pnpm doctor` is a different, built-in pnpm command; always type `ttt-doctor`.

When a failure line says "docs/local-e2e.md, step N", it points to the numbered step in this guide.

This walks through the whole owner-approval flow on one PC: Registry, Relay, Wallet, the Guard and a Kiro Crew bot. Nothing here calls an LLM except the Crew bot itself (step 12).

What you need:

- Windows 10 or 11, Node.js 22 or newer, pnpm.
- Chrome or Edge with Windows Hello (PIN, fingerprint or face). The Wallet uses a passkey, and `http://localhost` counts as a secure context. Brave has no platform passkeys, so use Edge or Chrome.
- **Microsoft Edge, first use:** Edge asks you to create a Microsoft Password Manager PIN before it can store the passkey. After that, the Wallet asks for a second passkey confirmation (the PRF step that unlocks the owner key). Expect two prompts the first time, and approve both.
- A GitHub account (to create an OAuth app and sign in).
- A Telegram account (to create a bot and receive approval links).
- Kiro Crew installed, for step 12 only. Steps 1 to 11 need no Crew.

Run every command from the repository root in PowerShell, unless a step says otherwise. Use `pnpm`, never `npx`.

| Service | Address | Settings file |
|---|---|---|
| Registry | http://localhost:8787 | `apps/registry/.env` |
| Relay | http://localhost:8788 | `apps/relay/.env` |
| Wallet | http://localhost:5173 | `apps/wallet/.env.local` |
| Guard | hook command run by Crew | `%USERPROFILE%\.trick-or-trust\guard.env` |

### The three DIDs

Three different `did:jwk:...` values appear in this guide. Do not mix them up.

| DID | What it identifies | Where it is shown | Where to copy it |
|---|---|---|---|
| Owner DID | You, the human. It is the key of your Wallet. | Wallet, **Identity** screen (step 6) | Into `--owner` of `agent.js bind` (step 9) |
| Agent DID | Your bot. It is the key made by `agent.js init`. | `node packages\guard\dist\bin\agent.js init` prints `Agent_Did:` (step 9); `status` also shows it | Nowhere by hand. It travels inside the Bind_Text that you paste into the Wallet (step 9) |
| Registry issuer DID | The Registry, which signs person credentials. | `node scripts/gen-registry-key.mjs` prints `VITE_REGISTRY_DID=` (step 2); http://localhost:8787/registry-key shows the same value | Into `VITE_REGISTRY_DID` in `apps\wallet\.env.local` (step 4) |

The Doctor compares the Registry issuer DID in `apps\wallet\.env.local` with the key in `apps\registry\.env` and fails if they differ.

The three files in the repository are ignored by git (`.env`, `.env.*` and `guard.env`). The `*.example` files next to them are the templates. The Guard refuses a `guard.env` that sits inside a Git work tree, so that file lives in your user folder.

## 1. Install and build

```powershell
pnpm install
pnpm --filter "@trick-or-trust/registry..." --filter "@trick-or-trust/relay..." --filter "@trick-or-trust/guard..." build
```

The Wallet imports the built Guard wire code (`@trick-or-trust/guard/wire`), so the Guard must be built before the Wallet starts. Rebuild after you change code in `packages/` or `apps/registry` or `apps/relay`.

Do not run a plain `pnpm -r build` once the `.env` files from step 4 exist. The Wallet production build rejects `http://localhost` hosts and fails. To build everything except the Wallet, use:

```powershell
pnpm -r --filter "!@trick-or-trust/wallet" build
```

The Wallet runs with `vite` (step 5), not from a production build.

Run `pnpm ttt-doctor`. The tools and build checks should now be `OK`.

## 2. Create the Registry key

```powershell
node scripts/gen-registry-key.mjs
```

It prints two lines to the screen and writes no file:

```
REGISTRY_KEY='{"kty":"EC","crv":"P-256",...,"d":"..."}'
VITE_REGISTRY_DID=did:jwk:...
```

Keep this window open until step 3 and step 4 are done. `REGISTRY_KEY` is a private key. Do not commit it, paste it into chat or redirect the output into a file inside the repository.

Run `pnpm ttt-doctor`. Nothing is written yet, so the Registry checks still fail until step 4.

## 3. Create the GitHub OAuth app

1. GitHub, Settings, Developer settings, OAuth Apps, New OAuth App.
2. Homepage URL: `http://localhost:8787`.
3. Authorization callback URL: `http://localhost:8787/auth/github/callback`.
4. Register it. Copy the Client ID, then generate and copy a client secret.

More detail is in [apps/registry/README.md](../apps/registry/README.md).

Run `pnpm ttt-doctor`. The `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` checks pass once step 4 puts the values in `apps\registry\.env`.

## 4. Write the settings files

```powershell
Copy-Item apps\registry\.env.example apps\registry\.env
Copy-Item apps\relay\.env.example apps\relay\.env
Copy-Item apps\wallet\.env.example apps\wallet\.env.local
```

Edit them in a text editor:

- `apps\registry\.env`: paste the `REGISTRY_KEY=...` line from step 2 in place of the empty `REGISTRY_KEY=`, and fill in `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. Keep the single quotes around the key.
- `apps\wallet\.env.local`: set `VITE_REGISTRY_DID=` to the `did:jwk:...` value from step 2. The Registry address and `VITE_DEMO_HOSTS=http://localhost:8788` (the Relay) are already filled in.
- `apps\registry\.env`: also keeps `REGISTRY_ALLOWED_ORIGINS=http://localhost:5173`, which lets the Wallet call the Registry from the browser. Leave it as is.
- `apps\relay\.env`: no change. It allows CORS from `http://localhost:5173`, which is the Wallet.

The Wallet reads its settings when Vite starts. After any change to `.env.local`, stop and restart the Wallet.

Run `pnpm ttt-doctor`. The Registry, Wallet and Relay settings checks should now be `OK`, including the check that `VITE_REGISTRY_DID` matches `REGISTRY_KEY`.

## 5. Start the services

Open three PowerShell windows at the repository root.

Registry:

```powershell
pnpm --filter @trick-or-trust/registry exec node --env-file=.env dist/server.js
```

Expected: `Registry listening on port 8787`. If it prints `Invalid or missing configuration: <NAME>`, fix that variable in `apps\registry\.env`.

Relay:

```powershell
pnpm --filter @trick-or-trust/relay exec node --env-file=.env dist/server.js
```

Wallet (development server, which allows `http://localhost` hosts):

```powershell
pnpm --filter @trick-or-trust/wallet exec vite --port 5173 --strictPort
```

`--strictPort` makes Vite fail instead of moving to another port, because the Relay allows only `http://localhost:5173`.

Check the Registry key: open http://localhost:8787/registry-key. Its `did` must equal `VITE_REGISTRY_DID`.

Registry and Relay keep everything in memory. A restart drops pending sessions and challenges, which is safe: you simply start that step again.

Run `pnpm ttt-doctor --online` in a fourth window. The Registry, Relay and Wallet checks should be `OK`. The Telegram check passes only after step 10.

## 6. Create the owner key in the Wallet

1. Open http://localhost:5173 in Chrome or Edge.
2. Press **Create my key** and approve the Windows Hello prompt. The Wallet registers a passkey and creates your owner key.
3. Open **Identity**. It shows your Owner DID (`did:jwk:...`). Keep this tab handy.

On Microsoft Edge the first use asks you to create a Microsoft Password Manager PIN, and then asks for a second passkey confirmation (PRF) before the owner key is ready. Approve both prompts.

Run `pnpm ttt-doctor`. The Wallet itself is not checked by the Doctor, so no result changes here.

## 7. Allow the hosts

The Wallet talks only to hosts you list. In **Settings**, under **Allowed hosts**, add each of these with **Add host**:

- `http://localhost:8787` (Registry)
- `http://localhost:8788` (Relay)

Run `pnpm ttt-doctor`. The Doctor does not read the browser's allowed hosts, so no result changes here.

## 8. Get the person credential

1. Open http://localhost:8787 and press **Sign in with GitHub**. Approve the app.
2. The Registry shows a QR code and an **Offer link** (`openid-credential-offer://...`). Copy the offer link text. The offer lasts 5 minutes; **Get a new offer** makes another.
3. In the Wallet open http://localhost:5173/#/scan. Camera access can be denied; paste the offer link into the field and press **Open the offer**.
4. Review the offer and press **Get my credential**. Expected: "Treat received! Your credential is saved."

**Identity** now says "Your person credential is ready."

Run `pnpm ttt-doctor`. The credential lives in the Wallet, so no result changes here.

## 9. Create the agent key and bind it (`ttt-agent`)

Step 1 built the agent CLI to `packages\guard\dist\bin\agent.js`.

```powershell
node packages\guard\dist\bin\agent.js init
```

It creates the agent key under `%USERPROFILE%\.trick-or-trust\agent` and prints `Agent_Did: did:jwk:...`. It refuses a folder inside a Git work tree. Windows cannot restrict the key file to your user from Node, so keep that folder private. Running `init` again leaves the existing key untouched.

Now protect the key. Do this after `init` and before the first Guard run (step 11), because the Guard's checks expect a protected key store:

```powershell
node packages\guard\dist\bin\agent.js protect
```

On Windows, `protect` restricts the agent folder to your user with `icacls` and encrypts the private key with Windows DPAPI, so only your Windows account can read it. It makes the change in place and can be run again safely. On other systems the `0600`/`0700` file modes stay in use.

Check it:

```powershell
node packages\guard\dist\bin\agent.js status
```

Expected: a `protection: strong` line. `weak` or `mode-only` means a protection step did not apply. `status` prints a remedy line for each failed condition. Fix those and run `protect` again.

Start the binding. Replace the DID with the Owner DID from the Wallet **Identity** screen, not the Agent DID or the Registry issuer DID (the `--owner` pin is optional but recommended):

```powershell
node packages\guard\dist\bin\agent.js bind --relay http://localhost:8788 --owner did:jwk:PASTE_YOUR_OWNER_DID
```

`bind` works with the protected key you created with `protect`. It decrypts the key through Windows DPAPI the same way `status` does, so no extra flag is needed. If the key file exists but cannot be decrypted (protected for another Windows user, or damaged), `bind` says so and tells you not to run `init`, because `init` would replace the key. If there is no key file, it tells you to run `init` first.

`--owner` needs your full Owner DID (`did:jwk:...`), not the short fingerprint. If you pass a fingerprint such as `C616-3C8C-EBF1-E354`, `bind` stops before it contacts the Relay and prints: "This looks like a fingerprint. --owner needs your full DID: in the Wallet, open Identity and press Copy." Any other invalid value still gets the invalid-DID message.

The command prints a QR code, then the line "Cannot scan? Copy the one line below and paste it into the Wallet." and waits up to 5 minutes. Below that line it prints the Bind_Text: one line with no spaces that starts with `trickortrust://bind?v=1&did=...&relay=...&id=...`, followed by `Agent fingerprint: XXXX-XXXX-XXXX-XXXX`. The QR code and the text are both on your PC, so use the text. Copy the whole Bind_Text line.

The Wallet needs a valid person credential from step 8 before it will create a binding. Without one it shows "You need a valid person credential before you can create a binding." Get a credential first, then continue.

1. In the Wallet open **Agents** and press **Bind a new agent**. (You can also open http://localhost:5173/#/scan directly.)
2. On the Scan screen paste the Bind_Text line into the field and press **Open the offer**. The Wallet recognises the `trickortrust://bind?` start, opens the binding screen and fills **Agent binding QR text** for you. If the text is damaged, the Wallet shows "This QR code is not valid" and stays on Scan. Pasting the text straight into **Agent binding QR text** on http://localhost:5173/#/bind still works.
3. Check the review. It shows **Agent fingerprint** and **Owner fingerprint** on separate lines. The agent fingerprint must match the `Agent fingerprint:` line in the terminal. If it does not, stop: someone swapped the text. Also check the 30-day lifetime, then press **Bind** and approve with Windows Hello.
4. Expected in the Wallet: "Treat delivered! The binding reached the Relay." Expected in the terminal: `Binding stored. The agent is bound to its Owner until <date>.`

Without `--owner`, the terminal asks you to compare fingerprints and type `y`.

Check it:

```powershell
node packages\guard\dist\bin\agent.js status
```

Expected: `Binding status: valid`.

Run `pnpm ttt-doctor`. The agent key, protection level and binding checks should be `OK`.

A binding lasts 30 days. When 7 days or fewer remain (or the binding has already expired but is still reported as valid), the Doctor's `agent.binding.expiry` check (a warning check, separate from the required `agent.binding`) shows `WARN` with the fix `Run "ttt-agent bind" again.` The WARN does not change the exit code (it stays 0). Run the `bind` step again to renew the binding.

## 10. Create the Telegram bot and `guard.env`

1. In Telegram, talk to `@BotFather`, send `/newbot` and follow the prompts. Copy the bot token.
2. Create the Guard settings outside the repository, and paste the bot token into `TTT_TELEGRAM_BOT_TOKEN`:

   ```powershell
   New-Item -ItemType Directory -Force "$env:USERPROFILE\.trick-or-trust" | Out-Null
   Copy-Item packages\guard\guard.env.example "$env:USERPROFILE\.trick-or-trust\guard.env"
   notepad "$env:USERPROFILE\.trick-or-trust\guard.env"
   ```
3. **Send your bot a new message** (any text) from your Telegram account, right now. A bot cannot message you first, and `getUpdates` only lists recent messages, so an old message can give an old or empty chat id.
4. Read your chat id. This command reads the token from `guard.env` into a variable, so you never type it and it is never in the command line:

   ```powershell
   $line = Get-Content "$env:USERPROFILE\.trick-or-trust\guard.env" | Where-Object { $_ -match '^TTT_TELEGRAM_BOT_TOKEN=' } | Select-Object -First 1
   $token = ($line -split '=', 2)[1].Trim().Trim('"').Trim("'")
   (Invoke-RestMethod "https://api.telegram.org/bot$token/getUpdates").result.message.chat.id | Select-Object -Last 1
   Remove-Variable token, line
   ```

   The number printed is `TTT_TELEGRAM_CHAT_ID`. If nothing prints, send the bot another message and run it again. Do not paste the output of a failed call into chat, because an error can echo the URL.
5. In `guard.env` set:
   - `TTT_TELEGRAM_BOT_TOKEN` and `TTT_TELEGRAM_CHAT_ID` from the steps above.
   - `TTT_WORKSPACE_ROOT` to the absolute path of this repository, for example `D:\proyectos2026\kiroween\trick-or-trust`. It must exist.
   - Leave `TTT_RELAY_ORIGIN=http://localhost:8788`, `TTT_WALLET_URL=http://localhost:5173` and `TTT_GUARD_DEV=1`. `TTT_GUARD_DEV=1` is what lets the Guard use an `http://localhost` Relay. Without it the Guard denies and says the Relay must use https.

The file holds the bot token. Do not commit it or share it. One `NAME=value` per line; any other line makes the Guard deny.

Run `pnpm ttt-doctor` (and `pnpm ttt-doctor --online` to test the bot token). All Guard settings checks should be `OK`.

## 11. Test the approval without Crew

This runs the Guard exactly as a hook would. `--assume-sensitive` treats every call as sensitive.

### 11a. Approve once

```powershell
'{"tool_name":"echo hello","tool_input":{"command":"echo hello"}}' | node packages\guard\dist\bin\guard.js --assume-sensitive
$LASTEXITCODE
```

1. Telegram shows one plain-text message: `🔔 Your agent is waiting for your signature (about 240 s): echo hello`. The time is the real time left, rounded down to 10 s (a whole number of minutes reads "about 4 min", so the number can differ from this example). Then the approval link `http://localhost:5173/#/approve?...` on the next line. The full command is shown, with no length cut.
2. Click the link on this PC (Telegram Desktop or Telegram Web opens the browser). A link opened on a phone cannot reach `localhost`.
3. The Wallet opens the approval screen directly, with the request, a countdown, and **Approve** and **Deny** buttons. There is no extra Approvals list step.
4. Press **Approve** and confirm with Windows Hello. Expected: "✅ Approved. Your agent can go on." The only button left is **Close**.
5. The Guard exits and `$LASTEXITCODE` is `0`: the call is allowed.

If a delivery to the Relay fails (network error, timeout or a server error) before the request expires, the screen says it was not delivered and shows **Retry**. Retry resends the same signed answer without asking for the passkey again.

#### Deny

Run the 11a command again and press **Deny** in the Wallet. Under the button the Wallet says "Confirm with your passkey so nobody else can say no for you.", so Deny also asks for Windows Hello. Expected: "🚫 Declined. Your agent was told not to retry." The Guard exits with `$LASTEXITCODE` `2`. If you cancel the passkey prompt, the Wallet says it declined on this device but the agent was not told, and the request is not approved.

#### Long commands and hidden characters

The Wallet never asks you to approve text you cannot see.

- A very long command shows its start and its end, joined by ` … `, and the warning "⚠️ Long command: part of it is hidden. Only approve if you expected this."
- Hidden characters (for example zero-width characters or text-direction controls, the Trojan Source trick) are shown as visible `<U+XXXX>` codes, with the warning "⚠️ Hidden characters were made visible in this command. Only approve if you expected this."
- When either warning shows, **Approve** stays disabled until you tick "I understand part of this command is hidden or changed, and I still want to approve it." Each new request starts unticked. **Deny** is always available.

To see it, send a long command, for example:

```powershell
$long = 'echo ' + ('a' * 400)
(@{ tool_name = 'echo long'; tool_input = @{ command = $long } } | ConvertTo-Json -Compress) | node packages\guard\dist\bin\guard.js --assume-sensitive
```

### 11b. Let a second request expire

Run the same command again, and this time do nothing with the Telegram link.

```powershell
'{"tool_name":"echo hello again","tool_input":{"command":"echo hello again"}}' | node packages\guard\dist\bin\guard.js --assume-sensitive
$LASTEXITCODE
```

After about 280 seconds the Guard stops waiting. Expected: `Denied: the owner did not answer in time, so no ghost let this action through. Ask again.` and `$LASTEXITCODE` is `2`.

Then open the link from that second Telegram message. Expected in the Wallet: "⏰ This request expired or was already answered. If it was you, ask your agent to try again." The Relay answers the same way for an expired, an answered and an unknown request, so the message does not say which one applies, and there is no Retry. If you open a request while it is still live and let the countdown run out on screen, the Wallet shows "Too slow, ghost! This request expired and was not approved." and hides Approve and Deny. A challenge is single use and time limited, so a late or repeated approval cannot be replayed. Opening the link of the request you already approved in 11a gives the same "expired or was already answered" message.

Other denials to try, each with exit code `2`:

- Stop the Relay and run the command: the Guard denies because it cannot reach the Relay (fail closed).
- Move `%USERPROFILE%\.trick-or-trust\agent\binding.json` aside: "this agent is not bound to an owner yet". Move it back afterwards.

The Guard log is `%USERPROFILE%\.trick-or-trust\agent\guard.log` unless you set `TTT_GUARD_LOG`.

Run `pnpm ttt-doctor`. The last-decisions section now lists the most recent Guard decisions (time, allow or deny, tool name).

## 12. Connect Kiro Crew

### 12a. hooks.json with `GUARD_ROOT`

> **After every change to `hooks.json`, quit Crew from the tray and start it again.** Quit Crew completely before you write `hooks.json`. Crew keeps its hooks in memory and writes them back to `%USERPROFILE%\.kiro\crew\hooks.json` when it exits, so a file you edit while Crew runs is silently overwritten. Closing the Crew window does not stop the gateway: it keeps running in the background with the old hooks. Do this in order:
>
> 1. Quit Crew from the tray icon (right-click, **Quit**).
> 2. Confirm no Crew process is running (for example, `Get-Process | Where-Object { $_.ProcessName -match 'crew' }` returns nothing, and the tray icon is gone).
> 3. Write `hooks.json` (below).
> 4. Start Crew.
>
> Or leave the file alone and add the hooks from the Crew Hooks page instead.

`packages\guard\hooks\crew-hooks.json` has three PreToolUse hooks (shell, file writes and Trick or Trust MCP tools). Each runs `node "{{GUARD_ROOT}}/packages/guard/dist/bin/guard.js" --assume-sensitive`. `{{GUARD_ROOT}}` is a placeholder for the absolute path of this checkout, written with forward slashes.

If `%USERPROFILE%\.kiro\crew\hooks.json` already exists, merge the three hooks into it by hand instead of running the next command. Otherwise:

```powershell
$guardRoot = (Get-Location).Path -replace '\\', '/'
$dest = "$env:USERPROFILE\.kiro\crew"
New-Item -ItemType Directory -Force $dest | Out-Null
$json = (Get-Content packages\guard\hooks\crew-hooks.json -Raw).Replace('{{GUARD_ROOT}}', $guardRoot)
[System.IO.File]::WriteAllText("$dest\hooks.json", $json, (New-Object System.Text.UTF8Encoding($false)))
Select-String -Path "$dest\hooks.json" -Pattern 'command'
```

Each `command` line must read like `node "D:/proyectos2026/kiroween/trick-or-trust/packages/guard/dist/bin/guard.js" --assume-sensitive`, with no `{{` left. Keep it a plain `node` command. Crew's shell deny list rejects `&`, `|`, `;`, `<`, `>`, `^`, `%`, backticks, `$(` and a leading `NAME=value`.

Do not add secrets to `hooks.json`. Crew runs hooks with a short list of environment variables, so the Guard reads the `TTT_*` settings from `guard.env`, which is why step 10 matters. You can also import the file on the Crew Hooks page.

Use the Hooks page or `~/.kiro/crew/hooks.json` only. Hooks defined in an agent spec or `agent.kiro_hooks` fail open (a crash lets the tool run).

### 12b. Agent and approval mode

1. Copy `packages\guard\agents\trick-or-trust.json` to your Crew agents directory and run the bot with that agent. It pre-approves only `fs_read`, `grep` and `glob`. Replace `{{TTT_MCP_SERVER_PATH}}` with your MCP server script, or remove the `trick-or-trust` MCP entry if you have none.
2. Set the Crew approval mode to `auto` on your channel. Crew's own prompt goes to the chat a thief would control; your Wallet signature is the real approval.
3. Restart the Crew gateway so it loads the hooks: quit Crew from the tray and start it again.

Run `pnpm ttt-doctor`. The hooks checks should be `OK`. A `WARN` saying Crew may still use old hooks means Crew was not quit from the tray and started again after the last `hooks.json` change.

### 12c. Test from the chat

Ask the bot, from your Telegram chat, to run a shell command, for example "run `echo hello` in the terminal".

1. Crew reaches the permission gate and runs the Guard hook. The bot waits.
2. The "Trick or treat?" message arrives with the approval link. Open it on this PC, approve, and the bot runs the command.
3. Ask again and let it expire (about 280 seconds). The bot reports a denial and the command does not run.

Crew stops a hook at 300 seconds. The Guard answers by 290 seconds, so you get a clear denial rather than a killed process.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Registry exits with `Invalid or missing configuration: NAME` | That variable is empty or malformed in `apps\registry\.env`. |
| GitHub says `redirect_uri` mismatch | The callback URL in the OAuth app is not exactly `http://localhost:8787/auth/github/callback`. |
| Wallet says credentials are switched off | `VITE_REGISTRY_DID` or `VITE_REGISTRY_ORIGIN` is missing or invalid. Fix `.env.local` and restart Vite. |
| Wallet says the issuer is not in your allowed hosts | Step 7 was skipped for `http://localhost:8787`. |
| Wallet says "Host not allowed" on approve or bind | `http://localhost:8788` is not in Allowed hosts, or `VITE_DEMO_HOSTS` does not list it. |
| Browser console shows a CORS error for the Relay | The Wallet is not on `http://localhost:5173`. Check `RELAY_ALLOWED_ORIGINS` and use `--strictPort`. |
| Wallet says it could not reach the Registry, and the browser console shows a CORS error | `REGISTRY_ALLOWED_ORIGINS` in `apps\registry\.env` does not list `http://localhost:5173` exactly. Fix it and restart the Registry. |
| Credential fails checks | `VITE_REGISTRY_DID` does not match the key the Registry runs with. Compare with `/registry-key`. |
| Guard denies: settings missing or invalid | A required `TTT_*` variable is empty in `guard.env`, or `TTT_GUARD_DEV=1` is missing for a localhost Relay. |
| Guard denies: settings file inside a Git project | `guard.env` is under a folder with `.git`. Keep it in `%USERPROFILE%\.trick-or-trust`. |
| Guard denies: could not notify on Telegram | Wrong bot token or chat id, or you never sent your bot a message. |
| Guard denies: not bound | Run `ttt-agent status`. Bind again if the binding is missing or expired. |
| Hooks did not change after you edited `hooks.json` | Crew was still running, so it kept the old hooks in memory and overwrote your edit on exit. Quit it from the tray icon, confirm no Crew process is left, redo step 12a and start Crew again. |
| Crew runs the command with no prompt | The hook is not loaded: check `%USERPROFILE%\.kiro\crew\hooks.json`, then restart the Crew gateway. A pre-approved tool in the agent's `allowedTools` also skips the Guard. |

## Reset

Stop the services, then:

- Registry and Relay: nothing to clean, state is in memory.
- Wallet: in **Settings**, use the option that deletes your key, credentials and bindings, then clear site data for `localhost:5173` if you also want a new passkey.
- Agent: delete `%USERPROFILE%\.trick-or-trust\agent` to create a new agent key.
- New Registry key: run `scripts/gen-registry-key.mjs` again, update `apps\registry\.env` and `apps\wallet\.env.local`, and get a new credential.
