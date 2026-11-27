---
inclusion: always
---

# Tech stack: Trick or Trust

## Language and runtime
- **TypeScript** everywhere, strict mode. **Node.js 22 LTS**.
- **pnpm workspaces** monorepo.

## Identity and cryptography (do not write custom crypto)
- Credential format: **SD-JWT VC** (selective disclosure).
- Protocols: **OpenID for Verifiable Credential Issuance (OID4VCI) 1.0** for issuing the person credential. We do not implement OID4VP. The agent's presentation to a shop travels over plain HTTP headers and is "modelled on" SD-JWT VC presentations and OID4VP ideas (a verifier challenge with an audience and a nonce). It is never called compliant.
- Libraries (verify current package names and versions before installing):
  - OpenWallet Foundation `sd-jwt-js` (`@sd-jwt/*`) for SD-JWT VC.
  - `jose` for JWS/JWK.
  - Sphereon OID4VC libraries (or Credo) for the OID4VCI protocol layer.
- Identifiers: `did:jwk` (simple, no network resolution).
- Owner biometrics in the browser: **WebAuthn passkeys** (`@simplewebauthn/*`) to unlock the owner's signing key.
- Every challenge carries a **nonce** and an **expiry**; verifiers reject reused or expired challenges.

## Payments (x402, testnet only)
- **Testnet only.** Network Base Sepolia `eip155:84532`, asset test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (6 decimals), scheme `exact`. Never mainnet, never real money. The code allow-lists exactly this network and asset and refuses anything else (fail closed).
- Facilitator: the public testnet facilitator `https://x402.org/facilitator` (no API key). The payer signs an EIP-3009 authorization off-chain and needs test USDC only, no ETH.
- Pinned stack (exact versions): `@x402/core`, `@x402/evm`, `@x402/fetch` and `@x402/hono` **2.31.0**; `viem` **2.58.0**; `hono` **4.13.19**. Evidence that it works: `tools/x402-spike`.
- The agent pays through the official `@x402/fetch` hook `onBeforePaymentCreation`. It runs after the seller's 402 is parsed and before anything is signed, so every limit check happens there, in plain code.
- Amounts are integers in USDC base units. No floats.
- The agent's Ethereum key lives in the protected agent store, like the identity key. Never print it, log it or put it in a test.
- A seller's response body is untrusted data: truncate it and mark it as untrusted before it reaches the agent.

## Supply chain
- Pin **exact** versions in every `package.json` (no `^`, no `~`, no ranges, no `latest`) and commit `pnpm-lock.yaml`.
- Prefer versions published **at least 7 days ago**. A newer version needs a written reason (a comment next to the pin or in `minimumReleaseAgeExclude` of `pnpm-workspace.yaml`).
- Check the package name and version on the registry before installing. Add no dependency a task does not need.

## Testing
- **Vitest** for unit tests.
- **fast-check** for property-based tests. Security properties must be expressed as properties, for example:
  - a presentation signed by a key other than the bound owner key is always rejected;
  - an expired or revoked binding/mandate is always rejected;
  - a reused nonce is always rejected;
  - a mandate never authorizes an action outside its limits (duration, counterparty, dates);
  - a payment never passes outside the mandate's money limits (amount per payment, amount per day, network, asset, payer address), and never on any network or asset other than Base Sepolia test USDC.

## Apps
- **Wallet / Playground:** React + Vite, installable PWA, mobile-first.
- **Registry and Gatekeeper services:** Hono on Node.
- **Agent:** Kiro Crew bot. Guard implemented as Crew/Kiro `PreToolUse` hooks calling the Seal.
- **Shop:** an x402 resource server (Hono + `@x402/hono`) behind the Gatekeeper, testnet only (details in the gatekeeper spec).
- **Payment tool:** an MCP server in `packages/pay`, usable from Kiro IDE and Kiro Crew, designed so it can later be packaged as a Kiro Power.

## Hosting and cost
- Small cloud server for Crew and the services (AWS Lightsail preferred; Railway as alternative). Target ≤ 10 USD/month.
- **The verification path never calls an LLM** (no credit cost, deterministic).
- Guided tour works with zero LLM credits; free chat is rate-limited. Kiro hackathon credits expire Dec 31, 2026, judging runs until Jan 29, 2027.

## Conventions
- English for code, comments, docs and UI.
- Small, pure functions in the Seal; side effects at the edges.
- Secrets only via environment variables; never committed.
- Run tools with `pnpm exec <tool>` or the package scripts (`pnpm --filter <pkg> test|typecheck|build`). **Never use `npx`**: it can download and run packages from the internet.
