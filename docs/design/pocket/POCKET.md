# Agent pocket, budget and request announcement: visual reference

Visual reference only. The code is written in the Wallet. Same tokens, fonts and card style as Home. Phone width 390 px. When "reduce motion" is on there is no animation. Keep every existing test id; when a visible text changes on purpose, update that test and list it.

## What this is

The agent pays from its own payment address (the `payer` of its mandate). That address holds test USDC, so the Owner can see what the agent has and what it spent. Everything is read from the public chain. No new Relay endpoint, no change to the agent, no new signed data.

## Data source (verified on 2 Dec 2026)

Blockscout API v2 for Base Sepolia. It answers with CORS open to any origin, so the Wallet can call it from the browser.

- Balance: `GET https://base-sepolia.blockscout.com/api/v2/addresses/<payer>/token-balances`. Pick the item whose token address is the test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`. `value` is in base units with 6 decimals (`19848000` is 19.848 USDC).
- Transfers: `GET https://base-sepolia.blockscout.com/api/v2/addresses/<payer>/token-transfers?type=ERC-20&token=0x036CbD53842c5426634e7929541eC2318f3dCF7e`. Each item has `timestamp` (ISO), `from.hash`, `to.hash`, `total.value` (base units) and `transaction_hash`. Keep only the transfers whose `from` is the payer.
- The payer address is already in the stored mandate. Do not ask the Owner for it.
- Add `https://base-sepolia.blockscout.com` to the built-in allowed hosts and to the CSP `connect-src`, the same way the Registry and the Relay are built in.
- Be polite to the public API: read on opening Home and Agents, then at most once every 60 seconds while the screen is visible, and once after a request is approved. If a read fails, show "—" and keep the last good value. Never show an error banner for it.

## Home (`BudgetHome` in the design)

Home keeps everything it has today (the Ghost, the wordmark, the slogan, the status card). Changes:

- Add one large card, **"YOUR AGENT'S POCKET"**, with a small tag `x402 · TEST USDC`.
  - The balance very large (about 62 px), with "USDC" smaller beside it, 2 decimals.
  - Row "Budget today" with `<spent> of <daily max> USDC` in mono, spent in the accent color.
  - A thick progress bar (10 px). Accent color; it turns red from 90 percent.
  - Row: "Up to <per payment> per payment" on the left, a green dot and "Agent <short fingerprint>" on the right.
- **Spent today** is the sum of the payer's outgoing transfers in the last 24 hours (rolling, same window the agent uses). **Daily max** and **per payment** come from the active mandate.
- The old "Agents connected" and "Agent can pay" tiles are replaced by this card.
- The fingerprint card becomes one thin row: the fingerprint in small mono and the "✓ Person credential" pill. Keep "Technical details" below it.
- Leave more space above the card than below the status card so the money block sits lower on the screen. Exact spacing is in the image.
- No explanatory sentence under the balance.

## Agents (`AgentsSpending` in the design)

- In the agent card, two small tiles: **Pocket** (balance) and **Spent today** (`<spent> of <daily max>`), and the same progress bar under them.
- A card **PURCHASES** with the tag "from the public chain": one row per outgoing transfer, newest first, at most 20. Each row: a shop icon, the short address of the receiver (`0x3177…3d9b`), the time ("today 10:27" or "yesterday"), the amount with a minus sign (`−0.001`), and a link **view tx ↗** to `https://sepolia.basescan.org/tx/<hash>` that opens in a new tab with `rel="noopener noreferrer"`.
- Do not claim who approved it or what was bought: the chain does not say. Show only what the chain says.

## Request announcement (`BubbleHome` in the design)

When a request arrives while the Wallet is open, the Home Ghost announces it. No new floating banner.

- The Ghost's speech bubble changes from "Want to know more? Tap me" to **"New request, boss."**, with a violet fill, an accent border and a soft accent glow that pulses (no pulse with reduce motion). The Ghost switches to its waiting face with the orange aura.
- Tapping the bubble opens the request.
- The status card shows "1 request waiting" with the line "Your agent wants to pay." and the existing **Review** button, with an accent border and a pulsing dot.
- The Requests tab shows its badge with the number (it already does).
- It must work on any screen, not only on Requests: the service worker that receives the push tells the open Wallet that a request arrived, and the Wallet registers it. When the Wallet is closed, the system notification works as it does today. Nothing is shown twice.
- When the request is answered or expires, the bubble goes back to "Want to know more? Tap me".

## Rules

- No change to flows, signing, the passkey gate, the countdown, or to what the agent sends.
- No new dependency and no external asset.
- Only the test network. Never show real money.
