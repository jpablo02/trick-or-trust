---
inclusion: always
---

# Project structure: Trick or Trust

```
/.kiro/            Kiro specs, steering and hooks (must stay committed, never in .gitignore)
/packages/
  seal/            Core: issue, sign, verify credentials (binding, mandate, person). Pure, deterministic, property-tested
  guard/           Hook scripts for Kiro/Crew PreToolUse: intercept sensitive actions, ask the Seal, request owner approval
  revocation/      Verifier-side edge code for owner-signed revocation lists: fetch, verify, cache with anti-rollback, and sync to the Guard file. Depends only on the Seal; HTTP client and file system are injected
  pay/             Payment tool for the agent: MCP server (ttt-pay) that pays x402 URLs within mandate limits (testnet only), plus the ttt-pay CLI (keygen, mandate receive)
/apps/
  wallet/          PWA on the owner's phone: keys (passkey-protected), credentials, approvals, revocation. Also hosts the guided tour
  registry/        Issuer service: verifies a person and issues person credentials (OID4VCI)
  gatekeeper/      The Lab Library (a demo x402 shop) and its Gatekeeper, the verifier in front of it. The agent's presentation travels over HTTP. Testnet only
/crew/             Kiro Crew app/bot configuration for the owner's agent
/docs/             Threat model, architecture diagram, Kiro usage writeup
README.md          What it is, how to try it (public URL), how to install it in your own Kiro
LICENSE            MIT
```

## Rules
- One Kiro spec per package/app (`seal`, `guard`, `wallet`, `registry`, `gatekeeper`, `crew`).
- `packages/seal` has no network or UI code; apps depend on it, never the other way around.
- `packages/pay` depends on `packages/seal` and reuses exports of `packages/guard`; neither of them depends on `packages/pay`.
- Tests live next to the code (`*.test.ts`); property-based tests in `*.property.test.ts`.
- Shared types (credential shapes, mandate limits) live in `packages/seal/src/types.ts`.
- Document every Kiro feature used (specs, hooks, steering, MCP, Crew, PBT) in `docs/kiro-usage.md` as we go.
