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
| Agent | The owner's bot running in Kiro Crew. Has its own key pair |
| Seal | Deterministic core library: issues, signs and verifies credentials. No AI |
| Guard | Kiro/Crew hook that intercepts sensitive agent actions and requires the owner's signature |
| Gatekeeper | Verifier placed in front of a third party's calendar/service. Accepts only agents with a valid binding + mandate |
| Counterparty | The third party (demo: "Dr. Frankenstein's Clinic") with a real calendar |
| Impostor | Attacker: a hijacked chat account or a fake agent |

## Core flows
1. **Owner identity:** the owner creates a key in the Wallet (biometric-protected) and receives a person credential from the Registry (OID4VCI).
2. **Binding (agent birth):** the agent generates its key and shows a QR; the owner scans it and signs a binding credential: "agent with key X belongs to owner Y, expires in 30 days".
3. **Owner check ("I am your owner"):** a sensitive order arrives through a chat channel → the Guard blocks it → the Seal sends a challenge to the owner's phone → the owner approves with biometrics → the Seal verifies → the action proceeds. The owner also signs a **mandate** with limits (e.g. "book with the Clinic, max 1 hour, this week").
4. **Agent to agent:** the agent contacts the Clinic; the Gatekeeper requests a presentation (OID4VP); the agent presents binding + mandate (selective disclosure: only the owner's name). The agent also verifies the Clinic's credential. Then they agree on a slot and book it in a real calendar.
5. **Impostors rejected:** a hijacked chat account cannot produce the owner's signature → blocked and alerted. A fake agent without a valid binding → rejected by the Gatekeeper. Everything is logged.
6. **Revocation:** the owner can revoke an agent or a mandate from the Wallet at any time.

## Principles (non-negotiable)
- **Identity decisions are deterministic code, never an LLM.** Signature checks, limits, expiry and revocation are plain code with property-based tests. The LLM only understands orders and negotiates.
- **No custom cryptography.** Use established libraries and final standards.
- **Fail closed.** If verification cannot complete, the action is denied.
- **Every challenge is single-use and time-limited** (nonce + expiry) to prevent replay.
- **The owner stays in control**: humans approve what matters; agents do the rest.

## Judging priorities (Kiroween 2026)
- Five equal criteria: Potential Impact, Technological Implementation (depth of Kiro usage), Design (complete product, not a proof of concept), Innovation, Presentation (video < 3 min).
- Judges must be able to try everything for free from a public URL: a **guided tour** that works without LLM credits, plus limited free chat.
- The third-party verification (flow 4) is the star of the demo.

## Theme and tone
- Halloween, friendly: costumes and masks (impostors are agents in disguise), ghosts (Kiro's mascot), pumpkins, "trick or treat".
- **No demonic or occult imagery** (no pacts, possession, summoning, witchcraft).
- UI copy is short, playful and clear. The binding step is called "binding", not a ritual.

## Non-goals (for the hackathon)
- No payments.
- No production-grade key recovery or multi-device sync.
- No support for every wallet; our own PWA wallet first, interoperability with other OID4VC wallets as a bonus.
