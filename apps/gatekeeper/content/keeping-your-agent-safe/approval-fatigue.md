---
{
  "title": "Approval fatigue",
  "shelf": "keeping-your-agent-safe",
  "summary": "An agent that asks again and again can wear its owner down. Limit repeats and bursts in code.",
  "sources": [
    { "file": "docs/threat-model.md", "where": "Approval fatigue" },
    { "file": "docs/threat-model.md", "where": "Residual risks" }
  ],
  "reviewed": true
}
---
# Approval fatigue

## The threat

Approval fatigue, also called MFA fatigue or push bombing, means asking the owner again and again until they approve out of habit or annoyance. A compromised or prompt-injected agent can do it by repeating an action the owner ignored or denied, or by sending many slightly different calls so each one is a new request. One tired approval of a harmful action is enough for the attacker.

## One defense: limits in plain code

Trick or Trust's Guard uses these, with no LLM in the decision:

- A retry cooldown per action (default 600 seconds). After a denial, the same action is denied at once and nothing is sent to the owner. The action key ignores descriptive free-text fields and shell whitespace, so rewriting the explanation does not reset it.
- A burst limit across all actions (default 3 active denials). Above it, every sensitive call is denied and nothing is sent to the owner.
- A signed decline from the owner's phone, which only shortens the wait and never grants anything.
- Deny reasons that tell the agent not to retry on its own.

## What stays open

- Changing the executed content, such as a different command or argument, is a new action and gets a normal request. The burst limit is the control for that.
- A request spaced just beyond the cooldown and burst window is a normal request. The owner still decides each one.
- Someone with write access to the agent's store can delete the denial record and reset the limits. That attacker already controls the machine.

## Takeaway

Count denials, not only approvals, and do not let the agent suggest asking again.
