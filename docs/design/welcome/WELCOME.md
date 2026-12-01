# Welcome screen: visual reference

`welcome.png`, `wait.png` and `done.png` are visual references only. The app code is written in the Wallet. This changes the look of the first-run setup only. The setup flow, the passkey steps, the stores and the texts that tests need stay as they are.

## Welcome (`welcome.png`): the first screen a new user sees

Top to bottom, full screen height:

1. **Ghost:** large (about 104 px), centered and idle, with its aura and floating motion. It has a small speech cloud at its upper right, like the Home bubble: **"Hi boss! I'm your agent's bodyguard."**
2. **Wordmark:** "Trick or Trust", large, with "or" in the accent color.
3. **Slogan:** **"Give your Kiro agent superpowers."**
4. The **demo card**, vertically centered in the free space between the slogan and the button: equal space above and below it.
5. **"Create my key"**: a normal full-width primary button with a simple fingerprint line icon (nested arcs) on the left of the label. It starts the existing setup.
6. One small muted line under the button: **"Your key never leaves this phone · Install the app"**. "Install the app" is in the accent color and uses the existing install action. It shows only when install is available; otherwise only the first part shows.

Remove the old large "Install the Wallet" button from this screen.

## Demo card ("How it feels")

It is decorative (`aria-hidden`). A small mono label "HOW IT FEELS" sits at the top left, with three small dots at the top right that show which case is playing. The card cycles through three cases, about 4.6 s each, looping:

1. "Your agent wants to run" / **git push origin main**.
   - A fingerprint circle pulses on the right.
   - Then the wax seal drops in its place, and a green line appears: "✓ Approved with your fingerprint".
2. "Your agent paid" / **0.01 USDC · Lab Library**.
   - Only the green line, with no fingerprint or seal: "✓ Within your limit. No need to ask you."
3. "Your agent wants to pay" / **0.001 USDC · FX rates API**: a third-party x402 shop on the open web, with no mandate yet.
   - An accent line: "A new shop, so it asks you first".
   - Then the fingerprint, seal and green line: "✓ Paid with your OK".

These match the real rules: a shop with a signed mandate is paid within its limits, and a shop with no mandate asks the Owner.

The card keeps the **same height in all three cases**, so nothing jumps. The seal stays inside its 52 px slot, within the card.

With "reduce motion" on, show case 1 in its final state, with the seal and the green line, and do not cycle.

## While setting up (`wait.png`)

This covers the existing checking, registering and saving steps. The Ghost switches to its waiting look, with the orange aura and the "o" mouth, and the bubble says "Touch the sensor, boss."
- The demo card and the button are hidden.
- The existing status text shows centered under the slogan, with three small pulsing dots.

## Done (`done.png`)

The Ghost switches to its approved look: happy eyes and a green aura. The bubble says "Key's safe. Let's get to work."
- The existing done text shows centered: "All set! Your key is ready."
- If the flow already continues by itself to the next step, keep that behavior. Only add a full-width "Continue" button if the user has to act.

## Rules

- Same tokens, fonts, Ghost component and card style as the rest of the Wallet.
- No new inline styles, no new dependencies and no external assets.
- Keep every existing test id. Change visible texts only where this note says so.
- Check at 360 px width: nothing overlaps, and the bubble never covers the Ghost's face.
