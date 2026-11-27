---
{
  "title": "What our live probe found",
  "shelf": "lab-notes",
  "summary": "On 2026-11-26 we measured how Kiro Crew 0.13.1 and Kiro IDE 1.5.11 name MCP tools, match hooks, time out tools and run hooks on Telegram turns.",
  "sources": [
    { "file": "docs/threat-model.md", "where": "Live verification record (probe)" },
    { "file": ".kiro/specs/agent-payments/design.md", "where": "Live probe in Kiro Crew and Kiro IDE (to run before the dependent tasks)" }
  ],
  "reviewed": true
}
---
# What our live probe found

## The setup

On 2026-11-26 we ran a small probe: an MCP server with probe tools and probe hooks (`tools/mcp-probe`). The versions were Kiro Crew 0.13.1 (win32-x64, KAS backend) and Kiro IDE 1.5.11 (Kiro Agent 0.66.123). Every step of the probe ran, including a control test.

## How MCP tools are named and matched

- In the hook input, an MCP tool is titled `@<server>/<tool>`, for example `@ttt-pay/probe_url`. There is no separate server field, and a URL argument appears only in `tool_input`, never in the title.
- A hook matcher is a glob against that title only. For the `ttt-pay` server only `*` fired. `ttt-pay`, `@ttt-pay`, `ttt-pay*` and `*trick-or-trust*` did not, even when the URL contained `trick-or-trust`. In the control test, `*trick-or-trust*` did match the server `trick-or-trust-probe`.

## Hooks on Telegram turns

Hooks-page PreToolUse hooks fired for MCP tools on Telegram turns in Crew 0.13.1. At the time, the Crew documentation said these hooks do not run on messaging turns. This was measured on one machine with one agent, on 2026-11-26. Re-run the probe after every Crew upgrade before relying on it.

## Approval modes

Crew showed no approval prompt of its own for MCP tools in any of its four modes (Normal, Lecturas, Confianza, YOLO). The Guard still denied the probe call in all four, including YOLO.

## Tool timeout

Probe calls that slept 30, 55, 65, 125 and 305 seconds all returned, in Crew and in the IDE. The MCP tool timeout was at least 305 s in both. The payment tool uses 305 s as its default for that reason.

## Takeaway

Measure the host's behaviour instead of assuming it, write down the version and the date, and measure again after an upgrade.