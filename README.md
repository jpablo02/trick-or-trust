<p align="center">
  <img src="docs/design/ghost/ghost.svg" alt="The Trick or Trust ghost, the Wallet's bodyguard" width="110">
</p>

<h1 align="center">Trick or Trust</h1>

<p align="center"><b>Your Kiro agent can spend money and run commands for you. You stay in control with your fingerprint.</b></p>

An agent obeys whoever controls its chat or session. Whoever gets in can make it spend your money or run dangerous commands. Trick or Trust puts your phone in the way: inside the limits you signed, the agent acts by itself. Anything beyond them waits for your fingerprint. Shops can also tell whose agent they are talking to.

It runs on testnet by design for this hackathon: no real money moves. Moving to real money would be a deliberate step, not a switch (payments are pinned to Base Sepolia).

> Built for the Kiroween 2026 hackathon, category **Frankenstein**: passkeys, verifiable credentials (OID4VCI 1.0 and SD-JWT VC), Kiro agents and x402 stablecoin payments, stitched into one trust chain.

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
| **The problem** | An agent obeys whoever controls its chat or session. They can make it spend your money or run dangerous commands. Shops cannot tell whose agent they are talking to. |
| **What we built** | A Wallet (PWA on your phone), a Guard (a Kiro hook), a Registry, a Relay and a Gatekeeper that a shop puts in front of its x402 paywall. |
| **What you can see working** | Your agent pays a shop by itself inside the limits you signed. Above a limit, your phone asks for your fingerprint: Approve pays once, Deny stops it. You can take the agent's access back with one tap. |
| **Live, public, free to open** | Wallet: https://trickortrust.pablodrum.xyz · Registry: https://registry.pablodrum.xyz · Library (demo shop): https://library.pablodrum.xyz |
| **Network** | Base Sepolia testnet and its test USDC, by design for this hackathon. |
| **Kiro usage** | 18 specs (including bugfix specs), 3 steering files, the Guard as Kiro hooks for the IDE, CLI and Crew, an MCP server for payments, Kiro Crew, and property-based tests. See [docs/kiro-usage.md](docs/kiro-usage.md). |
| **License** | MIT |

## How it works

1. **You** create a key in the Wallet. Only your fingerprint or face opens it (WebAuthn passkey with PRF).
2. The **Registry** checks you with a GitHub login and gives your Wallet a *person credential* (OID4VCI 1.0, SD-JWT VC).
3. You **connect** your agent once: it shows a QR, your Wallet signs a *binding* ("this agent is mine") and a *mandate* ("up to 0.02 USDC per payment, 0.1 per day, only at this shop"). You compare fingerprints on your PC to be sure nobody slipped in between.
4. When the agent buys from an x402 shop, the **Gatekeeper** asks for a proof chain (your credential, the binding and the mandate) and checks it before accepting any payment.
5. **Inside the limits** the agent pays by itself. **Above a limit, at a shop with no mandate, or for a sensitive command**, the Guard sends an approval to your phone. You Approve or Deny with your fingerprint.
6. You can **take back access** from the Wallet at any time. The shop refuses the agent from then on.

Identity and limit decisions are plain deterministic code with property-based tests, never an LLM. Everything fails closed.

## Try it

### 1. See it work (2 minutes, no install)

1. On a phone, open https://trickortrust.pablodrum.xyz and install it (browser menu, "Install app").
2. Tap **Create my key** and confirm with your fingerprint or screen lock.
3. On a computer, open https://registry.pablodrum.xyz and sign in with GitHub. Scan the QR it shows with the Wallet's **Scan** screen. Then tap **Get my credential**.

You now hold a person credential. The Wallet is ready for an agent.

### 2. Install the agent

This part takes longer, so it has its own step-by-step guide: **[docs/INSTALL.md](docs/INSTALL.md)**. Each step gives the exact command, what you should see, and what to do if it fails. Tested on Windows 11.

You will need Node 22 or newer, pnpm, git, Kiro Crew, a Telegram bot, and the Wallet from step 1. The guide walks you through:

1. Clone the repository, then run `pnpm install` and `pnpm build`.
2. Create a Telegram bot with @BotFather (a couple of minutes). Today the Guard's settings require it. Approvals reach your phone as a push notification first, and Telegram is the fallback and the history.
3. Create `guard.env` with the public Relay (`https://relay.pablodrum.xyz`), the Wallet URL and your bot.
4. Create the agent's key (`init`) and its payment key (`keygen`), and get test USDC.
5. Connect the agent to your Wallet with `ttt-pay connect`: one QR code and one fingerprint.
6. Plug the Guard hooks and `ttt-pay` into Kiro Crew. Without the hooks, the Guard does not run.

Then try a command, a payment inside your limits and one above them, and check everything with `pnpm ttt-doctor`.

The Library is the demo shop: a paywall that an agent reads. A browser only sees its catalog and ledger. The content is read by your agent, and that is where the limits and the fingerprint come in.

### 3. Optional and advanced

- Full local walkthrough: [docs/local-e2e.md](docs/local-e2e.md)
- Check your setup at any time with `pnpm ttt-doctor` (add `--online` to check the running services). It only reads and never prints a secret. Each failed check prints a `fix:` line. The command is called `ttt-doctor` because `pnpm doctor` is a built-in pnpm command.
- Settings reference and the Telegram message: [packages/guard/README.md](packages/guard/README.md)

### If something sticks

- **The green GitHub button takes a while to turn on.** On GitHub's page, wait a few seconds or reload. We saw it once in two runs.
- **GitHub asks to authorize "jpablo02".** That is the GitHub account that owns the Registry app.
- **The Registry QR or offer expires after 5 minutes.** Tap **Get a new offer**.
- **Install the Wallet first or create the key first?** The order does not matter.

### Known limits

- Testnet only, by design for this hackathon.
- Telegram is the fallback channel, and the Guard's settings currently require a bot.
- Push approvals were tested on Android only.
- In Kiro Crew the Guard asks for your fingerprint on every command (`--assume-sensitive`).

## What is in the repository

| Path | What it is |
|---|---|
| `apps/wallet` | The Wallet PWA (React, Vite, WebAuthn). Holds your key, signs, shows approvals. |
| `apps/registry` | Issues the person credential after a GitHub login. Hosts the revocation list that your Wallet signs. |
| `apps/relay` | Carries challenges and answers between the agent's PC and your phone. It is not trusted: nothing depends on it. |
| `apps/gatekeeper` | The Library, a demo x402 shop with the Gatekeeper in front of it. |
| `packages/seal` | The deterministic core: issues, signs and verifies credentials. |
| `packages/guard` | The Kiro hook that blocks sensitive actions until the owner signs. |
| `packages/pay` | An MCP server with one tool, `pay_x402`, that pays within the mandate and asks the owner otherwise. |
| `packages/revocation` | Verifies and caches the owner's revocation list. |
| `.kiro/` | Specs, steering and the project's Kiro configuration. |
| `docs/` | Install guide, threat model, Kiro usage log, design references and the end-to-end guide. |

## Built with Kiro

- **Specs:** every package started as a spec (requirements, design, tasks) in [`.kiro/specs`](.kiro/specs), including bugfix specs. Tasks were run one at a time from `tasks.md`.
- **Steering:** [`.kiro/steering`](.kiro/steering) holds the product rules (fail closed, deterministic decisions, testnet only), the tech stack and the monorepo layout.
- **Hooks:** the Guard is a Kiro hook. Ready-made configs for the IDE, CLI and Crew are in [`packages/guard/hooks`](packages/guard/hooks). Two small development hooks live in [`.kiro/hooks`](.kiro/hooks): they block `git push --force`, and `npx` is not allowed while we work on this repository.
- **MCP:** `ttt-pay` is an MCP server used by Kiro Crew.
- **Kiro Crew:** the agent runs in Crew. A hijacked chat cannot approve anything without the owner's fingerprint.
- **Property-based testing:** the security rules are written as fast-check properties (wrong signer always rejected, reused nonce always rejected, limits never exceeded, and more).

The full log, feature by feature, is in [docs/kiro-usage.md](docs/kiro-usage.md).

## What real tests on a real phone found

We tested the public deployment on a physical Android phone and found three bugs that no automated test had caught: a public test facilitator that ran out of gas, a rate limit that was shared by every visitor behind a reverse proxy, and a render loop that only happened in the production build. Each was fixed, and the render loop got a regression test.

A last round of phone tests, including a narrow 360 px screen, found three layout bugs: the ghost's speech bubble was cut off at the top of the approval sheet, a screen opened still scrolled from the previous tab, and the "new version" notice covered the whole screen. Each one was fixed and now has a test.

## Tests

**4,610 tests pass across 558 test files, with 0 failures** (run on 3 Dec 2026 with `pnpm test`). Fifteen more are skipped by default because they need live services. One test in `tools/x402-spike` calls the public x402 facilitator, so it needs an internet connection.

| Package | Tests passing |
|---|---|
| `apps/wallet` | 1,370 |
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

## AI assistance disclosure

All product code in this repository was written with Kiro (the IDE and Kiro Crew), from specs, steering and hooks. Kiro itself runs on Claude models.

A separate tool, Claude Code, was used **outside the product code**: for visual reference mockups (`docs/design`), code review, diagnosis of the live deployment, and drafting documentation such as this README. The owner reviewed and approved every change, and Kiro implemented every screen and fix from those references.

## License

MIT. See [LICENSE](LICENSE).
