---
inclusion: always
---

# Product: Trick or Trust

## One-liner
Trick or Trust lets AI agents prove **who they work for** and **what they are allowed to do**, so their owners and the businesses they talk to can tell a trusted agent from an impostor.

## The problem
- AI agents (like Kiro Crew bots) increasingly act on behalf of people: booking meetings, buying, sending messages.
- Today a bot trusts whoever controls the chat account. If someone steals the owner's Telegram/WhatsApp/Slack account, the bot obeys the thief.
- Third parties (a clinic, a shop, a client) have no way to check that an agent really works for a given person, or what it was authorized to do.
- Industry is moving toward verifiable credentials and mandates for agents (OpenID Foundation "Identity Management for Agentic AI", Google AP2 mandates, the EU WE BUILD consortium), but developers have no simple way to give this to their own agents.

## Who it is for
- Developers who run Kiro agents/bots that act on their behalf.
- Businesses that want to accept requests from AI agents safely (the "Gatekeeper" side).

## Actors
| Actor | Role |
|---|---|
| Owner | The human. Gives orders and approves with a biometric signature on their phone |
| Wallet | Web app (PWA) on the owner's phone. Holds the owner's keys and credentials; signs and presents |
| Registry | Issuer that verifies a person (demo: GitHub/email login) and issues a person credential |
| Agent | The owner's bot running in Kiro Crew. Has its own key pair and, for payments, its own testnet Ethereum key |
| Seal | Deterministic core library: issues, signs and verifies credentials. No AI |
| Guard | Kiro/Crew hook that intercepts sensitive agent actions and requires the owner's signature |
| Gatekeeper | Verifier placed in front of a third party's x402 shop. Accepts only agents with a valid binding + mandate (details in the gatekeeper spec) |
| Counterparty | The third party: the shop (demo: an x402 shop in the Frankenstein lab theme, testnet only) |
| Impostor | Attacker: a hijacked chat account or a fake agent |

## Core flows
1. **Owner identity:** the owner creates a key in the Wallet (biometric-protected) and receives a person credential from the Registry (OID4VCI).
2. **Binding (agent birth):** the agent generates its key and shows a QR; the owner scans it and signs a binding credential: "agent with key X belongs to owner Y, expires in 30 days".
3. **Owner check ("I am your owner"):** a sensitive order arrives through a chat channel → the Guard blocks it → the Seal sends a challenge to the owner's phone → the owner approves with biometrics → the Seal verifies → the action proceeds. The owner also signs a **mandate** with limits (e.g. "pay the Shop at most 0.05 USDC per payment and 0.20 USDC per day, this week").
4. **Agent to shop:** the agent asks the Shop (a demo x402 library) for a page. The Shop answers 402 with its price and a Gatekeeper challenge (its origin as audience, and a single-use nonce). The agent answers with a presentation chain over plain HTTP headers: the owner's person presentation (selective disclosure: only the owner's name), the binding, and the mandate with a key-binding proof for that audience and nonce. The format is modelled on SD-JWT VC presentations and aligned with the OID4VP idea of a verifier challenge, but it is not an OID4VP exchange. The Gatekeeper verifies the chain with the Seal and checks that the x402 payer is the mandate's payer address, all before it accepts any payment. Then the agent pays the Shop's price with x402 on a testnet, within the mandate's money limits (details in the gatekeeper spec). Out of scope for now: the agent verifying the Shop's own credential, and OID4VP endpoints.
5. **Impostors rejected:** a hijacked chat account cannot produce the owner's signature → blocked and alerted. A fake agent without a valid binding → rejected by the Gatekeeper. Everything is logged.
6. **Revocation:** the owner can revoke an agent or a mandate from the Wallet at any time.

## Principles (non-negotiable)
- **Identity decisions are deterministic code, never an LLM.** Signature checks, limits, expiry and revocation are plain code with property-based tests. The LLM only understands orders and negotiates.
- **No custom cryptography.** Use established libraries and final standards.
- **Fail closed.** If verification cannot complete, the action is denied.
- **Every challenge is single-use and time-limited** (nonce + expiry) to prevent replay.
- **The owner stays in control**: humans approve what matters; agents do the rest.
- **Testnet only, never real money.** Payments use Base Sepolia (`eip155:84532`) and its test USDC (`0x036CbD53842c5426634e7929541eC2318f3dCF7e`). Never mainnet, never real funds, in code, config, docs or demo.
- **Money limits are deterministic code too.** Per-payment and per-day limits are checked before anything is signed. Without a mandate for the seller, or over a limit, the owner is asked; no answer means deny.

## Judging priorities (Kiroween 2026)
- Five equal criteria: Potential Impact, Technological Implementation (depth of Kiro usage), Design (complete product, not a proof of concept), Innovation, Presentation (video < 3 min).
- Judges must be able to try everything for free from a public URL: a **guided tour** that works without LLM credits, plus limited free chat.
- The third-party verification (flow 4) is the star of the demo.

## Theme and tone
- Halloween, friendly: costumes and masks (impostors are agents in disguise), pumpkins, "trick or treat".
- Setting: a Frankenstein lab. Credentials, agents and mandates are pieces "stitched and signed" (stitches, seals, tags, lab gadgets, sparks).
- Guide: our own friendly ghost, designed for this project. **Never Kiro's ghost mascot**, and never a lookalike of it.
- **Never the Universal Frankenstein monster look** (green skin, flat head, neck bolts): it is a trademark. Use original characters and props.
- **No demonic or occult imagery** (no pacts, possession, summoning, witchcraft).
- UI copy is short, playful and clear. The binding step is called "binding", not a ritual.

## Non-goals (for the hackathon)
- No real money: payments exist only on a testnet (see Principles). No mainnet, no fiat, no custody of real funds.
- No production-grade key recovery or multi-device sync.
- No support for every wallet; our own PWA wallet first, interoperability with other OID4VC wallets as a bonus.
