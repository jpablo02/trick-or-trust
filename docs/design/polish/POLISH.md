# Wallet polish: visual reference (Scan, Requests, Agents, Settings, pairing, credential)

Visual reference only. The app code is written in the Wallet. No new store, flow, network call, dependency or external asset. Same tokens, fonts and card style as Home. Phone width 390 px. When "reduce motion" is on there is no animation. Keep every existing test id; update a test only when its text changed on purpose, and say which.

Tokens already in `apps/wallet/src/ui/theme.css`: background `#17141c`, card `#241f2b` (radius 22), accent `#ff9a4d`, positive `#7df29b`, danger text `#ff8a8a`, warning box `#3d2a0e` / `#ffd9a0`, secondary button `#3b2653` with a `#7e6ca8` border, muted text `#b9b2c4`, mono `JetBrains Mono`, body `Plus Jakarta Sans`. Buttons are 54 px high, radius 18. Section labels are 13 px, bold, letter-spaced, muted.

## Ghost with a speech bubble (shared piece)

Faces already exist: idle, waiting, approved, denied. The bubble is a bordered rounded box with a small tail. Put it **above** the ghost, centered, tail pointing down, never to the right (it overflowed the screen in a first draft). Border color: orange for waiting and idle, green for approved, red for denied.

## 1. Scan

- Title "Scan" and the line "Point the camera at the QR your agent shows in the terminal."
- A 310 x 310 viewfinder: very dark rounded square, **four orange corner brackets** (stroke 6, round caps) and a thin orange scan line with a soft glow. A small waiting ghost (about 64 px) peeks over the top edge on the right.
- Under it, an orange dot and "Looking for a QR code".
- Secondary button "Paste the link instead".
- A small card "Where is the QR?" with "On your PC, run this in a terminal. The QR appears there." and the mono line `ttt-pay connect`.
- **No camera state:** a denied ghost with the bubble "I cannot use the camera, boss.", a card "The camera is blocked" ("Allow the camera in your phone settings and try again. Or skip it: copy the link your terminal prints and paste it below."), a labeled textarea "Link from your PC", an accent button "Use this link", and a secondary "Try the camera again".

## 2. Requests

- Header: "Requests" and, when there are some, a pill "N waiting" in orange.
- **Empty:** idle ghost with the bubble "All clear, boss.", the title "Nothing to approve", "When your agent needs a yes, it lands here and buzzes this phone." Then a card "WHAT LANDS HERE" with three rows (payments above your limit, risky commands like git push, shops you have not approved yet) and a card "RECENTLY" with the last decisions (green check "Approved 0.03 USDC", red cross "Blocked git push", each with a relative time). Use the data the Wallet already has; if there is none, hide the card.
- **With requests:** a waiting ghost row with the bubble "Two for you, boss. Nothing moves until you say so." (for one request: "One for you, boss."). Each request is a card with an orange border for the first one.
  - Payment card: tag "x402 PAYMENT", time left in mono, the amount large (34 px) with "USDC" small, "to **shop name** · host", a warning box with the reason ("That is over your limit of 0.02 per payment, so I am asking you first."), a thin bar that shrinks over the real lifetime (turns red in the last 20 percent), and two buttons: **Deny** (outline, danger color) and **Approve** (accent, fingerprint icon).
  - Command card: tag "COMMAND", "Your Kiro agent wants to run:", the command in a mono box, the same bar and buttons.
- **A new request that arrives while the Wallet is open** must appear without a reload and show a bubble banner at the top ("New request, boss", with the waiting ghost) that opens it. The list refreshes by itself.

## 3. Agents

- Title "Your agents" and a small accent button "+ Connect".
- Agent card: icon tile, name "Kiro agent", the short fingerprint in mono, a green pill "Connected". Then "IT CAN SPEND" with the daily maximum large ("0.5 USDC a day"), two small tiles (Per payment, Valid until), the line "Only at **shop name**. Anything else asks you." and an outline danger button "Take back access".
- Card "Nothing taken back" ("Shops see it right away when you take access back."). The jargon "Taken-back list" and the raw revocation JSON move behind a collapsed "Advanced" row.
- "Copy mandate" and the other technical buttons move inside "Advanced".

## 4. Settings

- Header with a small idle ghost, "Settings" and "Everything stays on this phone."
- Group "SECURITY": card "Your key is locked" ("Only your fingerprint or face opens it."), the warning box ("If you lose this phone, the key is gone. You will need to reset the Wallet and connect your agents again."), and a secondary button "Test my fingerprint".
- Group "PLACES I TALK TO": the sentence "The Wallet only talks to places on this list. Anything else is blocked." and a row per host with a green check, a friendly name, the host in mono and a "built in" pill. The Registry and the Relay of this deployment are **already in the list from the first run** (they come from `VITE_REGISTRY_ORIGIN` and `VITE_DEMO_HOSTS`), so a new user never has to add them. A dashed button "Add another place" for others.
- Group "DANGER ZONE": a card with a red border, "Start from zero" ("Deletes your key, credentials and agents from this phone.") and an outline danger button "Reset".

## 5. Pairing (connect an agent)

- **Waiting for the PC:** waiting ghost with the bubble "Almost there, boss. One last look at your PC." Title "Last check, on your PC". A card with three steps: (1) green check "Sent to your agent"; (2) orange ring "Compare fingerprints" with the Owner fingerprint large in mono inside an orange-bordered box ("Your terminal shows a fingerprint. It must match this one. Then type y and press Enter."); (3) gray "Agent connected" ("This screen turns green by itself."). A note: "Why this step? So nobody can slip in between you and your agent. You only do it once per agent."
- **Connected:** the screen must **move on by itself** to this state (today it stays on "Sent! Now type y on your PC" after the agent is connected). Approved ghost with the bubble "Express service.", the title "Connected!" in green, a summary card (agent short fingerprint, per payment, per day, shop, valid until, "Above these limits, or at any other shop, I will ask you first."), an accent button "Go to Home" and a text link "See my agents".

## 6. Credential

- After the Registry issues the credential, show **"You are verified"** with the approved ghost and the bubble "Now you are on the list.", and a green-bordered card "Person credential" with "✓ Verified", Verified with GitHub, Issued by Trick or Trust Registry, your fingerprint and "Valid for 1 year", plus a hint "Next step: connect your agent. Run ttt-pay connect on your PC and scan the QR." and an accent button "Connect my agent".
- **Today this screen shows "This credential offer is not valid" right after it succeeded.** That is wrong: after a successful issuance the pending offer is consumed and the screen must not fall back to the invalid-offer message.

## Rules

- No change to flows, signing, the passkey gate, the countdown logic or the acknowledgement gate.
- Keep all existing texts that tests rely on, or update the tests on purpose and list them.
- Screens that are not listed here stay as they are.
