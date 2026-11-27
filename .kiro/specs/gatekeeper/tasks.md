# Implementation Plan: gatekeeper

## Overview

This plan builds the shop side: the Lab Library with its Gatekeeper (`apps/gatekeeper`), the owner-signed revocation list (Seal, `packages/revocation`, Registry, Wallet), person presentation delivery, and the agent's answer to a Gatekeeper in `packages/pay`. Testnet only: Base Sepolia `eip155:84532`, test USDC. No LLM on any verification path.

Run tests with package scripts only, for example `pnpm --filter @trick-or-trust/seal test -- --run`, `pnpm --filter @trick-or-trust/gatekeeper test -- --run`, `pnpm --filter @trick-or-trust/pay test -- --run`, `pnpm --filter @trick-or-trust/registry test -- --run`, `pnpm --filter @trick-or-trust/wallet test -- --run`, `pnpm --filter @trick-or-trust/revocation test -- --run`. Never use `npx`. All tasks are required. No private key in any output, log, document or test fixture; test keys are generated at run time and never printed. Every property test is fast-check with at least 100 runs, tagged `Feature: gatekeeper, Property N`.

Dependencies: exact pins only, copied from `packages/pay/package.json` (`hono` 4.13.19, `@x402/core`, `@x402/evm`, `@x402/hono` 2.31.0, `viem` 2.58.0, `@hono/node-server` 2.1.11, `fast-check` 4.10.3, `typescript` 7.0.2, `vitest` 5.1.1, `@types/node` 22.20.5). `@hono/node-server` 2.1.11 is already listed in `minimumReleaseAgeExclude` of `pnpm-workspace.yaml`; reuse that reason. Check any other new package name and version on the registry first, and add none that a task does not use.

Do not change `apps/relay` or `packages/guard/hooks/crew-hooks.json`. Guard changes are limited to the two additive changes in tasks 5.1 and 5.2.

Already done before the tasks (not repeated): `.kiro/steering/product.md` flow 4, `.kiro/steering/structure.md` (Gatekeeper line and the `revocation/` line), `.kiro/steering/tech.md` (no OID4VP as implemented protocol), and task 9.1 of `agent-payments` marked done.

## Order

- Task 1 comes first: oracles and baselines are written and run green on the unchanged code, before any change.
- Tasks 2 (Seal), 3 (revocation package), 5 (Guard) and 4 (Registry) come before the Gatekeeper (7) and the pay tool (8). The Wallet (6) needs 2 and 4.
- Task 7.4 and task 9.3 are OWNER ACTIONS. Pages stay `reviewed: false` until the Owner says which ones to set to `true`.

## Tasks

- [x] 1. Baselines and steering checks (first, before any change)
  - [x] 1.1 Preservation baselines on the unchanged code
    - Copy the current `verifyChain` into a test-only `packages/seal/src/legacy-chain.oracle.ts`; write a differential property test that compares `verifyChain` with the oracle on generated chains (valid, expired, revoked, wrong key, wrong audience, wrong nonce, payment and non-payment mandates); run it green
    - In `packages/pay`, add a fixture test that records results, error codes and decision log entries of the pay tool against generated 402 responses without a challenge; run it green
    - In `packages/guard`, add a test that pins the decision log line and exit codes of the ask flow (`askOwner` outcomes) byte for byte
    - **Property 21: Preservation**
    - **Validates: Requirements 17.10, 18.1, 18.3, 18.5, 22.16**
  - [x] 1.2 Steering consistency test
    - Extend `packages/pay/src/steering.test.ts` (or add a sibling test) to check: `product.md` flow 4 contains "modelled on" and "aligned with" and not "compliant"; `structure.md` describes the Gatekeeper as in front of the Lab Library with the presentation over HTTP and has the `revocation/` line; `tech.md` does not list OID4VP as a protocol we implement
    - _Requirements: 5.7, 21.5, 21.9_

- [x] 2. Seal additions (pure, no Node-only API)
  - [x] 2.1 `revocation-signed.ts`
    - `REVOCATION_LIST_JWS_TYP`, `signRevocationList` (through the `Signer` callback path), `verifyRevocationList` (key from the `did:jwk`, `typ`, `v`, ids, `version`, `iat`, `iss`), `acceptRevocationList`; bounds of 1000 ids and 96 KiB; new failure reason `revocation_rollback`; update every test that lists `FAILURE_REASONS`
    - Unit tests with fixed cases (boundaries, other `typ`, other DID, tampered byte)
    - _Requirements: 11.1 to 11.9_
  - [x] 2.2 Property tests for the signed list
    - **Property 8: Signed list integrity** (round trip; any changed byte, another key, another `typ` or another expected DID fails; no other JWS kind verifies as a list and a list verifies as none of them; never throws)
    - **Property 9 (pure part): Anti-rollback** (for any sequence of candidates, `acceptRevocationList` never lowers the accepted version; same version with other content is a rollback)
    - **Validates: Requirements 11.1, 11.4, 11.5, 11.7, 11.8, 14.3**
  - [x] 2.3 `purpose-v2.ts`
    - `buildGatekeeperPurpose` and `parseGatekeeperPurpose` for `ttt-pay/2 s= p= a= t= n= r= k=` with reasons `over_payment_limit` and `over_daily_limit`, a 22-character nonce, at most 256 characters, never cutting a field; leave the `ttt-pay/1` module in the Guard untouched
    - **Property 20: Purpose v2** (round trip or `purpose_too_long`; every origin of at most 80 characters fits with the Allowed_Network, a 22-character nonce and a 10-digit amount; the parser is total)
    - **Validates: Requirements 22.3, 22.4**
  - [x] 2.4 Split `verifyChain` and add `verifyChainParts`
    - Move the body into `verifyChainCore(args, ctx, { authorizeAndConsume })`; `verifyChain` keeps its behavior; `verifyChainParts` runs steps 1 to 6 and returns the facts and the limits with no `authorize` and no nonce use; add `mandateId`, `ownerDid` and `agentDid` to `ChainSuccess` as additive fields
    - Re-run the differential test of 1.1 and the existing chain tests unchanged
    - **Property 21 (chain): Preservation** (`verifyChain` equals the oracle; the new fields equal the credential ids and DIDs)
    - **Validates: Requirements 7.1, 11.11, 18.1, 22.9**
  - [x] 2.5 Exports and browser compatibility
    - Export the new API from `index.ts`; extend the browser bundle, no-Node and architecture tests to cover the three new modules
    - _Requirements: 11.10, 22.3_
  - [x] 2.6 Checkpoint: `pnpm --filter @trick-or-trust/seal test -- --run`, `typecheck` and `build` pass; ask the user if questions arise

- [x] 3. `packages/revocation` (Seal only; HTTP client and file system injected)
  - [x] 3.1 Scaffold
    - Package `@trick-or-trust/revocation` with exact pins, scripts `build`, `typecheck`, `test`, and a test that every `package.json` of this spec has exact versions only and no `npx`
    - _Requirements: 20.1, 20.2, 20.3, 20.5_
  - [x] 3.2 Verifier
    - `createRevocationVerifier` with ports: cache file `revocation-cache.json` (0600, 1000 owners, 1 MiB), re-verify on load, 15 s refresh interval, 2 s fetch timeout, 128 KiB size limit, at most 4 concurrent fetches with shared in-flight fetches, atomic write of the cache before a new list is returned, cache used when the host fails or answers an older or invalid list, `revocation_unavailable` when nothing verified exists, a bad cache file fails closed for every owner and is never replaced
    - **Property 9: Anti-rollback** (the cached version never decreases for any sequence of host answers, also after a simulated restart that reloads the file)
    - **Property 7 (list): Fail closed** (never seen, bad cache, throwing ports)
    - **Validates: Requirements 14.1 to 14.11, 8.4, 8.6**
  - [x] 3.3 `syncGuardFile`
    - Union of the ids in the Guard file and the verified list, atomic write only when the union differs, never removes an id, never overwrites an unparsable file
    - **Property 11: Guard file sync**
    - **Validates: Requirements 15.2, 15.3, 15.4**
  - [x] 3.4 Checkpoint: `pnpm --filter @trick-or-trust/revocation test -- --run`, `typecheck` and `build` pass; ask the user if questions arise

- [x] 4. Registry additions (additive)
  - [x] 4.1 `revocation-store.ts`
    - One file per owner (`<sha256(did)>.jws`) in `REGISTRY_DATA_DIR/revocations/`, temporary file and rename, mode 0600, mutex, verify every file on start (serve only those that verify, never delete or rewrite a failing one), caps of 1000 owners, 100 KiB per file and 16 MiB in total, a full store rejects a new owner and evicts nothing
    - **Property 10: Registry store** (versions only rise, invalid lists never stored, exact round trip after a simulated restart, no eviction)
    - **Validates: Requirements 12.2 to 12.8**
  - [x] 4.2 Routes
    - `PUT /v1/revocations` and `GET /v1/revocations?did=` with the answers of the design; add `/v1/revocations` to `CORS_PATHS`; existing body limit, rate limit and security headers; 503 when `REGISTRY_DATA_DIR` is unset; the DID is never logged
    - Integration tests: publish, conflict 409 with the stored version, unknown DID 404, bad DID 400, restart round trip; the existing Registry tests pass unchanged
    - _Requirements: 12.1, 12.9 to 12.13, 18.4_
  - [x] 4.3 Configuration and README
    - `REGISTRY_DATA_DIR` in config and `.env.example`; README section on persistence until 2027-01-29, a snapshot before judging, the data directory kept out of Git, and the host trust model in one paragraph
    - _Requirements: 12.4, 12.5_
  - [x] 4.4 Checkpoint: `pnpm --filter @trick-or-trust/registry test -- --run`, `typecheck` and `build` pass; ask the user if questions arise

- [x] 5. Guard: two additive changes
  - [x] 5.1 `askOwner` returns the evidence
    - On exit 0 the result carries `evidence: { challenge, jws }`; the Guard ignores it; the baseline of 1.1 and the whole Guard suite pass unchanged
    - _Requirements: 18.5, 22.6_
  - [x] 5.2 Protected store files
    - Add `person.json` and `revocation-cache.json` to `STORE_FILES`; update the tests that pin the list; tests that the path check and the mention check deny calls that reach or name them
    - _Requirements: 15.8, 16.8_
  - [x] 5.3 Checkpoint: `pnpm --filter @trick-or-trust/guard test -- --run`, `typecheck` and `build` pass; ask the user if questions arise
- [x] 6. Wallet
  - [x] 6.1 Store: signed list, version and published version
    - `KeyStore` gets `getSignedList`, `setSignedList`, `getPublishedVersion`, `setPublishedVersion`; the singleton `revocations` store gets the keys `signed` and `published` (no IndexedDB schema bump); memory store the same; tests for both stores
    - _Requirements: 13.2_
  - [x] 6.2 Sign and publish flow
    - `flows/publish-revocations.ts`: one unlock grant naming `revoke` and `revocation-list`, `signRevocationList` through the Wallet `Signer`, version persisted before `PUT /v1/revocations`, publish only to the Registry host in the allowed hosts, retry state, ids limited to binding and mandate ids
    - **Property 12: Wallet publishing** (versions strictly increase for any sequence; a failed sign or publish never removes a revoked id from the local list)
    - **Validates: Requirements 13.1, 13.2, 13.7, 13.8, 13.9**
  - [x] 6.3 Triggers
    - Publish after every revocation; on open compare with `GET /v1/revocations?did=` and re-send the stored signed text when the host is behind; on the first mandate delivery sign and publish the current list (empty if nothing was revoked) when none was ever published; the old unsigned list is parsed and signed at the next signature, losing no id; a reset does not publish
    - _Requirements: 13.3 to 13.6, 13.10_
  - [x] 6.4 Delivery envelope
    - `flows/mandate-offer.ts`: build `{"v":1,"mandate","person"}` with `createPersonPresentation` when a valid person credential exists, show the shared claim and confirm in the same step as the mandate, at most 6144 bytes, fall back to the plain mandate with a visible notice when there is no valid person credential or the envelope is too large; the Relay is untouched
    - **Property 24 (Wallet side): Delivery** (the envelope parses back to the same mandate and person presentation; never above the size limit)
    - **Validates: Requirements 16.1 to 16.4**
  - [x] 6.5 Approval screen for `ttt-pay/2`
    - `PaymentSummary` parses `ttt-pay/1` and `ttt-pay/2`; v2 shows the same fields plus the line that the approval is for one purchase and works once, hides the nonce, keeps approval disabled for another network or asset; component tests
    - _Requirements: 22.5_
  - [x] 6.6 Status and copy
    - Show the published version and a short playful status (published, not yet published, retry) in `ui/messages.ts`; theme rules apply (own ghost, never Kiro's, never the Universal monster look)
    - _Requirements: 13.11_
  - [x] 6.7 Checkpoint: `pnpm --filter @trick-or-trust/wallet test -- --run`, `typecheck` and `build` pass; ask the user if questions arise

- [x] 7. The Library and Gatekeeper (`apps/gatekeeper`)
  - [x] 7.1 Scaffold and configuration
    - Package `@trick-or-trust/gatekeeper` with exact pins; `config.ts` reads only environment variables (`GATEKEEPER_PUBLIC_ORIGIN`, `GATEKEEPER_PORT`, `GATEKEEPER_PAY_TO`, `GATEKEEPER_FACILITATOR_URL`, `GATEKEEPER_REGISTRY_DID`, `GATEKEEPER_REVOCATIONS_URL`, `GATEKEEPER_DATA_DIR`, `GATEKEEPER_NONCE_SECONDS`, `GATEKEEPER_LOG_SIZE`); refuses to start and prints only the variable name; origin must canonicalize, be at most 80 characters and be `https` unless localhost; allow-list of the network, asset and scheme; `.env.example` with no secret; an architecture test that the app does not import `packages/pay` or `packages/guard` and has no LLM client
    - _Requirements: 1.1 to 1.10, 20.7, 22.4_
  - [x] 7.2 Content loader and source checker
    - `content/front-matter.ts` (JSON between `---` lines, total), `content/load.ts` (4096-byte body, required fields, known shelf, only `reviewed: true` pages in the catalog, others listed as "not yet on the shelf"), `content/sources.ts` and a test that every source file exists, matches the allowed patterns and contains the named heading, key or quoted line
    - **Property 22: Content rules** (a page with `reviewed` not `true` has no route and is never in a paid response)
    - **Validates: Requirements 2.2 to 2.5, 2.10, 3.5**
  - [x] 7.3 Write the pages (drafts)
    - Three shelves of 3 to 4 pages each, all `reviewed: false`: "Lab notes" (lessons from building this project), "Field recipes" (common developer fixes), "Keeping your agent safe" (agent security guides, Trick or Trust mentioned honestly as one defense); every claim comes from a listed source (`docs/*.md`, `.kiro/steering/*.md`, `.kiro/specs/**`, `pnpm-workspace.yaml`, `package.json`); a claim with no source is left out (the PowerShell 5.1 stderr note stays out); no "compliant", no occult wording, no Kiro ghost, no Universal monster look
    - _Requirements: 2.1, 2.6 to 2.9, 2.12_
  - [x] 7.4 OWNER ACTION: review every page
    - Kiro does not run this task. The Owner reviews every claim and tells Kiro which pages to set to `reviewed: true`; Kiro then changes only those flags and re-runs the source test
    - Done: all 12 pages reviewed and approved by the Owner on 2026-11-27 (all `reviewed: true`)
    - _Requirements: 2.5, 2.6_
  - [x] 7.5 Nonce book
    - `gatekeeper/challenge.ts`: `issue`, `reserve`, `commit`, `release`, purge, bound 10000 (expired first, then oldest), exactly 128 bits as 22 base64url characters, lifetime 30 to 300 s (default 180), a restart empties it; the bounded `ExpiringNonceStore` for approval nonces; the `TTT-Challenge` header builder
    - **Property 3: Nonce rules** (unknown, expired, used or concurrently reserved nonces are rejected; accepted at most once)
    - **Validates: Requirements 4.1 to 4.8, 6.14**
  - [x] 7.6 Parsers and payload reader
    - `gatekeeper/message.ts` (`TTT-Chain` up to 6144 bytes, `TTT-Approval` up to 3072 bytes, strict, total; the approval header carries no expiry) and `gatekeeper/payload.ts` (payer, value, `to` from the exact EVM payload)
    - **Property 14: Parsers are total**
    - **Validates: Requirements 5.2 to 5.6, 6.4, 6.5**
  - [x] 7.7 Rejection codes and messages
    - `gatekeeper/reject.ts`: the closed code list, a total mapping from every Seal failure reason and Gatekeeper cause, messages of at most 160 characters with a light Halloween touch; banned-word and forbidden-character test over messages and page text
    - **Property 15: Rejections**
    - **Validates: Requirements 9.1 to 9.9**
  - [x] 7.8 Daily ledger
    - `gatekeeper/ledger.ts`: versioned file, 5000 entries, 256 KiB, atomic write, 0600, mutex, `spentInWindow` and `checkDailyLimit` from the Seal, record before accept, an unreadable ledger rejects and is never replaced
    - **Property 13: Daily ledger** (exact arithmetic under concurrent decisions; approved purchases counted)
    - **Validates: Requirements 7.2 to 7.9, 22.13**
  - [x] 7.9 Library_Approval check
    - `gatekeeper/approval.ts`: purpose parses as `ttt-pay/2`; facts equal the request exactly; `k` equals the reserved Library_Nonce; the Challenge audience equals the agent DID of the verified binding; the Challenge handed to `verifyChallengeResponse` is rebuilt as `{ nonce, audience, purpose, expiresAt: <expiry of the Library_Nonce> }`, so no expiry from the agent is ever used; the approval nonce is consumed once; clamped-amount `authorize` check of the other limits
    - **Property 18: Approval binding** (another amount, shop, Pay_To, asset, network, agent, owner key or nonce is always rejected; never accepted twice; without a valid approval a payment outside the mandate is always rejected; freshness comes only from the Library_Nonce in the signed purpose, whatever expiry the agent claims; an audience that is not the agent DID of the verified binding is always rejected)
    - **Property 19: Approval limits** (an approval never overrides a payer, network, asset, counterparty, date, signature, expiry or revocation fault; never changes a mandate limit; always counts toward the daily total)
    - **Validates: Requirements 22.8 to 22.14**
  - [x] 7.10 Verification pipeline
    - `gatekeeper/verify.ts` and `gatekeeper/accepted.ts` as in the design: headers, requirement match, payload facts, nonce reserve, owner DID read, verified revocation list from `packages/revocation`, `verifyChain`, `verifyChainParts` for the amount fault with an approval, daily check, approval check, commit (nonce, then ledger), accepted-payload marker for `onBeforeSettle`; release the reservation on every rejection; catch everything at the boundary
    - **Property 1: Wrong key never passes**
    - **Property 2: Expired or revoked never passes**
    - **Property 4: Payer binding**
    - **Property 5: Money limits**
    - **Property 7: Fail closed** (no verified list, bad ledger or cache, throwing dependency)
    - **Validates: Requirements 6.3 to 6.14, 8.1 to 8.6, 19.1**
  - [x] 7.11 x402 wiring and routes
    - `x402.ts`: `x402ResourceServer` with the exact EVM scheme for the Allowed_Network, `onBeforeVerify` and `onBeforeSettle` hooks, one concrete route per reviewed page (10000) and per shelf with a reviewed page (30000), the Facilitator_URL, `paymentMiddlewareFromHTTPServer`; `app.ts`: outer middleware with `AsyncLocalStorage` that adds `TTT-Challenge` to every paid-route 402 and `TTT-Rejection` plus the friendly `error`; `text/markdown` with `nosniff`; 404 (never 402) for a page not served; a facilitator outage gives a friendly error and no content
    - **Property 6: Nothing settles on rejection** (a facilitator spy sees no verify and no settle for any rejected request; `onBeforeSettle` aborts a payload that was not accepted first)
    - **Validates: Requirements 3.2 to 3.9, 6.1, 6.2, 6.10, 6.12**
  - [x] 7.12 Judges page, catalog and log
    - `pages/html.ts` with one `esc()` helper, `pages/theme.css.ts` with CSS variables and class names and an `.art-slot` region, no script, image, font or external request, the CSP and security headers of the design; `/api/catalog`, `/api/log`, `/healthz`; `log.ts` ring buffer (50 default, 500 max) fed only from pipeline results, no personal data
    - **Property 23: HTML escaping**
    - **Validates: Requirements 10.1 to 10.10, 3.1**
  - [x] 7.13 Bootstrap and header size test
    - `adapters.ts` and `index.ts` (Node fs, fetch, clock, random, `@hono/node-server`); a test that starts the real app on the real Node server and sends a paid retry with realistic maximum sizes (`PAYMENT-SIGNATURE` of about 1.5 KiB, `TTT-Chain` at 6144 bytes, `TTT-Approval` at 3072 bytes, ordinary client headers): the request is read and decided and the total is below 16 KiB; a typical-size case; a case above the limit that gets a clean 431
    - _Requirements: 5.8, 1.1_
  - [x] 7.14 README and deployment notes
    - Environment table, local run, the demo mandate (`maxAmountPerPayment` 20000, `maxAmountPerDay` 100000), HTTPS deployment behind a proxy, the review rule for pages, the single-process rule for the ledger, and the request header sizes: about 11 KiB in total at the limits, the Node 22 default of 16 KiB, some proxies allow only 8 KiB so the proxy needs a higher request header limit
    - _Requirements: 5.9, 21.7, 22.15_
  - [x] 7.15 Checkpoint: `pnpm --filter @trick-or-trust/gatekeeper test -- --run`, `typecheck` and `build` pass; ask the user if questions arise

- [x] 8. Pay tool: answer a Gatekeeper
  - [x] 8.1 Configuration and error codes
    - `TTT_REVOCATIONS_URL` and `TTT_REGISTRY_DID` in `config.ts` (same sources as today); new fixed error codes `challenge_invalid`, `challenge_audience`, `challenge_expired`, `challenge_too_short`, `person_missing`, `person_expired`, `person_invalid`, `revocation_unavailable`, `gatekeeper_requires_mandate`, `chain_unavailable`, `gatekeeper_rejected`, with messages that tell the agent not to retry on its own
    - _Requirements: 15.1, 16.6, 17.2_
  - [x] 8.2 Challenge parser
    - `gatekeeper/challenge.ts`: `parseChallengeHeader` (`none`, `invalid`, or the challenge; total, bounded) and `checkChallenge` (audience equals the asked origin, expiry in the future and at most 300 s ahead, well-formed nonce)
    - **Property 14 (pay side): Parsers are total**
    - **Validates: Requirements 17.1, 17.2**
  - [x] 8.3 Person store and envelope receive
    - `person-store.ts` (`person.json`, 8 KiB, 0600, atomic); `ttt-pay mandate receive` and `import` accept the envelope or a plain credential, run the existing mandate checks, verify the person presentation with `verifyPersonPresentation` (Registry key and issuer from `TTT_REGISTRY_DID`, clock, list) and check that its subject is the binding issuer; a failing person presentation is reported by a fixed line and does not stop the mandate; a new delivery replaces the old only after its checks
    - **Property 24: Delivery** (the receive parser is total; a person presentation is stored only when every check passes)
    - **Validates: Requirements 16.5 to 16.10**
  - [x] 8.4 Revocation wiring and `ttt-pay revocations sync`
    - `revocations.ts` wires `packages/revocation` to the agent store (`revocation-cache.json`), runs `syncGuardFile`, and `loadRevocationList` uses the union of the Guard file and the verified cache; the CLI prints only the version and the number of ids; a failed sync never blocks a seller without a challenge
    - **Property 11 (pay side): Guard file sync**
    - **Validates: Requirements 15.1 to 15.10**
  - [x] 8.5 Gatekeeper approval
    - `gatekeeper/approval.ts`: only `over_payment_limit` and `over_daily_limit` asks go to the Owner through `askOwner` with the `ttt-pay/2` purpose built from facts; any other ask is `gatekeeper_requires_mandate`; the deadline is `min(existing deadline, challenge expiry - 10 s)` and under 20 s left is `challenge_too_short`; the evidence stays in memory for the call only
    - _Requirements: 22.1, 22.2, 22.6, 22.7_
  - [x] 8.6 Chain builder
    - `gatekeeper/chain.ts`: load and re-verify the person presentation and the binding, load the identity key with the Guard's `readAgentIdentity` (DPAPI on Windows), `createPresentation` with `claims: []`, the challenge audience and nonce, `iat` from the clock, drop the key at once; header values for `TTT-Chain` and `TTT-Approval`
    - **Property 17: No secrets in output** (no key and no credential text in any output, log or error)
    - **Validates: Requirements 17.4 to 17.6, 17.11**
  - [x] 8.7 Integration into the pay tool
    - The fetch wrapper reads `TTT-Challenge` from a 402 and adds `TTT-Chain` and `TTT-Approval` to the paid retry of the same origin only; Gatekeeper mode runs only when a challenge is present; the flow of the design (challenge checks, verified list, person presentation, decision, approval, ledger record, x402 signing, chain); one challenge answered once, a second 402 ends with `gatekeeper_rejected` and the closed-list code; the Library's message is untrusted and sanitized
    - **Property 16: Presentation scope** (a chain only to the asked origin, only when the audience equals it, only after allow or approval, never for a seller without a challenge)
    - **Property 21 (pay): Preservation** (the baseline of 1.1 still passes)
    - **Validates: Requirements 17.3, 17.7 to 17.12, 22.1, 22.2**
  - [x] 8.8 README
    - Update `packages/pay/README.md`: the new settings, `ttt-pay revocations sync`, the person presentation, the Gatekeeper behavior and its fixed error codes
    - _Requirements: 15.1, 17.3_
  - [x] 8.9 Checkpoint: `pnpm --filter @trick-or-trust/pay test -- --run`, `typecheck` and `build` pass; ask the user if questions arise

- [x] 9. End to end and live run
  - [x] 9.1 `tools/gatekeeper-e2e`
    - Private workspace package that depends on the Gatekeeper app, `packages/pay` and the Registry app, with a fake facilitator and fake clock: a page inside the demo mandate, a notebook with the Owner's approval, a notebook without approval (rejected before any settlement), a revoked mandate after the Wallet publishes, a wrong payer, a restart of the Library and of the Registry in the middle, a seller without a challenge unchanged
    - _Requirements: 6.1, 6.12, 8.3, 12.5, 17.10, 19.4, 22.14, 22.15_
  - [x] 9.2 Opt-in live tests (`TTT_LIVE=1`)
    - Code only, skipped by default: the pay tool buys a page of the Library inside the demo mandate and a notebook with the Owner's approval on Base Sepolia, and a rejected agent is refused before any settlement
    - _Requirements: 21.8_
  - [x] 9.3 OWNER ACTION: run the live check with the real Wallet and Crew (done 2026-11-27; results in `docs/threat-model.md`, "Live verification record (2026-11-27)")
    - Kiro does not run this task. The Owner deploys or runs the Library, delivers the demo mandate and person presentation from the Wallet, revokes and re-checks, and records the results with the date in the threat model
    - After the live run: remove every "to confirm after the live run" marker that the run settles, then widen the guard docs test (`packages/guard/src/docs.test.ts`, "threat-model.md has the Agent payments section...") back to checking the whole threat model for "to confirm", instead of only the "## Agent payments" section
    - _Requirements: 21.8_

- [x] 10. Documentation
  - [x] 10.1 `docs/threat-model.md`
    - Sections "Gatekeeper", "Revocation list: host trust model" and the residual risks listed in Requirement 21.3, including the header size limit of proxies; statements that depend on the live run are marked "to confirm after the live run"
    - _Requirements: 21.1, 21.2, 21.3_
  - [x] 10.2 `docs/kiro-usage.md`
    - A section for this spec: spec workflow, steering updates, the discovery of the `onBeforeVerify` hook, MCP tool change, hooks, Crew and property-based testing
    - _Requirements: 21.4_

- [x] 11. Final checkpoint
  - Run `pnpm -r typecheck`, `pnpm -r build` and `pnpm -r test`; confirm `git diff` shows no change in `apps/relay` or `packages/guard/hooks/crew-hooks.json`; search the repository for private keys, mainnet identifiers (only refusal tests may contain them), `npx` and the word "compliant" in docs and UI text; confirm that every page still has `reviewed: false` unless the Owner changed it; ask the user if questions arise
  - _Requirements: 18.1, 18.2, 20.4, 20.5, 20.9_

## Notes

- Tasks marked OWNER ACTION are not run by Kiro.
- Each task references requirement numbers for traceability. Property tasks implement the correctness properties of the design, with at least 100 fast-check runs each, tagged `Feature: gatekeeper, Property N`.
- A failing baseline in task 1.1 or a changed Guard decision in task 5.1 stops that task: fix the change, not the baseline.
- Use `pnpm` only; never use `npx`. No test uses real funds, a real wallet key or a mainnet identifier except tests that assert refusal.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["2.1", "2.3", "2.4", "3.1", "5.1", "5.2"] },
    { "id": 2, "tasks": ["2.2", "2.5", "7.1", "8.1"] },
    { "id": 3, "tasks": ["2.6", "3.2", "4.1", "6.1", "7.2", "7.5", "7.6", "7.7", "8.2"] },
    { "id": 4, "tasks": ["3.3", "4.2", "5.3", "6.2", "6.5", "7.3", "7.8", "7.9", "8.3"] },
    { "id": 5, "tasks": ["3.4", "4.3", "6.3", "6.4", "6.6", "7.4", "7.10", "8.4", "8.5", "8.6"] },
    { "id": 6, "tasks": ["4.4", "6.7", "7.11", "7.12", "8.7"] },
    { "id": 7, "tasks": ["7.13", "7.14", "8.8"] },
    { "id": 8, "tasks": ["7.15", "8.9"] },
    { "id": 9, "tasks": ["9.1"] },
    { "id": 10, "tasks": ["9.2", "10.1", "10.2"] },
    { "id": 11, "tasks": ["9.3"] },
    { "id": 12, "tasks": ["11"] }
  ]
}
```