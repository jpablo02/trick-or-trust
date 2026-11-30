# Design Document

## Overview

This feature changes looks and motion in `apps/wallet` only. It adds one `Ghost` component drawn inline from `docs/design/ghost/ghost.svg` and `ghost-faces.svg`, and it uses the Ghost on the Identity screen and on the Approval_Sheet (`GuardApproval.tsx`). It also adds a Time_Bar, a Seal_Stamp, a Shield and an optional Lantern, and replaces the app icons and the manifest colors.

Design decisions:

- **Presentational only.** The Ghost, Time_Bar, Seal_Stamp and Shield read state that `GuardApproval` already has (`decision`, `after`, `expired`, `now`, `inspection`, `fingerprint`). No flow, text, countdown, gate or passkey code changes.
- **CSS classes only.** All look and motion live in `theme.css`. The existing `inline-style.property.test.ts` counts `style={` and `style="` per file, so the new code adds none. The two existing baselines in the touched files are not raised. Dynamic values (Time_Bar width, eye offset) avoid `style` attributes as described below.
- **No new dependency, no external asset.** SVG is written as JSX.
- **No new property test.** The work is UI rendering and motion, so the Testing Strategy uses example tests only and there is no Correctness Properties section.

## Architecture

```mermaid
flowchart LR
  GA[GuardApproval.tsx] -->|state, fingerprint, hidden flag| Sheet
  GA --> Ghost
  GA --> TimeBar
  GA --> SealStamp
  GA --> Shield
  Identity.tsx --> Ghost
  Ghost --> CSS[theme.css classes + keyframes]
  TimeBar --> CSS
  SealStamp --> CSS
```

Files:

| File | Change |
|---|---|
| `src/ui/Ghost.tsx` (new) | `Ghost`, `GhostState`, plus the small `Aura`, face and eye-tracking logic. Also exports `SealStamp`, `Shield`, `Lantern` (small SVG components). |
| `src/ui/Illustration.tsx` | The `ghost` kind draws the new body and idle face, so the kind keeps its props and its existing tests. |
| `src/ui/screens/Sheet.tsx` | Wraps the Sheet in a `.sheet-frame` and accepts optional `adornments` (a node rendered in the frame, outside `.sheet`) and `sheetClassName` (extra class on `.sheet`). Without them the output is the backdrop plus a frame holding the same `.sheet` as before. |
| `src/ui/screens/GuardApproval.tsx` | Passes the Ghost and Shield as `adornments` and the Seal_Stamp inside the Sheet content; adds `TimeBar` under `.sheet-meta`. |
| `src/ui/screens/Identity.tsx` | Renders `<Ghost state="idle" />` above the identity card. The existing inline style on the DID stays as is. |
| `src/ui/theme.css` | Classes, keyframes, reduced-motion block. |
| `vite.config.ts`, `index.html` | `theme_color` and `background_color` become `#17141C`; the `theme-color` meta is changed to match. |
| `public/icons/*` | Four files replaced by the ones in `docs/design/ghost/` (`png/` for the three PNGs, `icon.svg` for the SVG). |

## Components and Interfaces

### Ghost

```ts
export type GhostState = 'idle' | 'waiting' | 'approved' | 'denied' | 'expired';

export interface GhostProps {
  state: GhostState;
  size?: 'normal' | 'small'; // normal = 96 px on Identity, small = 60 px on the sheet
  lantern?: boolean;         // holds the Lantern (hidden characters flagged)
  className?: string;
}
```

- Renders a wrapper `div.ghost.ghost--<state>` (with `ghost--small` when small) holding an `.ghost-aura` element and an `svg` with `viewBox="0 0 96 96"`.
- The body paths, gradients and cheeks are the ones from `ghost.svg`. Gradient ids are made unique per instance with `useId`, because Identity and the sheet may both be in the DOM.
- The five faces from `ghost-faces.svg` are five `<g>` groups at the 96-grid coordinates (translation removed). Only the group for the current state is rendered. The eyes of idle, waiting and denied sit in a `<g className="ghost-eyes">`.
- The Ghost is decorative: `aria-hidden="true"`, no role. State changes are already announced by the existing text, which stays unchanged.
- **Aura:** `.ghost-aura` is a circle of 1.4 times the Ghost size, centered behind it, with a `radial-gradient`. Color and opacity come from the state class: idle `#CBBFE6` 16%, waiting `#FF9A4D` 42% (pulse 1.6 s), approved `#7DF29B` 40%, denied `#FF7A7A` 30%, expired none (`display: none`).
- **Motion** (CSS keyframes on `.ghost-body`): idle float 10 px per 3.2 s and a blink every 4.5 s (the blink scales the eyes group in y); waiting float per 1.8 s; approved one hop of 0.7 s with a slight overshoot; denied one head shake of 0.5 s; expired none, with `opacity: .55` on the whole Ghost.
- **Eye follow:** a `useEffect` registers `pointermove` and `touchmove` on `window` and, through a ref, sets the `transform` attribute (an SVG attribute, not a `style` attribute) of the eyes group to `translate(dx dy)`. The offset is the pointer direction relative to the Ghost center, clamped to a vector length of at most 3.2 units (`clampEye(dx, dy)`, a small pure function). No tracking in the approved and expired faces, which have no open eyes to move.
- **Reduced_Motion:** CSS sets `animation: none` for all Ghost classes under `@media (prefers-reduced-motion: reduce)`, so each state shows its final look. The eye effect checks `window.matchMedia?.('(prefers-reduced-motion: reduce)').matches` and does not register listeners when it is on (the optional call also covers jsdom, which has no `matchMedia`).

### Approval_Sheet moments

**Sheet structure.** `Sheet` renders the backdrop and then a `.sheet-frame`. The frame is fixed, non-scrolling and carries the positioning that `.sheet` has today (`position: fixed`, `left/right/bottom: 0`, `max-width`, `margin-inline: auto`, `z-index`). It holds two children: the adornments (`.sheet-adornments`, `position: absolute`, anchored to the frame's top edge, `pointer-events: none`) and the scrolling `.sheet` (now `position: relative`). `.sheet` keeps `max-height: 90vh` and `overflow-y: auto` and is never set to `overflow: visible`. The Ghost and the Shield sit in the frame, so the scrolling sheet does not clip them and they do not scroll with its content.

```tsx
<div className="sheet-backdrop" aria-hidden="true" />
<div className="sheet-frame">
  {adornments ? <div className="sheet-adornments" aria-hidden="true">{adornments}</div> : null}
  <div className={`sheet sheet-stack ${sheetClassName ?? ''}`}>…handle, children…</div>
</div>
```

**State mapping.** `GuardApproval` already has `decision` (`'approved' | 'denied' | undefined`, set to `'approved'` right after signing and before delivery), `after` (`sending | final | retryable | terminal`), `retryExpired`, `afterKind` (`after.kind`, but `'terminal'` when `retryExpired`), `expired` and `decided`. The new `delivered` flag is `decision === 'approved' && afterKind === 'final'`. The Ghost state is chosen in this order:

| Condition | Ghost state |
|---|---|
| `delivered` | approved |
| `decision === 'denied'` | denied |
| `afterKind === 'terminal'`, or `expired && !decided` | expired |
| otherwise (open, `sending`, or retryable and not past expiry) | waiting |

`decision` is not used alone: while sending or retryable the Ghost stays waiting, and on a terminal delivery failure it is expired. The Seal_Stamp renders only when `delivered`. A failed signature never sets `decision`, so it shows neither.

- **Entrance:** `.sheet-frame` gets `animation: sheet-in .55s cubic-bezier(.34,1.4,.64,1)` (slide up with a small bounce). The Ghost adornment `.sheet-ghost` is positioned `absolute` in `.sheet-adornments`, right side, above the top edge of the sheet, and runs `ghost-peek` with `animation-delay: .55s` and `animation-fill-mode: backwards`, so it appears after the frame lands.
- **Time_Bar:** `TimeBar({ remainingMs, totalMs })` renders `div.time-bar > div.time-bar-fill`. `totalMs` is `challenge.expiresAt - mountTime`, with `mountTime` taken once from `services.clock()` when the sheet mounts (a Challenge has no issue time, so the lifetime seen by the owner is used). The fill width is a class `time-bar-fill--N` with N = `round(remaining / total * 20)` (0 to 20, 5% steps), and `.time-bar-fill` has `transition: width 1s linear`. Twenty-one classes are written in CSS. This uses no `style` attribute. The class `time-bar--low` (red) is added when `remaining / total <= 0.2`. When expired, N is 0. The existing countdown text and `data-testid="approve-countdown"` stay.
- **Seal_Stamp:** shown when `delivered`. `SealStamp({ fingerprint })` draws `seal.svg` inline, with the Owner's short fingerprint (already in `fingerprint`, or the existing unknown text) as its `<text>`. `.seal-stamp` runs `seal-drop .55s` from `scale(2.3) rotate(-28deg)` with opacity 0 to `scale(1) rotate(-12deg)`. After it, the `.sheet` gets the class `sheet--thud` (via `sheetClassName`) for one `3px` down and back animation (delay .55 s, duration .25 s).
- **Shield:** shown in the adornments when `decision === 'denied'`. `Shield` draws `shield.svg` next to the Ghost and runs `shield-rise .45s` (translateY and fade). The Ghost shakes in the denied state.
- **Expired:** Ghost in the expired state (55% opacity, no aura, no motion). On request expiry the Time_Bar is at 0. A terminal delivery failure also gives the expired Ghost and no Seal_Stamp.
- **Lantern (optional):** when `inspection.hiddenFound`, `Ghost` gets `lantern` and draws `lantern.svg` held at its side. The `<pre data-testid="approve-purpose">` block gets a modifier class `purpose-sweep` that runs one soft warm light sweep (`background-position` animation on a gradient overlay, once). The warning and the acknowledgement stay as they are.

All new elements are decorative (`aria-hidden="true"`). The Seal_Stamp text is a repeat of the fingerprint already shown in `approve-from`, so it adds no information that is only visual.

### Identity

`<Ghost state="idle" />` is rendered inside the `ready` branch above the `PolicyNotice` and DID block, so the existing text and test ids are untouched. In the `loading` and `error` branches the Ghost is not shown.

### Icons and manifest

The four icon files are copied byte for byte from `docs/design/ghost/` over `apps/wallet/public/icons/`. In `vite.config.ts` the manifest `theme_color` and `background_color` are set to `#17141C`, and the `theme-color` meta in `index.html` is changed to the same value so the browser chrome matches. No other manifest field changes.

## Data Models

No stored data and no new persisted state. New transient values in `GuardApproval`:

```ts
const [mountedAt] = useState(() => services.clock()); // start of the visible lifetime
// totalMs = challenge.expiresAt - mountedAt; remainingMs = challenge.expiresAt - now
```

Pure helpers (in `Ghost.tsx` or a small `ghost-math.ts`): `clampEye(dx, dy, max = 3.2)` and `barStep(remainingMs, totalMs)` returning an integer 0 to 20 (0 when `totalMs <= 0`).

## Error Handling

- If `matchMedia` or `pointer` events are missing, the Ghost simply does not track the eyes.
- If `totalMs <= 0` or `remainingMs <= 0`, the Time_Bar is empty and red.
- A failed signature shows no Seal_Stamp and the Ghost stays waiting. While the approved response is sending or a failure is retryable, the Ghost stays waiting and there is no Seal_Stamp. A terminal delivery failure shows the expired Ghost and no Seal_Stamp.
- The art adds no network request, so an offline Wallet shows it unchanged.

## Testing Strategy

Property-based testing does not apply: the work is UI rendering, CSS and motion, and the constraints forbid new property tests. Use example-based tests with Vitest and Testing Library, and keep every existing test.

- `Ghost`: each of the five states renders its class (`ghost--<state>`), its face group, `aria-hidden`, and no external reference (`https?:`, `<image`, `href=`); expired has no visible aura class. Update only the `Illustration` ghost expectations if they check the old shape (the current tests check attributes only and keep passing).
- `clampEye` and `barStep`: a few example cases (zero, at the limit 3.2, beyond the limit, 20% boundary, `totalMs <= 0`).
- `Sheet`: the Ghost and Shield render inside `.sheet-frame` and outside `.sheet`; `.sheet` keeps `max-height: 90vh` and `overflow-y: auto` in `theme.css` and has no `overflow: visible`.
- `GuardApproval` examples: waiting Ghost while open, while sending and while retryable; Seal_Stamp and approved Ghost only after delivery succeeds (`after.kind === 'final'`), with the fingerprint text; no Seal_Stamp after a failed signature; expired Ghost and no Seal_Stamp after a terminal delivery failure; Shield and denied Ghost after deny; expired Ghost and an empty Time_Bar after expiry; `time-bar--low` at 20% or less; Lantern class only when hidden characters are flagged. Existing countdown, gate and passkey tests must pass unchanged.
- `inline-style.property.test.ts` runs unchanged and must pass.
- A small test (or a check in `theme.test.tsx`) that `theme.css` contains a `prefers-reduced-motion: reduce` block that sets `animation: none` for the Ghost classes.
- Icons and manifest: a check that the manifest colors are `#17141C` and the four icon files match the sources.

Validation is limited to the Wallet test script (`pnpm --filter @trick-or-trust/wallet test`) and the Wallet typecheck script. The Wallet build is not run, and nothing is committed.
