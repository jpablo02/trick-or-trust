# Home screen: visual reference

`home.png` and `explain.png` are visual references only. The app code is written in the Wallet. All data shown on Home already exists in the Wallet; no new store, flow or network call.

## Tab

The first tab "Identity" is renamed **"Home"**. The route and its content stay the first screen.

## Home (`home.png`), top to bottom

1. **Ghost** in idle, centered, with a small speech bubble at its upper right.
   - Bubble text: **"Want to know more? Tap me"**, with "Tap me" in the accent color.
   - The bubble is a real button. It opens the "What I do" page.
2. **Wordmark** "Trick or Trust", large and bold, with "or" in the accent color.
3. **Slogan:** **"Give your Kiro agent superpowers."** in bold, normal text color.
4. **Status card**, with two states:
   - **All quiet:** a gray dot, the title **"All quiet"** and the line **"Nothing is waiting for your signature."**
   - **Request waiting:** an orange pulsing dot and an orange border.
     - Title: **"1 request waiting"**, or "N requests waiting".
     - Line: **"Your agent wants to run a command."**
     - An accent button **"Review"** that opens the waiting request.
     - The Ghost switches to its waiting look.
5. **Two tiles side by side:**
   - **Agents connected:** the number of agents with an active connection, and under it the newest agent's short fingerprint, for example "Kiro · DCF9-8ADD".
     - With 0 agents, show "0" and a "Connect an agent" link to Scan.
     - Tapping the tile opens Agents.
   - **Payments:** a small "x402" tag, the label "Agent can pay", and the newest active mandate's daily maximum, for example **"0.20 USDC/day"**. Under it: **"Above that, it asks you"**.
     - With no payment mandate, show "No payments yet".
     - Tapping the tile opens Agents.
6. **Owner row:** "Your fingerprint" with the full Owner fingerprint in mono, and on the right a pill **"✓ Person credential"** when the credential is ready.
   - The DID and its Copy button stay in the collapsed "Technical details" under this row.
7. **Install strip**, only when the Wallet can be installed: a dashed outline row "Get alerts on this phone" with an accent "Install" action. It replaces the large Install button on this screen.

## "What I do" page (`explain.png`)

Opened from the bubble. There is a "← Home" back link at the top. It is static text, in this order:

- **Header:** a small happy Ghost, the title **"Superpowers for your Kiro agent"**, and the line "An identity, x402 payments and your fingerprint on every risky move."
- **"How it works"** card with three numbered steps:
  1. **You sign a permission slip.** "This agent is mine. It may spend up to 0.20 USDC a day."
  2. **Your agent shows it to the shop.** Like an ID card, every time it buys.
  3. **The shop checks your signature.** Valid slip: it serves the agent. Fake or taken back: it says no.
- **Five cards**, each with a small accent icon, a title and one paragraph:
  1. **I stop risky commands.** When your Kiro agent wants to run something sensitive, like **git push**, I alert this phone. Nothing runs until you approve with your fingerprint.
  2. **I let it pay for you, within your limits.** Your agent buys from shops that speak **x402**, the web's "payment required" protocol, in USDC. You set the limits once: per payment, per day and which shops. Anything above that comes to you first.
  3. **I prove it's really your agent.** Shops don't take its word for it. They verify that **you** signed for this agent and its limits.
  4. **You can take it all back.** One tap in Agents and the access is gone. Shops see it on their next check.
  5. **Even if they steal your chat.** Someone with your Telegram can talk to your agent, but they don't have your fingerprint. I still ask you.
- **Footer note:** "Demo uses test USDC on Base Sepolia."

## Rules

- Same tokens, fonts and card style as the rest of the Wallet.
- No new inline styles, no new dependencies and no external assets.
- When "reduce motion" is on, there is no animation.
- Keep every existing test id and text that tests rely on. Move "Your person credential is ready." into the pill only if no test needs the full sentence; otherwise keep the sentence under the Owner row.
