# Implementation Plan: Wallet Ghost Polish

## Overview

All work is in `apps/wallet` (package `@trick-or-trust/wallet`), in TypeScript and CSS. The plan adds the `Ghost` component, then the sheet frame, then the approval moments, then the icons and manifest. The optional Lantern comes last. The design has no Correctness Properties section, so this plan adds no property-based test. Tests are example tests in Vitest and Testing Library.

Rules for every task:
- Styling and motion go in `theme.css` classes. Add no `style=` or `style={`, and keep `inline-style.property.test.ts` passing unchanged.
- Update only tests that check the old ghost art. Never delete a test.
- Validate only with `pnpm --filter @trick-or-trust/wallet test` and `pnpm --filter @trick-or-trust/wallet typecheck`. Never run the Wallet build, never commit, never use `npx`.

## Tasks

- [x] 1. Add the Ghost component, helpers and Aura styles
  - Create `src/ui/Ghost.tsx` with `GhostState`, `GhostProps` and `Ghost`, drawn inline from `docs/design/ghost/ghost.svg` and `ghost-faces.svg` (96-unit grid, unique gradient ids via `useId`, `aria-hidden="true"`, no external asset, no new dependency)
  - Render the five faces, the `.ghost-aura` element and the `ghost--<state>` and `ghost--small` classes
  - Add the pure helpers `clampEye(dx, dy, max = 3.2)` and `barStep(remainingMs, totalMs)` (integer 0 to 20, 0 when `totalMs <= 0`)
  - Add eye follow: a `useEffect` on `pointermove` and `touchmove` that sets the eyes group `transform` attribute, with no listeners when `matchMedia?.('(prefers-reduced-motion: reduce)').matches` is true
  - Add `SealStamp`, `Shield` and the `lantern` prop slot as small SVG components (the lantern drawing is added in task 6)
  - Update the `ghost` kind in `src/ui/Illustration.tsx` to draw the new body and idle face, keeping its props
  - In `src/ui/theme.css`, add the Ghost, Aura, float, blink, hop, shake and expired (55% opacity, no aura, no motion) classes and keyframes, plus the `@media (prefers-reduced-motion: reduce)` block with `animation: none` for the Ghost classes
  - Write example tests: each state renders its class and face, no external reference, expired has no aura, `clampEye` and `barStep` cases, the reduced-motion block exists in `theme.css`; update only `Illustration` ghost expectations that check the old art
  - Run the Wallet test and typecheck scripts
  - _Requirements: 1.1, 1.3, 1.4, 1.5, 1.6, 4.1, 4.2, 4.3, 4.4_

- [x] 2. Add the sheet frame and show the idle Ghost on Identity
  - In `src/ui/screens/Sheet.tsx`, render the backdrop and a `.sheet-frame` holding an optional `.sheet-adornments` node (outside `.sheet`) and the `.sheet`; add the optional `adornments` and `sheetClassName` props, with unchanged output when both are absent
  - In `theme.css`, move the fixed positioning from `.sheet` to `.sheet-frame`, make `.sheet` `position: relative`, keep `max-height: 90vh` and `overflow-y: auto`, never set `overflow: visible`, and add the `sheet-in` bounce (about 0.55 s) on the frame
  - Style `.sheet-adornments` (absolute at the frame's top edge, `pointer-events: none`) and the `.sheet-ghost` peek (right side, delayed 0.55 s, `animation-fill-mode: backwards`)
  - In `src/ui/screens/Identity.tsx`, render `<Ghost state="idle" />` above the `PolicyNotice` and DID block in the `ready` branch only, leaving the existing inline style as is
  - Write example tests: adornments render inside `.sheet-frame` and outside `.sheet`; `theme.css` keeps `max-height: 90vh` and `overflow-y: auto` and has no `overflow: visible` on `.sheet`; the Identity screen shows the idle Ghost when ready and not when loading or on error
  - Run the Wallet test and typecheck scripts
  - _Requirements: 1.2, 2.1, 2.2, 2.13, 2.14, 4.1, 4.2, 4.4_

- [x] 3. Add the approval sheet moments in GuardApproval
  - In `src/ui/screens/GuardApproval.tsx`, add `mountedAt` from `services.clock()` and compute `delivered = decision === 'approved' && afterKind === 'final'`
  - Choose the Ghost state in the design's order: delivered gives approved, denied gives denied, terminal delivery failure or expired without a decision gives expired, otherwise waiting; never decide from `decision` alone
  - Pass the small Ghost and, when denied, the `Shield` as `adornments` for both command and payment requests
  - Add `TimeBar` under `.sheet-meta` using `barStep` and the `time-bar-fill--0` to `--20` classes, with `time-bar--low` at 20% or less and an empty bar when expired; keep the countdown text and `data-testid="approve-countdown"`
  - Render `SealStamp` with the short fingerprint only when `delivered`, and pass `sheet--thud` through `sheetClassName` after it lands
  - In `theme.css`, add the Time_Bar classes (21 widths, 1 s linear transition, red low state), `seal-drop` (2.3 scale and -28 deg to 1 scale and -12 deg in about 0.55 s), `sheet--thud` (3 px down and back), `shield-rise` (about 0.45 s) and the matching reduced-motion rules
  - Leave the passkey flow, countdown logic, acknowledgement gate, texts and the Approve and Deny buttons unchanged
  - Write example tests: waiting Ghost while open, sending and retryable; Seal_Stamp with fingerprint and approved Ghost only after `after.kind === 'final'`; no Seal_Stamp after a failed signature; expired Ghost and no Seal_Stamp after a terminal failure; Shield and denied Ghost after deny; expired Ghost and empty bar after expiry; `time-bar--low` at 20% or less
  - Run the Wallet test and typecheck scripts
  - _Requirements: 2.1, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 4.1, 4.2, 4.4_

- [x] 4. Replace the app icons and manifest colors
  - Copy `icon-192.png`, `icon-512.png` and `maskable-512.png` from `docs/design/ghost/png/` over `apps/wallet/public/icons/`, and `docs/design/ghost/icon.svg` over `apps/wallet/public/icons/icon.svg`
  - Set the manifest `theme_color` and `background_color` to `#17141C` in `vite.config.ts` and change the `theme-color` meta in `index.html` to match, with no other manifest change
  - Write an example test that the manifest colors are `#17141C` and the four icon files match their sources
  - Run the Wallet test and typecheck scripts
  - _Requirements: 3.1, 3.2, 3.3, 4.4_

- [x] 5. Checkpoint - Ensure all tests pass
  - Run `pnpm --filter @trick-or-trust/wallet test` and `pnpm --filter @trick-or-trust/wallet typecheck`, and confirm `inline-style.property.test.ts` passes unchanged and no test was deleted
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 4.1, 4.2, 4.3, 4.4_

- [x] 6. Add the Lantern (optional)
  - [x]* 6.1 Draw the Lantern and the light sweep
    - Draw `lantern.svg` inline in `Ghost.tsx` and show it when the `lantern` prop is set
    - In `GuardApproval.tsx`, pass `lantern` when `inspection.hiddenFound` and add the `purpose-sweep` class to the `approve-purpose` block
    - In `theme.css`, add the one-time warm sweep animation and its reduced-motion rule
    - Keep the existing warning and acknowledgement unchanged, and add no inline style
    - _Requirements: 4.5, 4.1_

  - [x]* 6.2 Write example tests for the Lantern
    - The Lantern and `purpose-sweep` class appear only when hidden characters are flagged
    - The existing warning and acknowledgement tests still pass
    - Run the Wallet test and typecheck scripts
    - _Requirements: 4.5, 4.4_

- [x] 7. Visual test fixes
  - [x] 7.1 Make the Time_Bar shrink every second and hide it after a decision
    - Replace the 5% steps with a continuous width: an SVG `rect` whose `width` attribute updates each tick (no `style` attribute)
    - Hide the Time_Bar once the Owner has decided (approved or denied); keep the empty bar when expired
    - Update the Time_Bar tests and the `barStep` cases that no longer apply
    - _Requirements: 2.4, 2.5, 2.9, 4.1_

  - [x] 7.2 Apply the new colors to the Time_Bar and the Seal_Stamp
    - Fill the Time_Bar with `--color-accent` and turn it red only in the last 20% of the request lifetime
    - Seal_Stamp colors: wax `#FF9A4D`, inner ring `#C9672A`, text and icon `#24140A`
    - Update `docs/design/ghost/seal.svg` to the same colors
    - _Requirements: 2.5, 2.6, 4.4_

  - [x] 7.3 Center the peeking Ghost over the Sheet's top edge and place the Shield beside it
    - Center the `.sheet-ghost` peek horizontally over the top edge of the Sheet, keeping its delayed entry and `animation-fill-mode: backwards`
    - Place the Shield just left of the Ghost when the request is denied
    - _Requirements: 2.1, 2.8, 2.14, 4.1_

  - [x] 7.4 Add a speech bubble above the Ghost on the approval sheet
    - Put the bubble lines in `src/ui/messages.ts`, and pick one line at random once per decision. Keep the pick stable across re-renders, and inject the random source so tests are deterministic
    - Denied lines: "Blocked. That's what you pay me for, boss." and "Blocked. Didn't even ruffle my hair… oh wait, I'm bald."
    - Delivered approval lines: "Express service. I'm a machine.", "Approved in style. As always, boss." and "Approved. About that raise, boss…"
    - Make the bubble decorative (`aria-hidden="true"`); keep the existing status text unchanged
    - _Requirements: 1.3, 2.6, 2.8, 4.4_

  - [x] 7.5 Show the Owner fingerprint in a card on Identity and collapse the DID
    - Under the Ghost on Identity, show the Owner fingerprint large in a card
    - Move the DID and its Copy button into a collapsed "Technical details" section, styled like the one in Agents
    - Keep the existing texts and test ids, and move the DID's inline style into a CSS class
    - _Requirements: 1.2, 4.1, 4.4_

  - [x] 7.6 Checkpoint - Ensure all tests pass
    - Run `pnpm --filter @trick-or-trust/wallet test` and `pnpm --filter @trick-or-trust/wallet typecheck`, and confirm `inline-style.property.test.ts` passes unchanged and no test was deleted
    - _Requirements: 4.1, 4.2, 4.3, 4.4_
- [x] 8. Home screen
  - [x] 8.1 Rename the first tab to Home and build the Home header
    - Rename the "Identity" tab label to "Home". The route and the content stay the first screen
    - Show the Ghost in the idle state, centered, with a bubble at its upper right reading "Want to know more? Tap me", where "Tap me" uses the accent color. The bubble is a real button that opens the "What I do" page (sub-task 8.5)
    - Show the wordmark "Trick or Trust", large and bold, with "or" in the accent color, then the slogan "Give your Kiro agent superpowers." in bold, normal text color
    - Source the copy and layout from `docs/design/home/HOME.md` and `home.png`. Keep the existing test ids and texts that tests rely on
    - _Requirements: 4.1, 4.4_

  - [x] 8.2 Add the status card with its two states
    - All quiet: a gray dot, the title "All quiet" and the line "Nothing is waiting for your signature."
    - Request waiting: an orange pulsing dot and an orange border, the title "1 request waiting" or "N requests waiting", the line "Your agent wants to run a command.", and an accent "Review" button that opens the waiting request. The Ghost switches to its waiting look
    - Count the waiting requests from the pending challenges the Wallet already loads
    - _Requirements: 4.1, 4.4_

  - [x] 8.3 Add the two tiles: Agents connected and Payments
    - Agents tile: the number of agents with an active binding, and under it the newest agent's short fingerprint. With 0 agents show "0" and a "Connect an agent" link to Scan. Tapping the tile opens Agents
    - Payments tile: an "x402" tag, the label "Agent can pay", the newest active mandate's daily maximum (for example "0.20 USDC/day") and "Above that, it asks you". With no payment mandate show "No payments yet". Tapping the tile opens Agents
    - Read the agents and mandates from the stores the Agents screen already uses
    - _Requirements: 4.1, 4.4_

  - [x] 8.4 Add the Owner row and the install strip
    - Owner row: "Your fingerprint" with the full Owner fingerprint in mono, and on the right a pill with a check mark and the text "Person credential" when the credential is ready. Keep the DID and its Copy button in the collapsed "Technical details" under this row
    - Keep the sentence "Your person credential is ready." under the Owner row unless no test relies on it
    - Install strip: only when the Wallet can be installed, a dashed row "Get alerts on this phone" with an accent "Install" action. It replaces the large Install button on this screen
    - _Requirements: 4.1, 4.4_

  - [x] 8.5 Add the "What I do" page
    - Open it from the bubble in sub-task 8.1. A back link at the top reads the left arrow character (U+2190) followed by "Home", and returns to Home
    - Static content, in this order: a header with a small happy Ghost, the title "Superpowers for your Kiro agent" and the line "An identity, x402 payments and your fingerprint on every risky move."; a "How it works" card with three numbered steps; five cards, each with a small accent icon, a title and a paragraph; the footer note "Demo uses test USDC on Base Sepolia."
    - Copy the wording exactly from `docs/design/home/HOME.md` and `explain.png`. No new store, flow or network call
    - _Requirements: 4.1, 4.4_

  - [x] 8.6 Checkpoint - Add the Home example tests and ensure all tests pass
    - Add example tests for: both status states; 0 agents (the tile shows "0" and the Connect link); no payment mandate ("No payments yet"); the bubble opening the "What I do" page and the back link returning to Home
    - Update only the tests that these changes affect (for example, tests that look for the "Identity" tab or the large Install button). Never delete a test
    - Run `pnpm --filter @trick-or-trust/wallet test` and `pnpm --filter @trick-or-trust/wallet typecheck`, and confirm `inline-style.property.test.ts` passes unchanged
    - _Requirements: 4.1, 4.2, 4.3, 4.4_
- [x] 9. Phone polish
  - [x] 9.1 Give the Home header room and place the bubble beside the Ghost
    - Add space above the Ghost so it is not at the top edge of the screen
    - Place the speech bubble beside the Ghost, not over it, so it never covers the Ghost's face. Use normal layout (a row holding the Ghost and the bubble), not absolute positioning over the face
    - Keep the bubble a real button with the text "Want to know more? Tap me"
    - Check the layout at 360 px width
    - _Requirements: 4.1, 4.4_

  - [x] 9.2 Fix the Payments and Agents tiles
    - Payments tile: the amount large on its own line, then "USDC/day" smaller on the next line. No word breaks in the middle
    - Agents tile: show the short agent fingerprint (first two groups) after the label, for example "Agent DCF9-8ADD"
    - At 360 px width, neither tile may split a word
    - _Requirements: 4.1, 4.4_

  - [x] 9.3 Lay out the Owner row and the Technical details box
    - Owner row top line: "Your fingerprint" on the left and the "Person credential" pill on the right
    - Below it: the full Owner fingerprint on one line, smaller if needed to fit at 360 px
    - Technical details: show the DID in a small muted mono box that wraps anywhere, with Copy as a full-width secondary button under it
    - _Requirements: 4.1, 4.4_

  - [x] 9.4 Count only pending requests on Home
    - Count only the requests still pending in the existing challenge store, so a request already approved or denied but not yet closed is not counted as waiting
    - Use the store the Wallet already has. Do not add a store, flow or network call
    - Add tests: an approved, a denied and a pending request in the store; only the pending one is counted
    - _Requirements: 4.1, 4.4_

  - [x] 9.5 Polish the "What I do" page
    - Show a bigger happy Ghost centered above a centered title and subtitle
    - Add enough bottom padding that the footer note "Demo uses test USDC on Base Sepolia." is not hidden behind the tab bar
    - Show the Home tab as current on this page
    - Check the layout at 360 px width
    - _Requirements: 4.1, 4.4_

  - [x] 9.6 Make the tab bar read as navigation
    - Background: --color-card, slightly lighter than the page, with a top border
    - Each tab has a simple inline SVG line icon above its label: home, scan, requests, agents, settings. Use SVG attributes only, no style attributes
    - The current tab has an accent icon and label, and a subtle accent pill behind it
    - Keep the 5 tabs, their labels and aria-current
    - _Requirements: 4.1, 4.4_

  - [x] 9.7 Checkpoint - 360 px checks and ensure all tests pass
    - Add or update 360 px checks for each point above, following the existing 360 px test in ui.requirements.test.tsx
    - Run the Wallet test and typecheck scripts, confirm inline-style.property.test.ts passes unchanged and no test was deleted
    - _Requirements: 4.1, 4.2, 4.3, 4.4_
- [x] 10. Remaining screens polish
  - [x] 10.1 Move the Home speech bubble to an absolute cloud above the Ghost
    - Keep the Ghost centered horizontally, as on the "What I do" page
    - The bubble takes no space in the layout. Position it absolutely as a small speech cloud above and to the right of the Ghost, starting near the Ghost's top-right edge, with a small tail pointing at the Ghost
    - Use 12 px text and a width of at most 120 px
    - The bubble never covers the Ghost's face and stays inside the screen at 360 px. Add top padding so it fits
    - Keep the bubble as a real button with the text "Want to know more? Tap me" and its navigation to the "What I do" page
    - This replaces the beside-the-Ghost layout from task 9.1. Update only the assertions that check that layout
    - _Requirements: 4.1, 4.4_

  - [x] 10.2 Apply the global form, pill, long-text and button rules
    - Form labels go above their inputs, never beside them
    - Pills never wrap their text. Do not use white-space: nowrap (Requirement 14.1 forbids it); keep each pill short and set flex: none
    - Long fingerprints show the short form (first two groups) everywhere except where the full fingerprint is the point (the Owner row keeps the full value)
    - Buttons inside cards are full width, with consistent spacing between stacked buttons and between cards
    - _Requirements: 4.1, 4.4_

  - [x] 10.3 Polish the Scan screen
    - Title "Scan a QR code" and one line below it: "Point your camera at the QR your agent shows in the terminal."
    - The fallback field has its label above the input, and a full-width "Open" button
    - Show the idle Ghost at the top so the screen is not empty
    - _Requirements: 4.1, 4.4_

  - [x] 10.4 Polish the Requests screen
    - Title "Requests" and the subtitle "Approvals your agent is waiting for."
    - Empty state: the Ghost and the text "No requests waiting. It's quiet... like a haunted house."
    - Pending requests show as cards with the short agent fingerprint, the time left, and an "Open" action
    - _Requirements: 4.1, 4.4_

  - [x] 10.5 Polish the Agents screen
    - Show the short agent fingerprint in the card header, and keep the "connected" pill on one line
    - Add space between "Connect an agent" and the first card
    - Put the shop origin on its own line, small and muted, under "Spending limits"
    - "Take back access" and "Copy mandate" are full-width buttons
    - "Taken-back list" uses the same card title size as the other cards, with tighter spacing
    - _Requirements: 4.1, 4.4_

  - [x] 10.6 Polish the Settings screen
    - Two cards. "Security" holds the unlock mode (shown once, with no repeated line), the warning box, and a full-width "Test unlock" button
    - "Allowed hosts" shows each host as a row with a small text "Remove" action on the right. Below the rows, the host field has its label above it, followed by a full-width "Add host" button
    - _Requirements: 4.1, 4.4_

  - [x] 10.7 Checkpoint - 360 px checks and ensure all tests pass
    - Add or update 360 px checks for each point above, following the existing 360 px pattern
    - Run the Wallet test and typecheck scripts, confirm inline-style.property.test.ts passes unchanged and no test was deleted
    - _Requirements: 4.1, 4.2, 4.3, 4.4_
- [x] 11. Final touches
  - [x] 11.1 Polish the Agents buttons and the Technical details label
    - "Connect an agent" is a full-width button, like the other buttons in cards
    - Add the standard button gap between "Copy the list" and "Export the list"
    - Inside Technical details, show "Revocation list" as a small muted label, not a large heading
    - _Requirements: 4.1, 4.4_

  - [x] 11.2 Move "Delete all Wallet data" into its own card on Settings
    - Put "Delete all Wallet data" in its own card at the end of the Settings screen, with the same card title style as "Security"
    - "Reset the Wallet" becomes a full-width button with a red outline (the error color) and red text
    - Keep the existing confirmation flow unchanged
    - _Requirements: 4.1, 4.4_

  - [x] 11.3 Checkpoint - 360 px checks and ensure all tests pass
    - Add or update 360 px checks for each point above, following the existing 360 px pattern
    - Run the Wallet test and typecheck scripts, confirm inline-style.property.test.ts passes unchanged and no test was deleted
    - _Requirements: 4.1, 4.2, 4.3, 4.4_
- [x] 12. Welcome screen
  - [x] 12.1 Restyle the first-run welcome layout
    - Follow `docs/design/welcome/WELCOME.md` and `welcome.png`. Restyle only the first-run setup screen; keep its setup flow, passkey steps, stores and test ids unchanged
    - The Ghost is large (about 104 px), centered and idle, with its aura and floating motion. A speech cloud sits at its upper right, like the Home cloud, with the text "Hi boss! I'm your agent's bodyguard."
    - The wordmark "Trick or Trust" is large, with "or" in the accent color. The slogan "Give your Kiro agent superpowers." sits below it
    - Free space, then the demo card (sub-task 12.2) above the button, with a clear gap between the card and the button
    - "Create my key" is a normal full-width primary button with a simple fingerprint line icon (nested arcs) on the left of the label. It starts the existing setup
    - One small muted line under the button: "Your key never leaves this phone · Install the app". "Install the app" is in the accent color and uses the existing install action (`useInstallPrompt`). It shows only when install is available; otherwise only the first part shows
    - Remove the old large "Install the Wallet" button from this screen
    - _Requirements: 4.1, 4.4_

  - [x] 12.2 Add the cycling "How it feels" demo card
    - Decorative (aria-hidden). A small mono label "HOW IT FEELS" at the top left, and three small dots at the top right that show which case is playing
    - Cycle three cases, about 4.6 s each, looping: (1) "Your agent wants to run" / "git push origin main", a fingerprint circle pulsing on the right, then the wax seal drops in its place and a green line "Approved with your fingerprint" appears; (2) "Your agent wants to pay" / "0.15 USDC · Lab Library", an accent line "Above your daily limit, so it asks you", then the same fingerprint, seal and green line "Paid with your OK"; (3) "Your agent paid" / "0.01 USDC · Lab Library", only the green line "Within your limit. No need to ask you.", with no fingerprint or seal
    - With reduce motion on, show case 1 in its final state (seal and green line) and do not cycle
    - Put the cases in messages.ts. Keep the cycle timer injectable so tests are deterministic
    - _Requirements: 4.1, 4.3, 4.4_

  - [x] 12.3 Show the waiting and done looks during setup
    - While checking, registering and saving, the Ghost uses its waiting look (orange aura, "o" mouth) and the bubble says "Touch the sensor, boss."
    - The demo card and the button are hidden. The existing status text shows centered under the slogan, with three small pulsing dots
    - Done: the Ghost uses its approved look (happy eyes, green aura) and the bubble says "Key's safe. Let's get to work." The existing done text shows centered: "All set! Your key is ready."
    - Keep the existing behavior that continues by itself to the next step. Add a full-width "Continue" button only if the user has to act
    - _Requirements: 4.1, 4.4_

  - [x] 12.4 Checkpoint - Welcome tests and ensure all tests pass
    - Add example tests for the three demo cases, the reduce-motion final state, the waiting look (Ghost, bubble, hidden card and button, status text with pulsing dots) and the done look (Ghost, bubble, done text). Check the 360 px layout: nothing overlaps and the bubble stays outside the Ghost's face
    - Update only the tests these changes affect. Never delete a test
    - Run `pnpm --filter @trick-or-trust/wallet test` and `pnpm --filter @trick-or-trust/wallet typecheck`, and confirm `inline-style.property.test.ts` passes unchanged
    - _Requirements: 4.1, 4.2, 4.3, 4.4_
- [x] 13. Registry and Library pages
  - [x] 13.1 Restyle the Registry sign-in page and its result and error pages
    - Follow `docs/design/pages/PAGES.md` (section "Registry") and `registry.png`. Change looks only in `apps/registry`: the HTML and CSS of the sign-in page, its result page and its error page
    - Use the Wallet's dark tokens and fonts, self-hosted or a system font stack. No web fonts or images from other hosts
    - From top to bottom: a small outlined "REGISTRY" pill; the Ghost (the art from `docs/design/ghost/ghost.svg`, about 96 px, centered) in place of the emoji row; the wordmark "Trick or Trust" with "or" in the accent color; the title "Get your person credential" with the muted line "Put on your mask. Prove who you are, so shops can trust your agent."; a card with the full-width primary button "Sign in with GitHub" (a simple GitHub mark on the left) and the line "You come back to your Wallet with the credential."; a small footer "Trick or Trust · Registry"
    - Place the card near the bottom of the screen on phones. Apply the same look to the result and error pages
    - Keep routes, OAuth, verification, the credential issuance, content and every test id unchanged
    - _Requirements: 4.1, 4.4_

  - [x] 13.2 Restyle the Library home page as a reading room
    - Follow `docs/design/pages/PAGES.md` (section "Library") and `library.png`. Change looks only in `apps/gatekeeper`, on the Library home page. The Library must not look like the Wallet
    - Colors: paper background #F3EDE1 with cards #FBF8F2; ink #2A221B, soft text #6E6152, rules #DCD2C1; deep green #24564A for the top band and the price tags; brass #A9813F for the testnet note border; ok green #2E7D4F and red #B23A3A for the decisions. Serif headings (a system serif stack such as Georgia) and a sans body
    - From top to bottom: a green top band with a small book icon and "MEMBERS' READING ROOM", the title "The Lab Library" in serif, the line "Field notes for people who build with AI agents. Agents may read here if their owner signed for them.", and a light pill "Verified by Trick or Trust" with a tiny Ghost; a testnet note with a dashed brass border, "Testnet only. Prices are in test USDC with no value."; the "At the desk today" card with the existing recent decisions log, newest first, one row each with a green check or red cross circle, one plain line, a muted line with the short agent fingerprint (first two groups) and the time, and the amount in USDC on the right ("-" when nothing was paid), using only the fields the log already has, and the empty state "Nothing yet. The ghost librarian is waiting at the desk."
    - One card per shelf: the serif shelf title with "Shelf · 0.03 USDC" on the right (the amount in USDC, see below); each note is a row with the bold title, a green price tag, and the one-line description. Hide the internal paths and docs references; the routes keep working
    - "Technical details", collapsed: the Library origin; the network shown as "Base Sepolia (eip155:84532)"; the asset shown as "USDC · " plus the short address
    - Show every price in USDC (base units divided by 1,000,000) with the existing formatter, not as base units
    - Keep routes, x402 behavior, the decision log, the content and every test id unchanged
    - _Requirements: 4.1, 4.4_

  - [x] 13.3 Restyle the paid note pages with the paper style
    - If the paid notes are rendered as HTML pages, give them the same paper style as the Library home page, with a "← Back to the Library" link at the top
    - If the paid notes are not HTML, report that this sub-task has no work and skip it
    - Keep routes, the x402 payment gate and the content unchanged
    - _Requirements: 4.1, 4.4_

  - [x] 13.4 Checkpoint - 360 px checks and ensure all tests pass
    - Check each page at 360 px: no horizontal scroll (no fixed widths wider than the screen, long URLs and addresses wrap), no external request (no remote fonts, images or scripts), no animation under reduce motion
    - Add or update tests for the changed looks, following the existing pattern in each app. Update only the affected tests. Never delete a test
    - Run the test and typecheck scripts of `@trick-or-trust/registry` and `@trick-or-trust/gatekeeper` only, and confirm no test was deleted
    - _Requirements: 4.1, 4.2, 4.3, 4.4_
## Notes

- Sub-tasks marked with `*` are optional and can be skipped.
- Each task references specific requirements for traceability.
- No property-based test is added; the existing property tests stay as they are.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1", "4"] },
    { "id": 1, "tasks": ["2"] },
    { "id": 2, "tasks": ["3"] },
    { "id": 3, "tasks": ["5"] },
    { "id": 4, "tasks": ["6.1"] },
    { "id": 5, "tasks": ["6.2"] },
    { "id": 6, "tasks": ["7.1"] },
    { "id": 7, "tasks": ["7.2"] },
    { "id": 8, "tasks": ["7.3"] },
    { "id": 9, "tasks": ["7.4"] },
    { "id": 10, "tasks": ["7.5"] },
    { "id": 11, "tasks": ["7.6"] },
    { "id": 12, "tasks": ["8.1"] },
    { "id": 13, "tasks": ["8.2"] },
    { "id": 14, "tasks": ["8.3"] },
    { "id": 15, "tasks": ["8.4"] },
    { "id": 16, "tasks": ["8.5"] },
    { "id": 17, "tasks": ["8.6"] },
    { "id": 18, "tasks": ["9.1"] },
    { "id": 19, "tasks": ["9.2"] },
    { "id": 20, "tasks": ["9.3"] },
    { "id": 21, "tasks": ["9.4"] },
    { "id": 22, "tasks": ["9.5"] },
    { "id": 23, "tasks": ["9.6"] },
    { "id": 24, "tasks": ["9.7"] },
    { "id": 25, "tasks": ["10.1"] },
    { "id": 26, "tasks": ["10.2"] },
    { "id": 27, "tasks": ["10.3"] },
    { "id": 28, "tasks": ["10.4"] },
    { "id": 29, "tasks": ["10.5"] },
    { "id": 30, "tasks": ["10.6"] },
    { "id": 31, "tasks": ["10.7"] },
    { "id": 32, "tasks": ["11.1"] },
    { "id": 33, "tasks": ["11.2"] },
    { "id": 34, "tasks": ["11.3"] },
    { "id": 35, "tasks": ["12.1"] },
    { "id": 36, "tasks": ["12.2"] },
    { "id": 37, "tasks": ["12.3"] },
    { "id": 38, "tasks": ["12.4"] },
    { "id": 39, "tasks": ["13.1"] },
    { "id": 40, "tasks": ["13.2"] },
    { "id": 41, "tasks": ["13.3"] },
    { "id": 42, "tasks": ["13.4"] }
  ]
}
```
