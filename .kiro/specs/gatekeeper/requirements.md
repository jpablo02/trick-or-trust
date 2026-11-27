# Requirements Document

## Introduction

This spec covers the **shop side** of Trick or Trust: a demo x402 shop with a Gatekeeper in front of it, and the owner-signed revocation list that the Gatekeeper and the agent's pay tool both depend on. The agent side of payments (`packages/pay`, the payment mandate, the Wallet's payment screens) is already merged (agent-payments, PR #14). Testnet only: Base Sepolia `eip155:84532` and its test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`.

The demo shop is **the Lab Library**: a library inside the Frankenstein lab that sells pages of lab notebooks to AI agents, in the spirit of pay-per-crawl. The business is a demo. The mechanism is real: real x402 testnet payments, real verification with the Seal, and real content served after payment. The Library never settles a payment before the Gatekeeper accepted the agent's chain, and it never refunds.

This feature adds:

1. `apps/gatekeeper`: a Hono server that is both the Library (content, prices, x402 routes) and its Gatekeeper (challenge, chain verification, payer check, revocation check, a human-facing page for judges).
2. Gatekeeper support in `packages/pay` (additive): when a seller's 402 carries a Gatekeeper challenge, the pay tool answers it with a presentation chain. Sellers without a Gatekeeper keep working exactly as today.
3. An owner-signed revocation list: the Wallet signs `{v, ids, version, iat}` with the owner key (passkey gate) and publishes it. The Registry stores the latest signed list per owner in a file. The Gatekeeper and the pay tool fetch it, verify it, keep the newest version seen and fail closed when no verified list exists.
4. Delivery of the owner's person presentation to the agent, together with the mandate, over the existing Relay delivery path.
5. Additive Seal functions for the signed list, and docs: the threat model (Gatekeeper, the revocation host trust model, residual risks) and `docs/kiro-usage.md`.

Identity and money decisions stay deterministic code. No LLM is on any verification path. No custom cryptography is added: signatures and key handling come from the Seal, which uses `jose` and `sd-jwt-js`.

Decisions already taken by the Owner, which this spec does not reopen:

- D3 option A1: the existing `{v, ids}` revocation list is signed by the owner. The IETF Token Status List is not used.
- D4 option C: the Gatekeeper requires the x402 payer (`authorization.from` in the payment payload) to equal the mandate `payerAddress`.
- The Library's two prices: one page 0.01 USDC (10000 base units), one full notebook (one shelf) 0.03 USDC (30000 base units), cheaper than its pages bought one by one. The demo mandate for the Library has `maxAmountPerPayment` 20000 and `maxAmountPerDay` 100000, so a page passes alone and a notebook needs the Owner's approval.
- Owner approval at a Gatekeeper shop (option B), modelled on AP2's intent mandate plus cart mandate: the mandate is the intent, and a purchase outside its limits needs a cart-like approval, signed by the Owner and bound to that exact purchase and to the Library_Nonce (Requirement 22).
- Our presentation travels over HTTP. It is "aligned with" or "modelled on" SD-JWT VC and OID4VP ideas, and is never called "compliant". The agent verifying the shop's own credential and OID4VP endpoints are out of scope.

Findings from reading the code and the pinned libraries that shape these requirements:

- **The hook.** In `@x402/core` 2.31.0 the server-side hook that runs before the facilitator's verify and before any settlement is `x402ResourceServer.onBeforeVerify` (`BeforeVerifyHook`). It receives the payment payload and the matched requirements, and the HTTP transport passes the request (headers, path) in `transportContext.request`. Returning `{ abort: true, reason }` makes `verifyPayment` return `isValid: false` before the facilitator is called, so nothing is verified or settled. A hook that throws also fails closed (`before_verify_hook_error`). `onBeforeSettle` is a second hook before settlement. `onProtectedRequest` (HTTP) runs earlier but has no payment payload, so it cannot check the payer.
- **The chain.** `verifyChain` already checks the person presentation, the binding, the mandate, the links between them, the key-binding proof (KB-JWT) against audience and nonce, the action against the mandate limits (including the payment limits), and consumes the nonce last. It does not return the mandate id, so a per-mandate daily limit at the Library needs a small additive Seal change (Requirement 7).
- **The KB-JWT window.** The Seal accepts a KB-JWT `iat` at most 300 seconds in the past and 60 seconds in the future, so a Library nonce lifetime above 300 seconds gains nothing.
- **Person presentation.** `createPersonPresentation` discloses only `name`, and `verifyPersonPresentation` needs no per-use owner signature. The agent does not hold a person presentation today.
- **Relay.** The Relay's binding delivery endpoints accept any credential string up to an 8192 byte body and hand it over once, so the Relay does not change.
- **Persistence.** The Relay and the Registry keep everything in memory today. The Relay keeps entries for at most 300 seconds by design. The Registry is the only service that is a plausible home for a list that must survive restarts until 2027-01-29.
- **Revocation today.** The Wallet's list is local, unsigned `{v: 1, ids}` text, and the pay tool reads it from the file named in `TTT_GUARD_REVOCATIONS`.
- **Purpose length.** The existing payment purpose grammar (`ttt-pay/1`) has no room for the Library_Nonce. A new version `ttt-pay/2` adds it. With the Allowed_Network, a 22-character nonce (128 bits as base64url) and an amount of up to 10 digits, its fixed fields take 176 of the 256 characters, so the nonce binding is possible if the Library_Origin is at most 80 characters (Requirement 22.4). Nothing is ever cut.
- **Sources for page claims.** The Owner allows any `docs/*.md`, `.kiro/steering/*.md`, any file under `.kiro/specs/`, `pnpm-workspace.yaml` and `package.json` files. An unsourced claim is left out. The PowerShell 5.1 stderr note has no source and stays out.
- **Steering line.** `.kiro/steering/structure.md` called the Gatekeeper "(OID4VP)". This spec updates it: the Gatekeeper sits in front of an x402 shop (the Lab Library) and the presentation travels over HTTP (Requirement 21.9).

## Glossary

- **Seal**: The package `packages/seal`. Pure, deterministic, no network or UI code.
- **Library**: The demo shop "the Lab Library" served by `apps/gatekeeper`.
- **Gatekeeper**: The verification part of `apps/gatekeeper`, in front of every paid route of the Library.
- **Shelf**: A group of 3 to 4 Pages. There are three: Lab notes, Field recipes and Keeping your agent safe.
- **Page**: One short Markdown document of a Shelf, with front matter.
- **Notebook**: All the Pages of one Shelf, sold as one purchase.
- **Page_Price**: 10000 base units (0.01 USDC).
- **Notebook_Price**: 30000 base units (0.03 USDC).
- **Base_Units**: Integer USDC base units (6 decimals).
- **Allowed_Network**: `eip155:84532`.
- **Allowed_Asset**: The test USDC contract `0x036CbD53842c5426634e7929541eC2318f3dCF7e`. Addresses are compared as hex without regard to letter case.
- **Canonical_Origin**: An origin as produced by the Seal's `canonicalOrigin` (WHATWG `URL.origin` of an `http` or `https` URL).
- **Library_Origin**: The Canonical_Origin of the Library's public URL (`GATEKEEPER_PUBLIC_ORIGIN`). It is the audience of every key-binding proof and the counterparty of every mandate the Library accepts.
- **Pay_To**: The Library's public testnet receiving address (`GATEKEEPER_PAY_TO`).
- **Facilitator_URL**: The x402 facilitator the Library uses. Default `https://x402.org/facilitator`.
- **Challenge**: The Gatekeeper's request for a presentation, carried in a 402 response in the way the design fixes. It holds the audience (the Library_Origin), a nonce issued by the Library and an expiry.
- **Library_Nonce**: A random single-use value issued by the Library inside a Challenge. It is valid until its expiry and consumed once.
- **Presentation_Chain**: The three credentials the agent sends: the person presentation (owner's person credential from the Registry), the binding, and the agent presentation (the mandate with a KB-JWT for the Library_Origin and a Library_Nonce).
- **Payer**: The `authorization.from` address of the x402 payment payload.
- **Payment_Request**: The facts of one payment as the Library sees it: the action `x402.pay`, the counterparty (Library_Origin), the network, the asset, the amount of the matched payment requirement, and the Payer.
- **Library_Approval**: An approval signed by the Owner for one purchase outside the mandate limits: a Challenge the pay tool created (with the `ttt-pay/2` purpose) and the Owner's signed answer, attached to the presentation.
- **Verification_Log**: The bounded in-memory list of recent Gatekeeper outcomes shown on the judges page. It holds no personal data.
- **Signed_Revocation_List**: A JWS signed by the owner key whose payload is `{v, ids, version, iat}` plus the owner DID, with its own `typ`.
- **Revocation_Host**: The Registry endpoint that stores and serves Signed_Revocation_Lists. The host is untrusted.
- **Revocation_Cache**: The persisted newest verified Signed_Revocation_List per owner DID, kept by a verifier.
- **Verifier**: The Gatekeeper or the pay tool, when it checks a Signed_Revocation_List.
- **Guard_Revocation_File**: The local `{v, ids}` file named in `TTT_GUARD_REVOCATIONS`, read by the Guard and the pay tool.
- **Delivery_Envelope**: The credential string the Wallet posts to the Relay for a mandate offer: the mandate and the person presentation together.
- **Agent_Store**: The agent key store directory (`TTT_AGENT_STORE`).
- **Owner**: The human who approves in the Wallet.
- **Wallet**, **Relay**, **Registry**, **Guard**, **Pay_Tool**: As in the agent-payments spec.
## Requirements

### Requirement 1: The Library server and its configuration

**User Story:** As the Owner, I want one small Hono server that is both the Library and its Gatekeeper, configured only by environment, so that I can deploy it over HTTPS later without code changes.

#### Acceptance Criteria

1. THE app `apps/gatekeeper` SHALL be a Hono server on Node.js 22 with the pinned stack (`hono` 4.13.19, `@x402/core`, `@x402/evm`, `@x402/hono` 2.31.0, `viem` 2.58.0 where it is needed).
2. THE Library SHALL read all settings from environment variables: the public origin, the port, `GATEKEEPER_PAY_TO`, the Facilitator_URL, the Registry DID (issuer of person credentials), the Revocation_Host URL, the data directory, the Challenge lifetime and the log size.
3. THE Library SHALL compute the Library_Origin from the configured public origin with the Seal's `canonicalOrigin` and SHALL refuse to start if the origin is not a Canonical_Origin, or is `http` and its host is not `localhost` or `127.0.0.1`.
4. THE Library SHALL refuse to start, and SHALL print only the name of the missing or invalid variable, if the public origin, `GATEKEEPER_PAY_TO`, the Registry DID or the Revocation_Host URL is missing or malformed.
5. THE Library SHALL allow-list exactly the Allowed_Network and the Allowed_Asset and the `exact` scheme, and SHALL refuse to start or to serve a paid route with any other network, asset or scheme (fail closed).
6. THE Library SHALL use the Facilitator_URL `https://x402.org/facilitator` by default and SHALL NOT need an API key.
7. THE Library SHALL hold no private key. THE Library's only address is `GATEKEEPER_PAY_TO`, a public receiving address.
8. THE Library SHALL make no LLM call and SHALL make no network call on a verification path other than the Facilitator, and the Revocation_Host fetch of Requirement 14.
9. THE Library SHALL print no secret, no credential text and no payment payload in standard output, standard error or any log.
10. THE app SHALL depend on the Seal and SHALL NOT depend on `packages/pay` or `packages/guard`.

### Requirement 2: The shelves and their pages

**User Story:** As the Owner, I want three shelves of short pages, each page tied to a source I can check, so that every claim the Library sells is one I reviewed and can trace.

#### Acceptance Criteria

1. THE Library SHALL have exactly three Shelves: "Lab notes", "Field recipes" and "Keeping your agent safe", each with 3 to 4 Pages.
2. THE Pages SHALL be Markdown files in the repository under `apps/gatekeeper/content/<shelf>/<page>.md`, each with front matter holding `title`, `shelf`, `summary`, `sources` and `reviewed`.
3. THE `sources` field SHALL list one or more entries, each a repository file and a section heading, and each file SHALL be a `docs/*.md` file, a `.kiro/steering/*.md` file, a file under `.kiro/specs/`, `pnpm-workspace.yaml` or a `package.json` file. For a file without Markdown headings, the entry names a key or a quoted line instead of a section heading.
4. A test SHALL fail if a Page names a source file that does not exist or a section heading, key or quoted line that is not in that file.
5. THE Library SHALL serve a Page only when its `reviewed` field is `true`. A Page with `reviewed` not `true` SHALL be listed as "not yet on the shelf" and SHALL NOT be served, paid or free.
6. THE Owner SHALL be the only one who sets `reviewed: true`. THE spec tasks SHALL write Pages with `reviewed: false`. The Owner reviews every Page and then tells Kiro which ones to set to `true`.
7. THE "Lab notes" Shelf SHALL hold lessons from building this project. THE "Field recipes" Shelf SHALL hold common developer fixes. THE "Keeping your agent safe" Shelf SHALL hold agent security guides, and MAY mention Trick or Trust as one defense, without claiming that it is the only one or that it removes risk.
8. EVERY factual claim of a Page SHALL come from a source it lists. A claim with no source in the allowed list SHALL be left out, and SHALL NOT be written from memory. The PowerShell 5.1 stderr note has no source and SHALL stay out.
9. THE Library SHALL make no claim of "compliance" with any standard on any page.
10. EACH Page SHALL be at most 4096 bytes after front matter, and the loader SHALL refuse a Page that is larger, has missing or mistyped front matter, or names a Shelf that does not exist.
11. THE page text SHALL be served as data: THE Library SHALL return Markdown as `text/markdown` with `X-Content-Type-Options: nosniff` and SHALL NOT render it as HTML.
12. THE Page content SHALL contain no occult imagery or wording, no Kiro ghost mascot reference and no Universal monster description.

### Requirement 3: Catalog, prices and paid routes

**User Story:** As an agent developer, I want a free catalog and two clear prices, so that my agent knows what it is buying before it pays.

#### Acceptance Criteria

1. THE Library SHALL serve a free catalog (JSON) with each Shelf, each Page's `title`, `summary`, `sources`, its price and whether it is locked, and the Notebook price. The catalog SHALL NOT contain any Page body.
2. THE Library SHALL sell one Page for the Page_Price (10000 Base_Units) and one Notebook for the Notebook_Price (30000 Base_Units), through x402 routes behind the Gatekeeper.
3. THE amounts SHALL be integers in Base_Units in code, configuration and requirements, and SHALL NOT be floats.
4. THE paid Page route SHALL return the Page Markdown after a successful settlement. THE paid Notebook route SHALL return the Markdown of every reviewed Page of the Shelf in a stable order.
5. WHEN a Page is not served (Requirement 2.5), THE Library SHALL answer 404 with a friendly message and SHALL NOT answer 402, so that no agent pays for a Page that is not served.
6. THE Library SHALL register the exact EVM scheme for the Allowed_Network with `payTo` equal to Pay_To and the Allowed_Asset, using the official `@x402/hono` middleware over `x402HTTPResourceServer` and `x402ResourceServer`.
7. THE Library's 402 response SHALL state the price in Base_Units, the network, the asset and Pay_To exactly as configured.
8. IF the Facilitator cannot be reached, THEN THE Library SHALL answer with a friendly error and SHALL NOT serve the content.
9. THE Library SHALL serve content only after the settlement result of the official middleware reports success.

### Requirement 4: The Gatekeeper challenge

**User Story:** As the Owner, I want every presentation to be bound to the Library and to a one-time challenge, so that a copied presentation is worthless.

#### Acceptance Criteria

1. WHEN the Library answers a request to a paid route with a 402, THE Library SHALL include a Challenge with the audience (the Library_Origin), a fresh Library_Nonce and its expiry, in the way the design fixes.
2. THE Library_Nonce SHALL be exactly 128 bits from a cryptographically secure random source, written as 22 base64url characters, and SHALL be single-use.
3. THE Library_Nonce lifetime SHALL be configurable from 30 to 300 seconds, with a default of 180 seconds so that an Owner approval (Requirement 22) can finish, and SHALL never be longer than 300 seconds.
4. THE Library SHALL keep the issued nonces in a bounded store and SHALL implement the Seal `NonceStore` over it so that a nonce the Library did not issue, an expired nonce and a used nonce are all answered `already_used`.
5. WHEN the store is full of unexpired nonces, THE Library SHALL drop the oldest, SHALL keep the bound and SHALL NOT grow without limit.
6. A restart of the Library SHALL invalidate every issued nonce, and SHALL NOT make any nonce valid again.
7. WHEN the 402 is the answer to a presentation that was rejected, THE Library SHALL include a new Challenge, so that the agent can retry with a fresh nonce.
8. THE Library SHALL NOT include any personal data, secret or internal state in the Challenge.

### Requirement 5: Presentation transport and parsing

**User Story:** As an agent developer, I want the presentation to travel in plain HTTP, with a format that is easy to produce and strict to read, so that my agent can integrate without OID4VP endpoints.

#### Acceptance Criteria

1. THE agent SHALL send the Presentation_Chain on the paid request, in the way the design fixes, together with the x402 payment payload.
2. THE presentation message SHALL carry the nonce, the person presentation, the binding and the agent presentation, and SHALL have a version field.
3. THE Gatekeeper SHALL accept a presentation message of at most a fixed size limit and SHALL reject a larger one before parsing it.
4. THE Gatekeeper's parser SHALL be total: for any input it SHALL return a parsed message or a rejection code, and SHALL NOT throw.
5. THE Gatekeeper SHALL reject a message with a missing, mistyped, duplicated or unknown-version field.
6. THE Gatekeeper SHALL reject a paid request that carries no presentation message with the friendly "no letter" rejection of Requirement 9, before it reads the payment payload for any other purpose.
7. THE protocol SHALL be described as "modelled on" SD-JWT VC presentations and "aligned with" the OID4VP verifier challenge idea, in every doc and UI text, and never as "compliant".
8. A test SHALL start the Library on the real Hono Node server, send a paid retry with realistic maximum sizes (the x402 payment header, `TTT-Chain` at its limit and `TTT-Approval` at its limit, with ordinary client headers), and check that the request is read and decided, and that the total header size is below the Node 22 default of 16 KiB.
9. THE Library README and the deployment notes SHALL state the total request header size at those limits, the Node default of 16 KiB, and that some proxies allow only 8 KiB, so the proxy needs a higher limit.
### Requirement 6: Verification before any payment is accepted

**User Story:** As the Owner of a shop, I want an agent's chain, payer and price checked before the facilitator verifies or settles anything, so that no money moves for an agent I would reject, and nobody needs a refund.

#### Acceptance Criteria

1. THE Gatekeeper SHALL run its checks in the official `@x402/core` server hook `x402ResourceServer.onBeforeVerify`, which runs before the facilitator's verify and before any settlement, and SHALL abort with `{ abort: true, reason }` on any failed check.
2. THE Gatekeeper SHALL read the request headers from the hook's `transportContext.request` and SHALL NOT rely on a body parser.
3. THE Gatekeeper SHALL accept a payment requirement only if its scheme is `exact`, its network is the Allowed_Network, its asset is the Allowed_Asset, its `payTo` is Pay_To and its amount is the exact decimal string of the route's price (Page_Price or Notebook_Price), and SHALL abort otherwise.
4. THE Gatekeeper SHALL read the Payer only from `authorization.from` of the exact EVM payment payload, and SHALL abort with a rejection if the payload is not of that shape or `from` is not a `0x` address of 40 hexadecimal digits.
5. THE Gatekeeper SHALL abort if `authorization.value` is not equal to the requirement amount, or `authorization.to` is not equal to Pay_To.
6. THE Gatekeeper SHALL verify the Presentation_Chain with the Seal `verifyChain`, with the audience equal to the Library_Origin, the nonce equal to the Library_Nonce named in the message, the registry key and issuer from the configured Registry DID, the current verified revocation list (Requirement 8) and the injected clock.
7. THE Gatekeeper SHALL pass `verifyChain` the action `x402.pay` with the counterparty equal to the Library_Origin, `start` from the injected clock, and the payment made of the network, the asset, the requirement amount as an integer and the Payer.
8. THE Gatekeeper SHALL therefore accept a payment inside the mandate only if the Payer equals the mandate `payerAddress`, compared as hex without regard to letter case (D4 option C), and the amount is within `maxAmountPerPayment`. A payment whose only fault is the amount or the daily total MAY be accepted only with a valid Library_Approval (Requirement 22). The payer, network, asset, counterparty and dates are never approvable.
9. THE Gatekeeper SHALL check the daily limit of Requirement 7 after the chain was accepted, and before it lets the facilitator verify.
10. THE Gatekeeper SHALL also register `onBeforeSettle` and SHALL abort any settlement whose payment payload the `onBeforeVerify` hook did not accept first (defense in depth).
11. IF any step throws, times out or reads state it cannot trust, THEN THE Gatekeeper SHALL abort with a rejection.
12. THE Library SHALL NOT contain any code that settles a payment and then refunds it, and SHALL NOT call the facilitator for a payment whose chain was rejected.
13. THE Gatekeeper's decision SHALL be computed by plain code from the request, the injected clock and the stored state, and SHALL NOT depend on any LLM output.
14. THE Gatekeeper SHALL keep the nonce rule of the Seal: the Library_Nonce is consumed only after every other check passed (Requirement 22.10), so a request rejected for an earlier reason does not consume it, and a chain accepted once cannot be accepted again.

### Requirement 7: The daily limit at the Library

**User Story:** As an Owner, I want the shop to enforce my daily limit too, so that an agent that bypasses its own pay tool still cannot spend more than I allowed.

#### Acceptance Criteria

1. THE Seal SHALL return the mandate id (the credential `jti`), the owner DID (the binding issuer) and the agent DID (the mandate subject) in the success value of `verifyChain`, as additive fields, and SHALL export an additive `verifyChainParts` that runs the steps of `verifyChain` up to the key-binding proof and returns the same facts and the mandate limits without checking the payment limits and without consuming the nonce. THE Seal SHALL keep the steps, order and failure reasons of `verifyChain` and every existing field of its result unchanged.
2. WHEN `verifyChain` accepts, THE Gatekeeper SHALL compute the amount already spent by that mandate in the Seal's Spend_Window with `spentInWindow`, and SHALL check the new amount with `checkDailyLimit` against `maxAmountPerDay`.
3. IF the daily check fails, THEN THE Gatekeeper SHALL reject with the daily limit code and SHALL NOT let the payment reach the facilitator.
4. THE Gatekeeper SHALL record the amount in its ledger before it lets the payment go on, and a failure after that SHALL NOT remove the record.
5. IF the amount cannot be recorded, THEN THE Gatekeeper SHALL reject.
6. THE ledger SHALL be a versioned JSON file in the data directory with a bounded size, atomic writes and file mode 0600, and SHALL survive a restart.
7. IF the ledger is unreadable, malformed, too large or of an unknown version, THEN THE Gatekeeper SHALL reject and SHALL NOT start a new ledger.
8. WHILE two requests of the same mandate are decided at the same time, THE Gatekeeper SHALL decide and record them one at a time, so that their total never passes `maxAmountPerDay`.
9. THE ledger SHALL hold only the mandate id, the amount and the time, and SHALL hold no owner name, no DID, no payer address, no nonce and no IP address.

### Requirement 8: Revocation at the Gatekeeper

**User Story:** As an Owner, I want a revoked agent or mandate to be refused by the Library, so that revoking in the Wallet actually stops the agent.

#### Acceptance Criteria

1. THE Gatekeeper SHALL read the owner DID from the issuer claim of the presented binding without trusting it, only to choose which Signed_Revocation_List to fetch.
2. THE Gatekeeper SHALL obtain the list through the Verifier rules of Requirement 14 and SHALL pass the verified list to `verifyChain`.
3. THE Gatekeeper SHALL reject a binding or a mandate whose id is in the verified list, with the revoked code.
4. IF no verified list exists for the owner DID (never seen, or none verifies), THEN THE Gatekeeper SHALL reject with the revocation unavailable code (fail closed).
5. THE Gatekeeper SHALL use a list only for the owner DID whose key signed it, and SHALL NOT apply a list verified for one owner DID to a chain whose binding issuer is another.
6. WHEN the Revocation_Host cannot be reached, THE Gatekeeper SHALL use the Revocation_Cache of Requirement 14, and SHALL reject if the cache has no entry for the owner DID.
7. THE judges page SHALL show no owner DID. It MAY show the number of owners whose list the Gatekeeper has cached and the age of the oldest cached copy.

### Requirement 9: Friendly rejections

**User Story:** As an agent developer, I want a rejection to say clearly what is wrong, in a friendly and light Halloween tone, so that I can fix my agent and so that judges enjoy the demo.

#### Acceptance Criteria

1. THE Gatekeeper SHALL answer every rejection with a stable code from a closed list and a short English message of at most 160 characters.
2. THE mapping from every Seal failure reason and every Gatekeeper-specific cause (including every Library_Approval fault) to a code and a message SHALL be total: any cause not in the list SHALL map to a generic fail-closed code and message.
3. WHEN a paid request carries no presentation, THE message SHALL be "Nice costume! This agent carries no letter from its owner." or a message of the same kind.
4. THE message SHALL have a light Halloween touch (costumes, masks, tricks, treats, the lab, the ghost librarian) and SHALL NOT use occult imagery or wording (no pacts, possession, summoning, witchcraft, curses or rituals).
5. THE ghost librarian SHALL be the Library's own character. THE Library SHALL NOT use, show or describe Kiro's ghost mascot or any lookalike, and SHALL NOT use the Universal Frankenstein monster look (green skin, flat head, neck bolts).
6. THE message SHALL NOT contain a stack trace, a DID, an owner name, a key, a credential, a claim value, a limit value, a nonce or any text taken from the request.
7. THE Gatekeeper SHALL NOT reveal through the code or the message whether an owner, a binding or a mandate exists, beyond the code category (for example expired, revoked, wrong payer).
8. A test SHALL scan every message and every page text for a banned-word list of occult terms and for the names of the forbidden characters, and SHALL fail on a match.
9. A rejected paid request SHALL answer with the 402 status produced by the official middleware and SHALL carry a new Challenge (Requirement 4.7).

### Requirement 10: Human-facing pages and the verification log

**User Story:** As a judge, I want to open one public page and see the shelves, the prices, which pages are locked and what the Gatekeeper recently decided, so that I can follow the demo without any tool.

#### Acceptance Criteria

1. THE Library SHALL serve a human-facing page at `/` with: the three Shelves and their Pages (title, summary, source, price, locked or not served), the Notebook price, the Library_Origin, the network and asset, and a clear "testnet only, test USDC has no value" notice.
2. THE page SHALL show the Verification_Log: the most recent Gatekeeper outcomes, newest first, at most a configured number (default 50, at most 500).
3. EACH log entry SHALL hold the time, accepted or rejected, the rejection code, whether it was a Page or a Notebook, the Shelf slug, the amount in Base_Units and whether a Library_Approval was used, and SHALL hold no owner name, no DID, no payer address, no mandate id, no nonce, no IP address and no header.
4. THE Verification_Log SHALL be bounded and in memory, SHALL reset on restart, and the page SHALL say so.
5. THE same data SHALL be available as JSON at a documented route.
6. THE page SHALL use semantic HTML and CSS classes with CSS custom properties (variables) for colors, spacing and type, in one stylesheet, and SHALL carry no image, no web font, no script, no decorative asset and no request to another origin. THE full visual design is left to a later spec, and the page SHALL leave a clearly named region for it.
7. THE Library SHALL send a Content-Security-Policy that allows only its own stylesheet, and SHALL send `X-Content-Type-Options: nosniff` and a no-referrer policy.
8. THE page SHALL escape every dynamic text, and a test with hostile strings in titles, summaries and codes SHALL show that no markup is injected.
9. THE page SHALL work without JavaScript and SHALL be readable on a phone screen.
10. THE page SHALL mention the ghost librarian by name only as a text character, with no image.
### Requirement 11: The signed revocation list (Seal)

**User Story:** As an Owner, I want my revocation list signed with my key, so that no host and no network path can forge, edit or roll back what I revoked.

#### Acceptance Criteria

1. THE Seal SHALL export a function that signs `{v, ids, version, iat}` and the owner DID as a compact JWS with the owner key (through the Seal `Signer` callback, so that the Wallet never holds a `PrivateJwk`), with its own `typ` (a value different from every other JWS `typ` of the Seal).
2. THE `v` and `ids` fields SHALL follow the existing list rules (`v` is 1, each id is 1 to 256 characters, ids are unique and sorted), and THE existing `serializeRevocationList` and `parseRevocationList` SHALL stay unchanged.
3. THE `version` SHALL be a positive safe integer and `iat` SHALL be an integer number of seconds.
4. THE Seal SHALL export a function that verifies a Signed_Revocation_List against an owner DID: the signature with the key inside the `did:jwk`, the `typ`, `v`, the ids, the `version`, the `iat`, and that the owner DID inside the payload equals the expected DID.
5. THE verify function SHALL fail closed: any malformed, oversized, wrongly typed or wrongly signed input SHALL return a failure, and SHALL NOT throw.
6. THE Seal SHALL bound a list at 1000 ids and 96 KiB of JWS text, and SHALL refuse to sign or to verify a larger one.
7. A list signed by one owner key SHALL NOT verify for another owner DID, and a JWS with another `typ` (a challenge, a decline, a proof or a credential) SHALL NOT verify as a list, and a list SHALL NOT verify as any of those.
8. THE Seal SHALL export a pure function that decides whether a candidate verified list replaces a cached one: it SHALL accept only a strictly higher `version`, SHALL report an identical `version` with the same content as unchanged, and SHALL reject a lower version, or the same version with different content, as a rollback.
9. THE Seal SHALL add the failure reasons it needs to its failure model, without changing the mapping of any existing reason.
10. THE new functions SHALL contain no Node-only API, no network code, no clock reads and no I/O, and THE browser bundle test and the architecture test SHALL cover them.
11. THE `verifyChain` function and all its existing tests SHALL keep working unchanged (apart from Requirement 7.1).

### Requirement 12: The Registry stores the latest signed list per owner

**User Story:** As an Owner, I want the latest signed list kept somewhere that survives restarts until the end of judging, so that the Gatekeeper can still refuse my revoked agent after the host restarts.

#### Acceptance Criteria

1. THE Registry SHALL add two routes, additive to its existing ones: one to publish a Signed_Revocation_List for an owner DID and one to read the latest one, with the exact paths and bodies fixed in the design.
2. WHEN a list is published, THE Registry SHALL verify it with the Seal against the owner DID in its signed payload (the read route takes the DID in the query), and SHALL reject an invalid list, a list larger than the Seal bound and a DID that is not a valid `did:jwk` of at most 512 characters.
3. THE Registry SHALL store a published list only if its `version` is strictly higher than the stored one for that DID, and SHALL otherwise answer with a conflict that names the stored version and SHALL NOT change the store.
4. THE Registry SHALL keep the latest list per owner DID in a file-backed store in a configured data directory (`REGISTRY_DATA_DIR`), written atomically (temporary file and rename) with file mode 0600, and SHALL read it back on start.
5. THE stored state SHALL survive a restart of the Registry, and the data directory SHALL be on persistent storage of the host for at least until 2027-01-29 (documented in the Registry README and the threat model).
6. WHEN the Registry starts, it SHALL verify every stored list with the Seal, SHALL serve only the lists that verify, and SHALL NOT delete or rewrite a list that fails (the Operator can inspect it).
7. THE store SHALL be bounded in the number of owners (default 1000) and in the size of every entry, and a full store SHALL reject a new owner and SHALL NOT evict an existing one.
8. THE read route SHALL return the stored JWS text unchanged, and SHALL answer 404 for an unknown DID.
9. THE Registry SHALL NOT sign, interpret or modify a list. THE Registry SHALL need no new secret.
10. THE publish route SHALL need no login: the signature by the owner key is the authorization, and a replay of an older list is stopped by the version rule.
11. THE Registry SHALL apply a request body limit, a rate limit and its existing security headers to both routes, and SHALL allow the Wallet's origins to call them through CORS.
12. THE Registry's request logger SHALL log the route template and the status for these routes, and SHALL NOT log the owner DID.
13. THE existing Registry routes, tests and behavior SHALL stay unchanged, and when `REGISTRY_DATA_DIR` is not set the new routes SHALL answer 503 and SHALL NOT fall back to memory.

### Requirement 13: The Wallet signs and publishes the list

**User Story:** As an Owner, I want my phone to publish my revocations on its own, so that a revoked agent is refused by shops without me doing anything else.

#### Acceptance Criteria

1. THE Wallet SHALL sign the list `{v, ids, version, iat}` with the owner key through the passkey gate, with a fresh single-use grant, as it does for every other signature.
2. THE Wallet SHALL keep the signed list text and its `version` in its store, and SHALL use a `version` strictly higher than any it signed before, persisted before the list is sent.
3. THE Wallet SHALL publish to the Registry after every revocation.
4. THE Wallet SHALL publish when it opens: it SHALL compare the stored signed list with the host's version and SHALL send the stored signed list again when the host has an older version or none, without a new signature.
5. WHEN the first mandate is delivered and no signed list was ever published, THE Wallet SHALL sign and publish the current list (empty if nothing was revoked), so that a list exists before the mandate is first used.
6. WHEN the Wallet holds only the older unsigned list text, THE Wallet SHALL parse it and sign it on the next publish, and SHALL lose no id.
7. IF signing or publishing fails after a revocation, THEN THE revocation SHALL stay in the Wallet's local list, THE Wallet SHALL show that it is revoked here and not yet published, and SHALL retry on the next open and on an explicit Owner action.
8. THE Wallet SHALL publish only to the Registry host in its allowed hosts, and SHALL make no request to another host for this purpose.
9. THE Wallet SHALL put in the list only binding and mandate ids, and no name, no DID of a person and no other personal data.
10. THE existing rules for a damaged local list (revoking is switched off until the Owner confirms a reset) SHALL stay, and a reset SHALL NOT publish by itself.
11. THE Wallet screens SHALL show the published version and a short, playful status in the existing copy style.

### Requirement 14: Verifier rules for the signed list

**User Story:** As an Owner, I want every verifier to fetch the list, check my signature, never go back to an older list and fail closed when it has nothing verified, so that revoking cannot be undone by a host or a network fault.

#### Acceptance Criteria

1. THE Verifier SHALL fetch the list of an owner DID from the Revocation_Host with a short timeout and a size limit.
2. THE Verifier SHALL verify the fetched list with the Seal against the owner DID, and SHALL discard a response that does not verify without changing the Revocation_Cache.
3. THE Verifier SHALL replace the cached list only through the Seal's pure accept function (Requirement 11.8), so that the cached `version` never decreases.
4. THE Verifier SHALL persist the Revocation_Cache (the newest verified list and its version per owner DID) in a file, atomically, before it uses a new list, so that the anti-rollback holds across restarts.
5. THE Verifier SHALL use the cached newest verified list when the Revocation_Host is unreachable, answers with an error, answers with a list that does not verify, or answers with an older version.
6. IF the Verifier has never seen a list for the owner DID, or none verifies, THEN THE Verifier SHALL fail closed.
7. IF the Revocation_Cache file is unreadable, malformed, too large or of an unknown version, THEN THE Verifier SHALL fail closed for every owner and SHALL NOT start a new cache.
8. THE Revocation_Cache SHALL be bounded in owners and size, SHALL be written with file mode 0600, and SHALL hold no personal data.
9. THE Verifier SHALL fetch at most once per owner DID per refresh interval (default 15 seconds) unless it has no cached list, and SHALL limit concurrent fetches.
10. THE Verifier SHALL NOT reject a verified list because of its age. THE age of the list SHALL be known to the operator, and the residual risk of a withheld update SHALL be documented (Requirement 21).
11. THE Verifier SHALL use only the Seal for every decision about the list, and the file and network code SHALL be at the edge.

### Requirement 15: The pay tool keeps the Guard's revocation file in sync

**User Story:** As an Owner, I want the Guard and the pay tool to learn my revocations by themselves, so that I never copy a list by hand.

#### Acceptance Criteria

1. WHEN the setting `TTT_REVOCATIONS_URL` (the Revocation_Host base URL) is set, THE Pay_Tool SHALL refresh the list of the binding's owner DID under the Verifier rules before each payment decision, within a short time budget, and the Pay_CLI SHALL provide `ttt-pay revocations sync` to do the same on demand.
2. WHEN the Pay_Tool has a newer verified list, THE Pay_Tool SHALL write to the Guard_Revocation_File the union of the ids already in the file and the ids of the verified list, in the existing `{v: 1, ids}` format, atomically, and only when the union differs from the file.
3. THE sync SHALL never remove an id from the Guard_Revocation_File, and SHALL be idempotent.
4. IF the Guard_Revocation_File exists and does not parse, THEN THE Pay_Tool SHALL NOT overwrite it, and the existing deny behavior for an unreadable list SHALL stay.
5. IF `TTT_GUARD_REVOCATIONS` is not set, THEN THE Pay_Tool SHALL use the union of an empty file list and its Revocation_Cache for its own decisions, and the Pay_CLI SHALL tell the Owner that the Guard sees no list until the setting is set.
6. FOR a seller without a Gatekeeper, a failed or missing sync SHALL NOT block the payment, and the payment SHALL keep the decision it has today from the file.
7. FOR a seller with a Gatekeeper challenge, THE Pay_Tool SHALL deny with a fixed code when no verified list exists for the owner DID (fail closed).
8. THE Pay_Tool's Revocation_Cache SHALL be the file `revocation-cache.json` in the Agent_Store, and the Agent_Store ACL, the Guard path check and the mention check SHALL cover it like the other store files.
9. THE Guard's behavior and its tests SHALL stay unchanged.
10. THE `ttt-pay revocations sync` output SHALL show the version and the number of ids, and SHALL NOT show the JWS text.

### Requirement 16: Delivery of the person presentation to the agent

**User Story:** As an Owner, I want my phone to give my agent the proof of who I am when it receives a mandate, once and with the minimum of personal data, so that the agent can answer a Gatekeeper.

#### Acceptance Criteria

1. WHEN the Wallet delivers a mandate for a Mandate_Offer, THE Wallet SHALL also build a person presentation from the stored person credential with the Seal (disclosing only the claims the Seal's person presentation allows, today only `name`), and SHALL deliver both in one Delivery_Envelope over the existing Relay binding delivery endpoints.
2. THE Relay SHALL NOT change. THE Delivery_Envelope SHALL be a versioned JSON string of at most 6144 bytes, which fits the Relay's 8192 byte body limit.
3. THE Wallet SHALL show the Owner exactly which claim is shared with the agent and SHALL ask for confirmation in the same flow as the mandate, and the person presentation SHALL need no per-use owner signature.
4. IF the Wallet has no valid person credential, THEN THE Wallet SHALL still deliver the mandate alone, in the format used today, and SHALL tell the Owner that Gatekeeper shops will refuse the agent until a person presentation is delivered.
5. THE Pay_CLI `mandate receive` and `mandate import` SHALL accept both the Delivery_Envelope and the plain mandate credential.
6. THE Pay_CLI SHALL run the existing mandate checks unchanged, and SHALL verify the person presentation with the Seal `verifyPersonPresentation` against the Registry key and issuer (`TTT_REGISTRY_DID`), the current clock and the local revocation list, and SHALL check that the person credential subject is the issuer of the agent's binding.
7. THE Pay_CLI SHALL store the person presentation only if every check passes. A failing person presentation SHALL be reported with a fixed message that names the failed check and holds no credential text, and SHALL NOT stop the mandate from being stored.
8. THE Pay_CLI SHALL store the person presentation in `person.json` in the Agent_Store, with file mode 0600, a bounded size, atomic writes, hardened and verified by the same ACL steps as the other store files, and covered by the Guard path check and mention check.
9. THE Pay_Tool SHALL verify the stored person presentation again at each use against the clock and the revocation list, and SHALL NOT rely on the check made at receive time.
10. A new delivery SHALL replace the stored person presentation only after its checks pass.
11. THE person presentation and the owner name SHALL NOT appear in any log, tool result, Challenge, error message or approval text, and SHALL be sent only to a Gatekeeper that sent a Challenge for its own origin (Requirement 17).

### Requirement 17: The pay tool answers a Gatekeeper

**User Story:** As a developer, I want my agent's pay tool to answer a Gatekeeper's challenge by itself and to keep working with shops that have none, so that the same tool works everywhere.

#### Acceptance Criteria

1. THE Pay_Tool SHALL recognize a Challenge in a seller's 402 response with a strict, total parser, bounded in size.
2. THE Pay_Tool SHALL accept a Challenge only if its audience equals the Canonical_Origin of the URL it was asked to pay, its expiry is in the future and at most 300 seconds ahead, and its nonce is well formed, and SHALL otherwise deny with a fixed code.
3. WHEN a valid Challenge is present, THE Pay_Tool SHALL pay without asking only if its decision is `allow` (a verified mandate of that origin covers the payment). WHEN the decision is `ask`, Requirement 22 applies.
4. WHEN a valid Challenge is present, THE Pay_Tool SHALL require a verified person presentation, the agent binding, the verified mandate and a verified revocation list, and SHALL deny with a fixed code for each one that is missing, expired, revoked or unverifiable.
5. THE Pay_Tool SHALL build the key-binding proof with the Seal `createPresentation`, signed by the agent's identity key loaded from the Agent_Store (through the Guard's existing exports, including DPAPI on Windows), with the audience and the nonce of the Challenge, and `iat` from the injected clock.
6. THE Pay_Tool SHALL decrypt the identity key only at the moment of that signing and SHALL NOT keep it afterwards.
7. THE Pay_Tool SHALL create the proof only after the payment decision allowed (or the Owner approved under Requirement 22) and the spend ledger recorded the amount, and SHALL attach the Presentation_Chain only to the retry request to the same origin, together with the x402 payment payload.
8. THE Pay_Tool SHALL answer one Challenge at most once per call, and SHALL NOT loop: if the seller answers 402 again after the chain was sent, the call SHALL end with a fixed error code.
9. WHEN the Gatekeeper rejects the chain, THE Pay_Tool SHALL return a fixed error that carries the rejection code only if it is in the closed list of Requirement 9, and SHALL treat the seller's message as untrusted data, truncated and marked as in agent-payments Requirement 12.
10. FOR a seller whose 402 carries no Challenge, THE Pay_Tool SHALL behave exactly as today: no identity key read, no person presentation read, no extra header, same results and same errors.
11. THE Pay_Tool SHALL put no key, no credential, no owner name and no KB-JWT in any output, log or error, and the decision log SHALL record only a fixed word for the Gatekeeper outcome.
12. THE Pay_Tool SHALL keep making no LLM call and SHALL keep all limit checks of agent-payments before anything is signed.

### Requirement 18: Existing behavior is preserved

**User Story:** As a maintainer, I want everything that works today to keep working, so that the shop side weakens nothing.

#### Acceptance Criteria

1. THE existing Seal, Guard, Pay, Relay, Registry and Wallet tests, including the property tests, SHALL pass without being weakened or deleted.
2. THE `apps/relay` SHALL NOT change, and `packages/guard/hooks/crew-hooks.json` SHALL stay byte for byte as it is.
3. FOR a seller without a Challenge, THE Pay_Tool results, error codes and decision log entries SHALL be the same as before this feature (a preservation property over generated 402 responses without a Challenge).
4. THE Registry's existing routes SHALL return the same responses as before this feature.
5. THE Guard's decisions, logs and tests SHALL be unchanged, and the only Guard changes allowed SHALL be additive entries in its list of protected store files and an additive field on the result of `askOwner` that returns the verified Challenge and the Owner's answer text after an approval.

### Requirement 19: Property tests for every security rule

**User Story:** As the Owner, I want each security rule expressed as a property, so that the evidence for the judges is executable.

#### Acceptance Criteria

1. THE spec SHALL define each of the following as a fast-check property with at least 100 runs, tagged `Feature: gatekeeper, Property N`:
   - a presentation whose KB-JWT is signed by a key other than the bound agent key, or a binding not signed by the owner key of the person credential, is always rejected;
   - an expired or revoked binding or mandate is always rejected;
   - an unknown, expired or reused Library_Nonce is always rejected, and a chain is accepted at most once;
   - a payment whose Payer is not the mandate `payerAddress` is always rejected, and a payment with the right payer and everything else valid is accepted;
   - a payment never passes outside the mandate's money limits (amount per payment, amount per day, network, asset, counterparty, date range), and never on any network or asset other than Base Sepolia test USDC;
   - for any rejected input the facilitator is called zero times and no content is served (nothing is settled);
   - for any unverifiable, missing or never-seen revocation list, the Gatekeeper and the pay tool reject (fail closed), and for any throwing dependency the Gatekeeper rejects;
   - a Signed_Revocation_List with any byte changed, signed by another key, with another `typ` or for another DID never verifies, and signing then verifying returns the same list;
   - for any sequence of candidate lists, the cached `version` never decreases, and a lower or conflicting version is never accepted (anti-rollback, also across a simulated restart);
   - the Registry never overwrites a stored list with a lower or equal version, never stores an invalid list, and serves after a simulated restart exactly what it stored;
   - the sync of the Guard_Revocation_File only adds ids, is idempotent and never writes over an unparsable file;
   - the Wallet's list versions are strictly increasing, and a failed publish never removes a revoked id;
   - the Library's daily ledger equals exact arithmetic under concurrent requests, and never lets the total of a mandate pass `maxAmountPerDay`;
   - the presentation message parser and the Challenge parser are total (never throw) and reject every malformed input;
   - every Seal failure reason maps to a friendly code and message, and no message or page text contains a banned occult word, a forbidden character description, a secret or text from the request;
   - a Library_Approval for another amount, shop, Pay_To, asset, network, agent, owner key or Library_Nonce is always rejected, an approval is never accepted twice, and a payment outside the mandate without a valid approval is always rejected;
   - approval freshness comes only from the Library_Nonce in the signed purpose (issued by this Library, unexpired, consumed once), whatever expiry the agent claims, and an approval whose audience is not the agent DID of the verified binding is always rejected;
   - an approval never makes a payment pass when the payer, network, asset, counterparty, dates, signature, expiry or revocation is at fault, never changes a mandate limit seen by a later payment, and always counts toward the Library's daily total;
   - the `ttt-pay/2` purpose either returns text of at most 256 characters that parses back to the same facts, or fails with a too-long error without cutting any field, and every Library_Origin of at most 80 characters fits with the Allowed_Network and a 22-character nonce;
   - the pay tool presents a chain only to the audience it was asked to pay, never for another origin, and never when the decision is not `allow`;
   - no private key (agent identity key, pay key) and no credential text appears in any output, log or error of the Library, the pay tool or the CLI.
2. A test SHALL check that every Page lists existing sources (Requirement 2.4).
3. THE tests SHALL use generated keys at run time and SHALL print none of them.
4. THE tests SHALL use a fake facilitator and a fake Revocation_Host, and SHALL NOT need the network, except the opt-in live test of Requirement 21.

### Requirement 20: Conventions, supply chain and testnet

**User Story:** As the Owner, I want the usual project rules applied to the new code, so that nothing unreviewed enters the repository.

#### Acceptance Criteria

1. EVERY new `package.json` and every dependency changed by this spec SHALL use an exact version with no range, `pnpm-lock.yaml` SHALL be committed, and no dependency that a task does not use SHALL be added.
2. EVERY new dependency version SHALL have been published at least 7 days before it is added, or the reason SHALL be written next to the pin or in `minimumReleaseAgeExclude` of `pnpm-workspace.yaml`.
3. THE spec tasks SHALL check each new package name and version on the registry before installing it.
4. THE code, config, docs and demo SHALL be testnet only: no mainnet identifier, no real money, no real funds, except tests that assert a refusal.
5. THE tasks and docs SHALL run tools with `pnpm exec` or package scripts and SHALL NOT use `npx`.
6. NO LLM SHALL be on any verification path.
7. THE app SHALL be configured by environment only and SHALL ship an `.env.example` with no real secret, so that it can be deployed over HTTPS later.
8. THE code, comments, docs and UI text SHALL be in English, with small pure functions in the Seal and side effects at the edges.
9. NO private key SHALL appear in any output, log, test fixture or document.

### Requirement 21: Documentation, live check and housekeeping

**User Story:** As the Owner, I want the threat model, the Kiro usage log and the steering to match what was built, so that judges can read an honest description.

#### Acceptance Criteria

1. THE file `docs/threat-model.md` SHALL get a "Gatekeeper" section: what it blocks (a hijacked chat account, a fake agent, a stolen or replayed presentation, a payment from another wallet, a revoked agent), what it does not protect, and how the hook order guarantees nothing is settled for a rejected agent.
2. THE file `docs/threat-model.md` SHALL get a "Revocation list: host trust model" section: the host is untrusted, the signature protects integrity, the host can withhold or delay an update and can serve an older signed list to a verifier that never saw a newer one, it cannot forge or lower a version for a verifier that did, and the host learns which owner DIDs are checked.
3. THE threat model SHALL list the residual risks: a stale list when the host is unreachable (the newest cached copy is used), a first-time verifier that is served an old list, the nonce store filled by an attacker, the facilitator and the Library as single points, a person credential revoked by the Registry (not covered by the owner's list), the owner device compromised, and the interaction with sellers that have no Gatekeeper.
4. THE file `docs/kiro-usage.md` SHALL get a section for this spec: the spec workflow, steering, the discovery of the `onBeforeVerify` hook, the MCP tool change, hooks, Crew and property-based testing.
5. THE file `.kiro/steering/product.md` flow 4 SHALL describe the HTTP presentation as modelled on SD-JWT VC and aligned with the OID4VP verifier challenge idea, SHALL say that the agent verifying the shop's credential and OID4VP endpoints are out of scope, and SHALL NOT contain the word "compliant".
6. THE file `.kiro/specs/agent-payments/tasks.md` SHALL show task 9.1 as done with the live run of 2026-11-26 (8 of 8 tests passed, two real settlements of 0.01 USDC with the transaction hashes starting `0x57b2eba792bb` and `0x82a0d1eb08ef`), and SHALL keep task 9.2 open.
7. THE app SHALL have a README with the environment variables, how to run it locally, how to deploy it over HTTPS and the pages' review rule (Requirement 2.5).
8. THE spec tasks SHALL include an opt-in live check (`TTT_LIVE=1`) on Base Sepolia of the full flow: the pay tool pays a page of the Library inside the demo mandate, buys a notebook with the Owner's approval, and a rejected agent is refused before any settlement.
9. THE file `.kiro/steering/structure.md` SHALL describe the Gatekeeper as sitting in front of an x402 shop (the Lab Library), with the presentation travelling over HTTP, and SHALL NOT mention OID4VP for it.

### Requirement 22: Owner approval for a purchase outside the mandate

**User Story:** As an Owner, I want to approve on my phone a purchase that is bigger than my mandate allows, bound to that exact purchase, so that the agent can finish a purchase I agree to and nobody can reuse my approval for anything else.

#### Acceptance Criteria

1. WHEN a valid Challenge is present and the payment decision is `ask` because of `over_payment_limit` or `over_daily_limit`, THE Pay_Tool SHALL ask the Owner through the existing Relay Challenge flow, with the same cooldown, burst pause and decline handling as agent-payments.
2. WHEN a valid Challenge is present and the decision is `ask` for `no_mandate` (including a mandate outside its dates), or is a deny, THE Pay_Tool SHALL deny with a fixed code and SHALL NOT ask the Owner, because the chain needs a mandate for that origin and the dates, payer, network, asset and counterparty are never approvable.
3. THE Seal SHALL export a pure builder and a strict total parser for a new purpose version, `ttt-pay/2 s=<origin> p=<payTo> a=<amount> t=<asset> n=<network> r=<reason> k=<Library_Nonce>`, with the reasons `over_payment_limit` and `over_daily_limit`, at most 256 characters, single spaces, fixed order, and no field ever shortened. THE existing `ttt-pay/1` grammar and its tests SHALL stay unchanged.
4. THE builder SHALL fail with a too-long error instead of cutting a field. THE Library SHALL refuse to start if the Library_Origin is longer than 80 characters, which guarantees that the purpose fits with the Allowed_Network, a 22-character nonce and an amount of up to 10 digits.
5. THE Wallet SHALL parse `ttt-pay/2`, show the same payment summary as for `ttt-pay/1`, state that the approval is for one purchase at that shop and can be used once, and keep refusing approval for another network or asset.
6. WHEN the Owner approves, THE Pay_Tool SHALL keep the signed Challenge and the Owner's answer text in memory for that call only, and SHALL attach both to the presentation. THE Pay_Tool SHALL NOT store them on disk, log them or return them in a tool result.
7. THE Pay_Tool SHALL limit the approval deadline to the Challenge expiry minus 10 seconds, and SHALL deny with a fixed code, without asking, if less than 20 seconds remain.
8. THE Gatekeeper SHALL look for a Library_Approval only when the chain is valid and its only fault is that the amount exceeds `maxAmountPerPayment` (`amount_exceeded`), or the chain is valid and the daily total would pass `maxAmountPerDay`. THE Gatekeeper SHALL otherwise reject with the original code.
9. FOR the amount fault, THE Gatekeeper SHALL use the Seal `verifyChainParts` and SHALL check, with the Seal `authorize` and the amount replaced by `maxAmountPerPayment`, that the counterparty, network, asset, payer and dates all pass.
10. THE Gatekeeper SHALL accept a Library_Approval only if all of these hold, and SHALL reject with an approval code otherwise:
    - the signature verifies with the Seal `verifyChallengeResponse` against the binding's owner key, and its own nonce is consumed once in the Library's approval nonce store;
    - the Challenge audience is the agent DID of the verified binding;
    - freshness is taken only from the Library_Nonce named by `k`, and the Gatekeeper ignores any expiry the agent sends, because the Owner does not sign it (the Gatekeeper builds the Challenge it hands to the Seal with the expiry of its own nonce);
    - the purpose parses as `ttt-pay/2` and its origin, `payTo`, amount, asset and network are exactly the Library_Origin, Pay_To, the amount of the matched requirement, the Allowed_Asset and the Allowed_Network of this request;
    - its `k` equals the Library_Nonce of the key-binding proof, and that nonce was issued by this Library, is unexpired and is consumed once.
11. THE Gatekeeper SHALL make every check before it consumes anything. IT SHALL then consume the approval's own nonce, then the Library_Nonce, then record the amount in the daily ledger, and SHALL reject if any of these fails.
12. A Library_Approval SHALL NEVER raise a mandate limit, SHALL NOT change the mandate, and SHALL be valid for that one purchase only.
13. THE amount of an approved purchase SHALL be recorded in the Library's daily ledger under the mandate id like any accepted payment, so that it counts toward the daily total seen by later payments.
14. WITHOUT a valid Library_Approval, THE Gatekeeper SHALL always reject a payment outside the mandate limits.
15. THE demo mandate for the Library SHALL have `maxAmountPerPayment` 20000 and `maxAmountPerDay` 100000, so that a Page (10000) passes alone and a Notebook (30000) needs the Owner's approval. THE README and the live check SHALL use it.
16. FOR a seller without a Challenge, THE Pay_Tool and the Wallet SHALL keep the `ttt-pay/1` flow exactly as today.
17. THE decision SHALL be plain code. NO LLM SHALL take part.