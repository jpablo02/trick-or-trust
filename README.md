<p align="center">
  <img src="docs/design/ghost/ghost.svg" alt="The Trick or Trust ghost, the Wallet's bodyguard" width="110">
</p>

<h1 align="center">Trick or Trust</h1>

<p align="center"><b>Give your Kiro agent superpowers: it can spend money for you, and you stay in control with your fingerprint.</b></p>

Trick or Trust lets an AI agent prove **who it works for** and **what it is allowed to do**, so its owner, and the shops it talks to, can tell a trusted agent from an impostor. Testnet only: no real money moves.

> Built for the Kiroween 2026 hackathon, category **Frankenstein**: passkeys, verifiable credentials, Kiro agents, Telegram and x402 stablecoin payments, stitched into one trust chain.

## See it work

Real screenshots from a physical Android phone, on the public deployment, with test USDC on Base Sepolia.

<table>
  <tr>
    <td align="center" width="20%"><img src="docs/screens/1-pocket.png" alt="Home: the agent's pocket and today's budget"></td>
    <td align="center" width="20%"><img src="docs/screens/2-request.png" alt="Home: the ghost announces a new request"></td>
    <td align="center" width="20%"><img src="docs/screens/3-approve.png" alt="Approve or Deny with your passkey"></td>
    <td align="center" width="20%"><img src="docs/screens/5-denied.png" alt="After Deny: the agent was told not to retry"></td>
    <td align="center" width="20%"><img src="docs/screens/4-purchases.png" alt="Purchases read from the public chain"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>1.</b> What your agent has, and what it may spend today.</sub></td>
    <td align="center"><sub><b>2.</b> It asks for more than its limit. The ghost calls you.</sub></td>
    <td align="center"><sub><b>3.</b> You decide, and your fingerprint signs it.</sub></td>
    <td align="center"><sub><b>4.</b> You say no. The agent is told not to retry.</sub></td>
    <td align="center"><sub><b>5.</b> Every purchase, from the public chain.</sub></td>
  </tr>
</table>

## Summary for judges

| | |
|---|---|
| **The problem** | An agent obeys whoever controls its chat. If someone takes your Telegram, they can tell your agent to spend your money. Shops cannot tell whose agent they are talking to. |
| **What we built** | A Wallet (PWA on your phone), a Guard (a Kiro hook), a Registry, a Relay and a Gatekeeper that a shop puts in front of its x402 paywall. |
| **What you can see working** | Your agent pays a shop by itself inside the limits you signed. Above a limit, your phone asks for your fingerprint: Approve pays once, Deny stops it. You can take the agent's access back with one tap. |
| **Live, public, free to open** | Wallet: https://trickortrust.pablodrum.xyz · Registry: https://registry.pablodrum.xyz · Library (demo shop): https://library.pablodrum.xyz |
| **Network** | Base Sepolia testnet and its test USDC. Never mainnet. |
| **Kiro usage** | 18 specs (including bugfix specs), 3 steering files, the Guard as Kiro hooks for the IDE, CLI and Crew, an MCP server for payments, Kiro Crew with Telegram, and property-based tests. See [docs/kiro-usage.md](docs/kiro-usage.md). |
| **License** | MIT |

## How it works

1. **You** create a key in the Wallet. Only your fingerprint or face opens it (WebAuthn passkey with PRF).
2. The **Registry** checks you with a GitHub login and gives your Wallet a *person credential*.
3. You **pair** your agent once: it shows a QR, your Wallet signs a *binding* ("this agent is mine") and a *mandate* ("up to 0.02 USDC per payment, 0.5 per day, only at this shop"). You compare fingerprints on your PC to be sure nobody slipped in between.
4. When the agent buys from an x402 shop, the **Gatekeeper** asks for a proof chain (your credential, the binding and the mandate) and checks it before accepting any payment.
5. **Inside the limits** the agent pays by itself. **Above a limit, or at a shop with no mandate**, the Guard sends an approval to your phone. You Approve or Deny with your fingerprint.
6. You can **take back access** from the Wallet at any time. The shop refuses the agent from then on.

Identity and limit decisions are plain deterministic code with property-based tests, never an LLM. Everything fails closed.

## Try it

**Look around (2 minutes, no install):**

1. Open the Wallet on a phone: https://trickortrust.pablodrum.xyz and install it (browser menu, "Install app").
2. Tap **Create my key** and confirm with your fingerprint or screen lock.
3. Open https://registry.pablodrum.xyz on a computer, sign in with GitHub, and scan the QR it shows with the Wallet's **Scan** screen to get your person credential.
4. Browse the demo shop: https://library.pablodrum.xyz (prices are in test USDC).

**Run the agent side (needs Node 22 and pnpm):**

```
pnpm install
pnpm build
pnpm ttt-doctor
```

Set up the Guard and the payment tool by following [packages/guard/README.md](packages/guard/README.md) and [packages/pay/README.md](packages/pay/README.md). Then pair your agent with `node packages/pay/dist/bin/ttt-pay.js connect --counterparty https://library.pablodrum.xyz`, scan the QR from the Wallet, compare the fingerprints and type `y`.

A local end-to-end walkthrough is in [docs/local-e2e.md](docs/local-e2e.md).

## What is in the repository

| Path | What it is |
|---|---|
| `apps/wallet` | The Wallet PWA (React, Vite, WebAuthn). Holds your key, signs, shows approvals. |
| `apps/registry` | Issues the person credential after a GitHub login. Hosts the revocation list that your Wallet signs. |
| `apps/relay` | Carries challenges and answers between the agent's PC and your phone. It is not trusted: nothing depends on it. |
| `apps/gatekeeper` | The Lab Library, a demo x402 shop with the Gatekeeper in front of it. |
| `packages/seal` | The deterministic core: issues, signs and verifies credentials. |
| `packages/guard` | The Kiro hook that blocks sensitive actions until the owner signs. Install in the IDE, CLI or Crew. |
| `packages/pay` | An MCP server with one tool, `pay_x402`, that pays within the mandate and asks the owner otherwise. |
| `packages/revocation` | Verifies and caches the owner's revocation list. |
| `.kiro/` | Specs, steering and the project's Kiro configuration. |
| `docs/` | Threat model, Kiro usage log, design references and the end-to-end guide. |

## Built with Kiro

- **Specs:** every package started as a spec (requirements, design, tasks) in [`.kiro/specs`](.kiro/specs), including bugfix specs. Tasks were run one at a time from `tasks.md`.
- **Steering:** [`.kiro/steering`](.kiro/steering) holds the product rules (fail closed, deterministic decisions, testnet only), the tech stack and the monorepo layout.
- **Hooks:** the Guard is a Kiro hook. Ready-made configs for the IDE, CLI and Crew are in [`packages/guard/hooks`](packages/guard/hooks). Two small development hooks live in [`.kiro/hooks`](.kiro/hooks): they block `git push --force` and `npx` while we work on this repository.
- **MCP:** `ttt-pay` is an MCP server used by Kiro Crew.
- **Kiro Crew + Telegram:** the agent runs in Crew and talks through Telegram. A hijacked chat cannot approve anything without the owner's fingerprint.
- **Property-based testing:** the security rules are written as fast-check properties (wrong signer always rejected, reused nonce always rejected, limits never exceeded, and more).

The full log, feature by feature, is in [docs/kiro-usage.md](docs/kiro-usage.md).

## What real tests on a real phone found

We tested the public deployment on a physical Android phone and found three bugs that no automated test had caught: a public test facilitator that ran out of gas, a rate limit that was shared by every visitor behind a reverse proxy, and a render loop that only happened in the production build. Each was fixed, and the render loop got a regression test.

A last round of phone tests, including a narrow 360 px screen, found three layout bugs: the ghost's speech bubble was cut off at the top of the approval sheet, a screen opened still scrolled from the previous tab, and the "new version" notice covered the whole screen. Each one was fixed and now has a test.

## Tests

**4,593 tests pass across 556 test files, with 0 failures** (run on 2 Dec 2026 with `pnpm test`). Fifteen more are skipped by default because they need live services.

| Package | Tests passing |
|---|---|
| `apps/wallet` | 1,353 |
| `packages/guard` | 1,323 |
| `packages/seal` | 518 |
| `packages/pay` | 514 |
| `tools/doctor` | 304 |
| `apps/gatekeeper` | 227 |
| `apps/registry` | 164 |
| `apps/relay` | 121 |
| `packages/revocation` | 37 |
| `tools/mcp-probe`, `tools/x402-spike`, `tools/gatekeeper-e2e` | 32 |

```
pnpm test
pnpm typecheck
```

## Safety notes

- Testnet only. The code and docs refuse mainnet and real funds.
- No secrets are in the repository. Settings live in files outside it (see the `.env.example` files).
- `packages/seal/src/testing/fixtures/node-baseline.json` contains throwaway test keys used by the Seal's tests. They have no value.
- Third-party services (a GitHub login, Telegram, an x402 facilitator and Base Sepolia) are used under their public terms. Their names are descriptive only.

## Check your setup

Run the Doctor from the repository root. It checks your tools, build output, settings files, agent key, Kiro Crew hooks and the last Guard decisions. It only reads, and it never prints a secret.

```
pnpm ttt-doctor
```

Add `--online` to also check the running services. Each failed check prints a `fix:` line that tells you what to do. The command is called `ttt-doctor` because `pnpm doctor` is a built-in pnpm command.

## AI assistance disclosure

All product code in this repository was written with Kiro (the IDE and Kiro Crew), from specs, steering and hooks. Kiro itself runs on Claude models.

A separate tool, Claude Code, was used **outside the product code**: for visual reference mockups (`docs/design`), code review, diagnosis of the live deployment, and drafting documentation such as this README. The owner reviewed and approved every change, and Kiro implemented every screen and fix from those references.

## License

MIT. See [LICENSE](LICENSE).
