---
inclusion: always
---

# Tech stack: Trick or Trust

## Language and runtime
- **TypeScript** everywhere, strict mode. **Node.js 22 LTS**.
- **pnpm workspaces** monorepo.

## Identity and cryptography (do not write custom crypto)
- Credential format: **SD-JWT VC** (selective disclosure).
- Protocols: **OpenID for Verifiable Credential Issuance (OID4VCI) 1.0** and **OpenID for Verifiable Presentations (OID4VP) 1.0**.
- Libraries (verify current package names and versions before installing):
  - OpenWallet Foundation `sd-jwt-js` (`@sd-jwt/*`) for SD-JWT VC.
  - `jose` for JWS/JWK.
  - Sphereon OID4VC libraries (or Credo) for the OID4VCI/OID4VP protocol layer.
- Identifiers: `did:jwk` (simple, no network resolution).
- Owner biometrics in the browser: **WebAuthn passkeys** (`@simplewebauthn/*`) to unlock the owner's signing key.
- Every challenge carries a **nonce** and an **expiry**; verifiers reject reused or expired challenges.

## Testing
- **Vitest** for unit tests.
- **fast-check** for property-based tests. Security properties must be expressed as properties, for example:
  - a presentation signed by a key other than the bound owner key is always rejected;
  - an expired or revoked binding/mandate is always rejected;
  - a reused nonce is always rejected;
  - a mandate never authorizes an action outside its limits (duration, counterparty, dates).

## Apps
- **Wallet / Playground:** React + Vite, installable PWA, mobile-first.
- **Registry and Gatekeeper services:** Hono on Node.
- **Agent:** Kiro Crew bot. Guard implemented as Crew/Kiro `PreToolUse` hooks calling the Seal.
- **Calendar:** Cal.com API or Google Calendar API (real calendar for the demo Clinic).

## Hosting and cost
- Small cloud server for Crew and the services (AWS Lightsail preferred; Railway as alternative). Target ≤ 10 USD/month.
- **The verification path never calls an LLM** (no credit cost, deterministic).
- Guided tour works with zero LLM credits; free chat is rate-limited. Kiro hackathon credits expire Dec 31, 2026, judging runs until Jan 29, 2027.

## Conventions
- English for code, comments, docs and UI.
- Small, pure functions in the Seal; side effects at the edges.
- Secrets only via environment variables; never committed.
- Run tools with `pnpm exec <tool>` or the package scripts (`pnpm --filter <pkg> test|typecheck|build`). **Never use `npx`**: it can download and run packages from the internet.
