---
{
  "title": "Hidden text in approval requests",
  "shelf": "keeping-your-agent-safe",
  "summary": "Invisible characters and long commands can make an approval screen show something different from what runs.",
  "sources": [
    { "file": "docs/threat-model.md", "where": "Hidden commands in approval requests (Trojan Source and hidden tail)" },
    { "file": "docs/threat-model.md", "where": "Threats" },
    { "file": "docs/threat-model.md", "where": "Mitigations" }
  ],
  "reviewed": true
}
---
# Hidden text in approval requests

A signature check can be correct while the owner still approves something they never read. The weak point is what the owner can see.

## Threats

- Trojan Source: Unicode format characters (category `Cf`) change how text displays without changing what it does. Bidirectional controls can reorder a command on screen, and zero-width characters and the byte order mark can be invisible.
- Hidden tail: a long command is cut to fit a length limit. If only the start is shown, the dangerous part sits at the end.
- Hidden middle: a head and tail view can still hide a dangerous middle.
- Habitual approval: a warning alone does not stop an owner who approves out of habit.

## What Trick or Trust does about it

These are one project's measures, not a complete answer:

- Control characters are removed and each `Cf` character is shown as an escape such as `<U+202E>` before the length limit is applied.
- A command over the limit is shown as its start, a marker and its end.
- The Wallet re-escapes `Cf` characters itself, so it does not trust the Guard, and it shows the text in a monospace block, never as HTML.
- When the text is shortened or has hidden characters, Approve stays disabled until the owner ticks an acknowledgement. Deny stays enabled.

## What stays open

The middle of a long command is still not shown. An owner who ticks without care can still approve a harmful command. Look-alike letters from other scripts are visible characters, so they are shown as they are.
