# Ghost polish: visual reference

Visual reference for the Wallet mascot. The SVG files here are art only. The app code and animations are written in the Wallet.

## Files

| File | What it is |
|---|---|
| `ghost.svg` | The ghost body and its idle face (96×96). It replaces the current flat ghost. |
| `ghost-faces.svg` | Face parts for five states: idle, waiting, approved, denied, expired. They use the same coordinates as `ghost.svg`. |
| `seal.svg` | Wax seal shown after a successful signature. The bottom text is the Owner's short fingerprint. |
| `shield.svg` | Shield raised when the Owner denies. |
| `lantern.svg` | Lantern for commands with hidden characters (optional). |
| `icon.svg` | App icon, 512×512 full bleed. The ghost stays inside the maskable safe zone. |

## Where the ghost appears

The ghost is defined today but not shown on any screen.

1. **Identity:** the ghost in idle, above the identity card.
2. **Approval sheet** (command and payment): a small ghost (about 60 px) peeks over the top edge of the sheet, centered. The Shield sits just left of it, and a speech bubble with a short line appears above it after a decision.

## States

| State | Face | Motion | Aura behind the ghost |
|---|---|---|---|
| idle | idle | Floats up and down 10 px every 3.2 s. Blinks every 4.5 s. | Lavender `#CBBFE6`, 16% |
| waiting (approval open) | waiting | Floats faster, every 1.8 s. | Orange `#FF9A4D`, 42%, gently pulsing every 1.6 s |
| approved (signature succeeded) | approved (^ ^) | One happy hop (0.7 s, slight overshoot). | Green `#7DF29B`, 40% |
| denied | denied | Shakes its head once (0.5 s). | Red `#FF7A7A`, 30% |
| expired | expired | No motion. Whole ghost at 55% opacity. | None |

- The eyes follow the pointer or finger, moving at most 3.2 units in the 96 grid.
- The aura is a soft radial glow, about 1.4× the ghost's size.

## Approval sheet moments

- **Sheet entrance:** slides up with a small bounce (about 0.55 s). The ghost peeks in after it lands.
- **Time left:** a thin bar under the meta line shrinks over the real request lifetime. It turns red in the last 20%. The existing countdown text stays.
- **Approve:** the passkey flow is unchanged. The seal shows only after the signature succeeds. It drops onto the sheet, from 2.3× and −28° to 1× and −12°, in about 0.55 s. The sheet then moves 3 px down and back. The seal text is the Owner's short fingerprint.
- **Deny:** the shield rises next to the ghost (0.45 s) and the ghost shakes its head.
- **Expired:** the ghost dims and the bar is empty.
- **Hidden characters (optional):** when the Guard already flagged hidden characters, the ghost holds the lantern and a soft warm light sweeps once across the command. The existing warning and acknowledgement stay exactly as today.

## App icon and splash

- The PNGs are ready in `png/` (`icon-192.png`, `icon-512.png`, `maskable-512.png`, exported from `icon.svg`). Copy them over the files in `apps/wallet/public/icons/`.
- Set the manifest `background_color` and `theme_color` to `#17141C`, so the Android splash shows the ghost on the dark background.

## Rules

- When "reduce motion" is on, there is no animation and each state shows its final look.
- No new runtime dependencies or external assets, and no new inline styles.
- No change to flows, texts, the countdown logic, the acknowledgement gate or the passkey flow. The Approve and Deny buttons stay as they are.
