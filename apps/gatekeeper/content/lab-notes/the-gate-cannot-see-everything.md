---
{
  "title": "The gate cannot see everything",
  "shelf": "lab-notes",
  "summary": "A hook on the permission gate only covers calls that reach the gate. Pre-approved tools and agent switching skip it.",
  "sources": [
    { "file": "docs/threat-model.md", "where": "Pre_Approved_Tools are not covered" },
    { "file": "docs/threat-model.md", "where": "Switching with `/agent` to a broader `allowedTools` bypasses the Guard" }
  ],
  "reviewed": true
}
---
# The gate cannot see everything

The Guard in this project is a `PreToolUse` hook in Kiro Crew. It runs at the Crew permission gate and fails closed: any exit code other than 0, a crash or a timeout blocks the tool call.

## What we learned

A tool that is pre-approved never reaches the gate, so the hook never sees it. A tool is pre-approved when it is listed in the `allowedTools` of the running agent, or when it belongs to an MCP server with `autoApprove` while the Crew setting `mcp.honour_auto_approve` is on.

Crew's default agent pre-approves `web_fetch`, `web_search` and the whole `@kirocrew-core` server, which includes `send_message`. Someone who controls the chat could make the agent fetch a URL, search or send a message with no signature.

A second gap: a chat user can switch the running agent with `/agent`. If the target agent has a broader `allowedTools` list, its tools become pre-approved and skip the hook. The hook cannot detect this, because it only sees calls that reach the gate.

## What we did about it

The project's own agent spec lists only read-only tools in `allowedTools` and declares no MCP `autoApprove`, so state-changing calls stay on the gated path. A test fails if the spec grows a tool outside the read-only list. This reduces the gap only when the bot actually runs with that spec.

The only control that closes both gaps is a governance ceiling: an administrator-controlled Crew setting that limits which agents and tools a user may use. The owner, or a thief acting as the owner in chat, cannot set it.

## Takeaway

List what your hook cannot see, next to what it can.
