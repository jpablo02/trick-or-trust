# Install the agent

This guide connects a Kiro agent to your Wallet, one step at a time. For each step it gives the exact command, what you should see, and what to do if it fails.

We tested it from a fresh clone on 3 December 2026. The setup was Windows 11, Kiro Crew 0.14.1 and an Android phone, against the public services.

> **Tip:** you can open this repository in Kiro and ask it to walk you through this guide one step at a time.

## Before you start

**On your phone:** the Wallet from step 1 of the README, with your key and your person credential. Push approvals were tested on Android only.

**On your PC (Windows 11):** Node 22 or newer, pnpm, git and Kiro Crew. We used Node 24.11, pnpm 12.21 and git 2.36.

**Telegram:** best on the same phone as the Wallet (step 8 explains why).

Run these in PowerShell to check:

```
node -v
pnpm -v
git --version
```

**You should see** `v22` or higher, then a pnpm version, then a git version.

**If it fails:**
- A command is not found. Install it from [nodejs.org](https://nodejs.org), [pnpm.io/installation](https://pnpm.io/installation), [git-scm.com](https://git-scm.com) or [kiro.dev](https://kiro.dev), then open a new PowerShell window.
- PowerShell says `running scripts is disabled on this system`. Run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once, then open a new PowerShell window.

Run every command below in PowerShell, inside the repository folder, unless a step says otherwise.

## 1. Get the code and build it

```
git clone https://github.com/jpablo02/trick-or-trust.git
cd trick-or-trust
pnpm install
pnpm build
```

**You should see** `apps/wallet build: Done` near the end. This Vite warning is normal: `(!) Some chunks are larger than 500 kB after minification`.

Do not run `pnpm ttt-doctor` yet. It has its place in step 9.

## 2. Create a Telegram bot

Approvals reach your phone as a push notification first. Telegram is the fallback and keeps the history. Today the Guard's settings require a bot.

1. In Telegram, open **@BotFather** and send `/newbot`. Choose a name, then a username that ends in `bot`.
2. BotFather replies with a token like `123456789:AA...`. **Tap the token to copy it exactly.** Copying by hand can add a space.
3. Open your new bot (the link is in BotFather's message) and send it any message, for example `hi`. It must be the new bot, not BotFather.
4. In a browser, open this address, with your token in place of `<TOKEN>` (keep the word `bot` in front of it):
   ```
   https://api.telegram.org/bot<TOKEN>/getUpdates
   ```
   Look for `"chat":{"id":123456789`. That number is your **chat id**.

**If it fails:**
- `"result":[]` means the bot has no message yet. Send it another message and reload the page.
- `"ok":false` or `Unauthorized` means the token is wrong. Copy it again from BotFather.

Keep the token private: anyone who has it can send messages as your bot.

## 3. Write `guard.env`

```
New-Item -ItemType Directory -Force $HOME\.trick-or-trust
New-Item -ItemType File $HOME\.trick-or-trust\guard.env
notepad $HOME\.trick-or-trust\guard.env
```

Paste the lines below into Notepad. Replace each `<...>`, brackets included, then save.

```
TTT_RELAY_ORIGIN=https://relay.pablodrum.xyz
TTT_WALLET_URL=https://trickortrust.pablodrum.xyz
TTT_TELEGRAM_BOT_TOKEN=<your bot token>
TTT_TELEGRAM_CHAT_ID=<your chat id>
TTT_WORKSPACE_ROOT=<full path of this repository, for example C:\dev\trick-or-trust>
TTT_REVOCATIONS_URL=https://registry.pablodrum.xyz
TTT_REGISTRY_DID=did:jwk:eyJjcnYiOiJQLTI1NiIsImt0eSI6IkVDIiwieCI6IlFKanY1Z240RllJZTdEZl9FdUcwcEpVekhTNlR5UzZGTU54Y1Y3czZuanMiLCJ5IjoiNkMwREFmbF9UZlFYYmo0Q3ROM1RmRWExR0FNYW92MTJ1WTVWZE5IR1JtayJ9
```

- To get the full path of the repository, run `(Get-Location).Path`.
- Copy `TTT_REGISTRY_DID` exactly as written. It is the key of the public Registry. Do not take values from the example files in the repository: they are for running your own services.
- The file must stay outside the repository. The Guard refuses a `guard.env` inside a Git work tree.

## 4. Create the agent's key

```
node packages/guard/dist/bin/agent.js init
```

**You should see** `Your agent has a fresh key. Agent_Did: did:jwk:...`. On Windows the key is already encrypted for your Windows user.

Running it again is safe: it says `Your agent already has a key, left untouched`.

## 5. Create the payment key and get test USDC

```
node packages/pay/dist/bin/ttt-pay.js keygen
```

**You should see** `Payment key created. Payer_Address: 0x...`. The key itself is never printed.

Now fund that address with test USDC. No ETH is needed.

1. Open [faucet.circle.com](https://faucet.circle.com), choose **USDC** and **Base Sepolia**, and paste the address.
2. To check that the USDC arrived, open `https://base-sepolia.blockscout.com/address/<your address>` and look at the token transfers.

In our test the faucet took **more than 10 minutes**. If nothing has arrived after about 15 minutes, request again.

You can go on with step 6 while you wait. Only payments need the funds.

## 6. Connect the agent to your Wallet

This step uses one QR code and one fingerprint. It binds the agent to you, signs its spending limits for the demo shop, and turns on push alerts.

**On the phone:** open the Wallet. If it says `A new version of the Wallet is ready.`, tap **Update now**. Then go to **Scan**.

**On the PC:**

```
node packages/pay/dist/bin/ttt-pay.js connect --counterparty https://library.pablodrum.xyz
```

**You should see** a QR code, then `Agent fingerprint: XXXX-XXXX-XXXX-XXXX`, then `Waiting for the Owner to connect the agent (up to 5 minutes)...`.

**On the phone:**

1. Scan the QR code from the Wallet's **Scan** screen.
2. The Wallet asks "Who's knocking at your door?". Check that its agent fingerprint matches the one in your terminal.
3. Tap **Turn on alerts** and allow notifications.
4. Tap **Connect · up to 0.1 USDC a day** and confirm with your fingerprint. The default limits are 0.02 USDC per payment and 0.1 USDC per day, for 90 days, only at the Library. Tap **Edit** to change them.
5. The Wallet shows **Compare fingerprints** with your Owner fingerprint. The terminal shows `Owner fingerprint: ...` and asks `Does this fingerprint match the one in your Wallet? Type y to confirm:`. If both match, type `y` and press Enter.
6. The terminal says `Connected! Now tap All set in your Wallet.` and `Alerts on: approval requests go to your Wallet.` Tap **All set**.

**If it fails:**
- `Error: the connect offers could not be posted to the Relay.` usually means the PC could not reach the Relay within 5 seconds. Check your internet connection and run the command again. On a slow network we needed more than one try.
- `Error: the settings cannot be used (...)` means a value in `guard.env` is wrong. Check step 3: every `<...>` must be replaced.
- `Error: connecting timed out. No binding was stored.` means more than 5 minutes passed. Run the command again and scan the new QR code.
- The Wallet says **Host not allowed**. Your Wallet is an older version. Close it completely and open it again, tap **Update now** when it offers the new version, then scan again.
- The Wallet says **Get your verified name first**. Finish step 1 of the README (the person credential), then run the command again.
- The fingerprint prompt closed before you confirmed. The Wallet says nothing was signed. Tap **Connect** again while the terminal is still waiting.
- The terminal says `Alerts will go to Telegram.` That means alerts were not turned on. Approvals still reach you on Telegram. To get push alerts, run the command again and tap **Turn on alerts**.

## 7. Plug the Guard and `ttt-pay` into Kiro Crew

1. **Quit Crew completely:** open the tray icon next to the clock and choose **Quit**. Closing the window is not enough. Crew may install an update while it quits. Let it finish.
2. **Write the Guard hooks.** In PowerShell, inside the repository:
   ```
   $root = (Get-Location).Path.Replace('\', '/')
   $hooks = "$HOME\.kiro\crew\hooks.json"
   if ((Test-Path $hooks) -and -not (Test-Path "$hooks.bak")) { Copy-Item $hooks "$hooks.bak" }
   New-Item -ItemType Directory -Force (Split-Path $hooks) | Out-Null
   [IO.File]::WriteAllText($hooks, (Get-Content packages/guard/hooks/crew-hooks.json -Raw).Replace('{{GUARD_ROOT}}', $root))
   ```
   This writes the 6 Guard hooks, pointing at your repository. If you already had a `hooks.json`, it is replaced, and the first run keeps a copy as `hooks.json.bak`. Copy any hooks of your own back from that file.
3. **Register `ttt-pay`.** In PowerShell, inside the repository:
   ```
   $root = (Get-Location).Path.Replace('\', '/')
   $mcp = "$HOME\.kiro\settings\mcp.json"
   if (Test-Path $mcp) { if (-not (Test-Path "$mcp.bak")) { Copy-Item $mcp "$mcp.bak" }; $cfg = Get-Content $mcp -Raw | ConvertFrom-Json } else { New-Item -ItemType Directory -Force (Split-Path $mcp) | Out-Null; $cfg = [pscustomobject]@{} }
   if ($null -eq $cfg.mcpServers) { $cfg | Add-Member -NotePropertyName mcpServers -NotePropertyValue ([pscustomobject]@{}) }
   $cfg.mcpServers | Add-Member -NotePropertyName 'ttt-pay' -NotePropertyValue ([pscustomobject]@{ command = 'node'; args = @("$root/packages/pay/dist/bin/ttt-pay.js", 'serve') }) -Force
   [IO.File]::WriteAllText($mcp, ($cfg | ConvertTo-Json -Depth 20))
   ```
   This adds the `ttt-pay` server and keeps any other servers you have. Keep the name `ttt-pay`: a name that contains `trick-or-trust` would make the Guard ask for your fingerprint on every payment.
4. **Open Crew again.** If it asks you to sign in, sign in.

Using the Kiro IDE or the Kiro CLI instead? See [packages/guard/hooks/README.md](../packages/guard/hooks/README.md). This guide was tested with Crew only.

## 8. Try it

Open a new Crew session and send these prompts one at a time.

1. **A sensitive command:**
   ```
   Run this command in the terminal: echo hello-guard
   ```
   A push notification reaches your phone. Tap it, check the command, and tap **Approve** with your fingerprint. Crew then shows `hello-guard`. If you tap **Deny** instead, the agent is told not to retry.

2. **A payment inside your limits** (0.01 USDC):
   ```
   Use the ttt-pay pay_x402 tool to read https://library.pablodrum.xyz/library/lab-notes/the-relay-is-not-trusted and tell me what it is about.
   ```
   The agent pays by itself and your phone is not asked. Your balance drops by 0.01, and the purchase appears in the Library's public ledger at [library.pablodrum.xyz](https://library.pablodrum.xyz).

3. **A payment above your limit** (the whole notebook, 0.03 USDC):
   ```
   Use the ttt-pay pay_x402 tool to read https://library.pablodrum.xyz/library/lab-notes and give me a short summary.
   ```
   A push notification asks for your approval. Approve with your fingerprint, and the agent pays once and reads the notebook. Your limits do not change.

**Good to know:**
- **Answer in time.** A command waits a little under 5 minutes for you. A Library purchase waits less: about 160 seconds in our test. After a **Deny**, or when the time runs out, the same request is refused for the next 10 minutes. Wait, or ask for something else.
- **Push first, Telegram as fallback.** If the push cannot be sent, the approval link comes on Telegram. Open it on the phone that has the Wallet, because the link opens the Wallet. If nothing arrives at all, check that the phone has internet.
- **If Telegram says** `Wallet alerts stopped. Run ttt-pay connect again to turn them back on.`, do step 6 again.
- In Crew, the Guard asks for your fingerprint on every command the agent runs and every file it writes. Reading files does not ask.
- Crew may write amounts in base units: `10000` means 0.01 USDC.

## 9. Check your setup

```
node packages/guard/dist/bin/agent.js status
pnpm ttt-doctor
```

**`status` should show** `protection: strong` and `Binding status: valid`. If it shows a `Fix:` line, do what it says. Its `ttt-agent protect` means `node packages/guard/dist/bin/agent.js protect`.

**The Doctor** checks `guard.env`, the agent key, the binding, the Crew hooks and the payment key. Those checks should be OK.

With the public services, the Doctor also shows FAIL lines about the local Registry, Wallet or Relay `.env` files. Those checks are for people who run every service on their own PC (see [docs/local-e2e.md](local-e2e.md)), so you can ignore them. In our test run, all 11 FAIL lines were of that kind.

## Undo

- **Crew:** put back `hooks.json.bak` and `mcp.json.bak` if step 7 made them. Otherwise, delete the six "Trick or Trust Guard" hooks on Crew's Hooks page and remove `ttt-pay` from `~/.kiro/settings/mcp.json`.
- **Your PC:** delete `%USERPROFILE%\.trick-or-trust`. It holds `guard.env`, the agent key and the payment key, with any test USDC left on it.
- **Your phone:** take back the agent's access in the Wallet.
- **Telegram:** delete the bot with @BotFather (`/deletebot`).
