---
{
  "title": "A hijacked chat account",
  "shelf": "keeping-your-agent-safe",
  "summary": "If a thief takes your chat account, the bot's own prompt in that chat proves nothing. Ask the owner on a separate device.",
  "sources": [
    { "file": "docs/threat-model.md", "where": "Scenario: hijacked Telegram account" },
    { "file": "docs/threat-model.md", "where": "Why approval mode `auto` is recommended" },
    { "file": ".kiro/steering/product.md", "where": "The problem" }
  ],
  "reviewed": true
}
---
# A hijacked chat account

## The problem

A bot that trusts whoever controls the chat account obeys a thief who steals that account. A prompt in the same chat, such as "may I run this?", is answered by whoever holds the account, so it proves nothing about who the owner is.

## One defense: ask the owner's device

Trick or Trust is one way to do this, not the only one. Its Guard hook intercepts a sensitive call, creates a challenge with a nonce and an expiry, and sends an approval link to the owner's own phone. The owner approves with a passkey-unlocked key on that device. A thief with only the chat account has no owner key, so no valid signature arrives, the challenge expires and the call is denied.

In that setup, the project recommends Crew's approval mode `auto` on the owner's channel. Crew's built-in prompt would add a second, weaker prompt within the attacker's reach, and the Guard decides.

## What it does not cover

If the thief steers the bot to a pre-approved tool, or switches agent with `/agent`, the Guard is not involved. Without an administrator-set governance ceiling, the Guard is a strong control for gated calls and a partial one for the whole agent.

## Takeaway

Do not treat a chat message as proof of identity. Check which tools skip your approval step.
