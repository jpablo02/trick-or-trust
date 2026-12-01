# Registry and Library pages: visual reference

`registry.png` and `library.png` are visual references only; the data in them is an example. The code is written in each app. Change looks only. Routes, x402 behavior, verification, OAuth, the decision log, the content and every test id stay as they are.

## Shared rules

- Both pages fit a 360 px wide phone with no horizontal scroll. Long values such as URLs and addresses wrap.
- No external requests: no web fonts or images from other hosts. Self-host any font file, or use a system font stack.
- No new runtime dependencies.
- When "reduce motion" is on, there is no animation.

## Registry (`apps/registry`, sign-in page): looks like the Wallet

It is part of Trick or Trust; the Owner arrives here from the Wallet. Use the Wallet's dark tokens and fonts, from top to bottom:

1. A small outlined pill: "REGISTRY".
2. The Ghost, the same art as `docs/design/ghost/ghost.svg`, about 96 px, centered. It replaces the emoji row.
3. The wordmark "Trick or Trust", with "or" in the accent color.
4. The title **"Get your person credential"**, and under it the muted line "Put on your mask. Prove who you are, so shops can trust your agent."
5. A card with the full-width primary button **"Sign in with GitHub"**, with a simple GitHub mark on the left. Under the button: "You come back to your Wallet with the credential."
6. A small footer: "Trick or Trust · Registry".

Place the card near the bottom of the screen on phones, like the Wallet welcome screen. Apply the same look to the Registry's other pages: the result and error pages after sign-in.

## Library (`apps/gatekeeper`, home page): its own identity

It is a third-party shop that installed our verifier, so it must **not** look like the Wallet. It looks like a reading room:

- **Colors:**
  - paper background `#F3EDE1`, with cards `#FBF8F2`;
  - ink `#2A221B`, soft text `#6E6152`, rules `#DCD2C1`;
  - deep green `#24564A` for the top band and the price tags;
  - brass `#A9813F` for the testnet note border;
  - ok green `#2E7D4F` and red `#B23A3A` for the decisions.
- **Type:** serif headings (a system serif stack such as Georgia is fine) and a sans body.

From top to bottom:

1. **Green top band:**
   - a small book icon and "MEMBERS' READING ROOM";
   - the title **"The Lab Library"**, in serif;
   - the line "Field notes for people who build with AI agents. Agents may read here if their owner signed for them.";
   - a small light pill **"Verified by Trick or Trust"**, with a tiny Ghost.
2. **Testnet note**, with a dashed brass border: "Testnet only. Prices are in test USDC with no value."
3. **"At the desk today"** card, newest first: the existing recent decisions log.
   - Each row has a green ✓ or red ✕ circle, one plain line, a small muted line with the short agent fingerprint (first two groups) and the time, and the amount in USDC on the right ("—" when nothing was paid).
   - Use only the fields the log already has.
   - Empty state: "Nothing yet. The ghost librarian is waiting at the desk."
4. **One card per shelf:**
   - The serif shelf title, with "Shelf · 0.03 USDC" on the right.
   - Each note is a row: the bold title, a green price tag ("0.01 USDC") and the one-line description.
   - Hide the internal paths and the docs references; the routes keep working.
5. **"Technical details"**, collapsed: Library origin; network shown as "Base Sepolia (eip155:84532)"; asset shown as "USDC · " plus the short address.

All prices show in USDC (base units ÷ 1,000,000, using the existing formatter) instead of "base units".

If paid notes are rendered as HTML pages, give them the same paper style, with a "← Back to the Library" link.
