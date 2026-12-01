# Requirements Document

## Introduction

The Wallet mascot gets new art, five states, an aura, and a set of moments on the approval sheet, as described in `docs/design/ghost/GHOST.md`. The art comes from the SVG and PNG files in `docs/design/ghost/`. This feature changes looks and motion only. Flows, texts, the countdown logic, the acknowledgement gate and the passkey flow stay as they are.

Scope is `apps/wallet` only.

## Glossary

- **Wallet**: The installable PWA in `apps/wallet`.
- **Ghost**: The Wallet mascot, drawn inline from `ghost.svg` and `ghost-faces.svg`, in one of five Ghost_States.
- **Ghost_State**: One of idle, waiting, approved, denied, expired, each with its own face, motion and Aura as listed in `GHOST.md`.
- **Aura**: The soft radial glow behind the Ghost, about 1.4 times the Ghost's size, colored by Ghost_State.
- **Approval_Sheet**: The bottom sheet built from `GuardApproval.tsx`, for command and payment requests.
- **Sheet_Frame**: A fixed, non-scrolling element that holds the Adornments and the Sheet. It is the element that slides up when the Approval_Sheet opens.
- **Sheet**: The `.sheet` element inside the Sheet_Frame. It has `max-height: 90vh` and `overflow-y: auto`, so long content scrolls inside it.
- **Adornments**: The peeking Ghost and the Shield, drawn in the Sheet_Frame outside the Sheet.
- **Delivered**: The state in which the approved response was sent and accepted, that is, the delivery result has `after.kind === 'final'` with `decision` `'approved'`.
- **Time_Bar**: A thin bar under the meta line of the Approval_Sheet that shrinks over the request lifetime.
- **Seal_Stamp**: The wax seal from `seal.svg` shown on the Approval_Sheet after a successful signature, with the Owner's short fingerprint as its text.
- **Shield**: The shield from `shield.svg` shown when the owner denies.
- **Lantern**: The lantern from `lantern.svg`, held by the Ghost when the Guard flagged hidden characters.
- **Reduced_Motion**: The `prefers-reduced-motion: reduce` setting.
- **Inline_Style**: A `style` attribute on a JSX element or an HTML string, or a `style` prop.

## Requirements

### Requirement 1: Ghost art, states and aura

**User Story:** As an owner, I want a friendly ghost that shows what is going on, so that the Wallet feels alive and I can read the state at a glance.

#### Acceptance Criteria

1. THE Wallet SHALL draw the Ghost inline from the art in `ghost.svg` and `ghost-faces.svg`, using no external asset and no new runtime dependency.
2. THE Wallet SHALL show the Ghost in the idle Ghost_State above the identity card on the Identity screen.
3. THE Ghost SHALL show for each Ghost_State the face, motion and Aura color listed in the States table of `GHOST.md`.
4. WHILE the Ghost_State is expired, THE Ghost SHALL render at 55% opacity with no motion and no Aura.
5. WHEN the pointer or a finger moves, THE Ghost SHALL move its eyes toward it by at most 3.2 units of the 96-unit grid.
6. WHILE Reduced_Motion is on, THE Wallet SHALL show each Ghost_State in its final look, with no animation and no eye movement.

### Requirement 2: Approval sheet moments

**User Story:** As an owner, I want the approval sheet to react to my choices, so that I see clearly when something is signed, denied or expired.

#### Acceptance Criteria

1. THE Approval_Sheet SHALL show a Ghost of about 60 px peeking over the top edge of the Sheet, centered horizontally on that edge, for both command and payment requests. WHEN the request is denied, THE Approval_Sheet SHALL show the Shield just left of the Ghost.
2. WHEN the Approval_Sheet opens, THE Sheet_Frame SHALL slide up with a small bounce of about 0.55 s, and the Ghost SHALL peek in after the Sheet_Frame lands.
3. WHILE the request is open, while the approved response is being sent, or while a failed delivery is retryable, THE Ghost SHALL be in the waiting Ghost_State.
4. THE Approval_Sheet SHALL show the Time_Bar under the meta line, shrinking over the real request lifetime, and SHALL keep the existing countdown text.
5. WHEN 20% or less of the request lifetime remains, THE Time_Bar SHALL turn red.
6. WHEN the approved response becomes Delivered, THE Approval_Sheet SHALL show the Seal_Stamp dropping from 2.3 times size and -28 degrees to 1 time size and -12 degrees in about 0.55 s, then move 3 px down and back, and the Ghost SHALL enter the approved Ghost_State.
7. IF the signature does not succeed, or the approved response is not Delivered, THEN THE Approval_Sheet SHALL show no Seal_Stamp and THE Ghost SHALL NOT be in the approved Ghost_State.
8. WHEN the owner denies the request, THE Approval_Sheet SHALL raise the Shield next to the Ghost in about 0.45 s, and the Ghost SHALL enter the denied Ghost_State.
9. WHEN the request expires, THE Ghost SHALL enter the expired Ghost_State and THE Time_Bar SHALL be empty.
10. THE Approval_Sheet SHALL keep the passkey flow, the countdown logic, the acknowledgement gate, the texts, and the Approve and Deny buttons unchanged.
11. WHEN the delivery of the approved response ends in a terminal failure, THE Ghost SHALL enter the expired Ghost_State and THE Approval_Sheet SHALL show no Seal_Stamp.
12. THE Wallet SHALL keep the `decision` value `'approved'` set right after signing and before delivery, and SHALL decide the approved Ghost_State and the Seal_Stamp only from the Delivered state, not from `decision` alone.
13. THE Sheet SHALL keep `max-height: 90vh` and `overflow-y: auto`, and THE Wallet SHALL NOT set `overflow: visible` on the Sheet.
14. THE Approval_Sheet SHALL render the Adornments in the Sheet_Frame outside the Sheet, so that the scrolling Sheet does not clip them and they do not scroll with its content.

### Requirement 3: App icons and splash

**User Story:** As an owner who installs the Wallet, I want the new ghost icon and a dark splash screen, so that the installed app matches the new look.

#### Acceptance Criteria

1. THE Wallet SHALL replace `icon-192.png`, `icon-512.png` and `maskable-512.png` in `apps/wallet/public/icons/` with the files of the same names from `docs/design/ghost/png/`.
2. THE Wallet SHALL replace `apps/wallet/public/icons/icon.svg` with `docs/design/ghost/icon.svg`.
3. THE Wallet SHALL set the manifest `background_color` and `theme_color` to `#17141C`.

### Requirement 4: Rules and verification

**User Story:** As a maintainer, I want the polish to leave the Wallet's behavior and checks untouched, so that the security guarantees still hold.

#### Acceptance Criteria

1. THE Wallet SHALL apply all new styling and animation through CSS classes in CSS files, with no new Inline_Style.
2. THE Wallet SHALL keep the existing inline-style test passing.
3. THE Wallet SHALL add no new property-based test.
4. THE Wallet SHALL pass the Wallet test and typecheck scripts, SHALL update only the tests that check the old ghost art, and SHALL keep every existing test in the test suite without deleting any.
5. WHERE the Guard flagged hidden characters, THE Approval_Sheet SHALL show the Ghost holding the Lantern and one soft warm light sweep across the command, and SHALL keep the existing warning and acknowledgement unchanged (optional).
