# Design Document

## Overview

This design adds the shop side of Trick or Trust. It has five parts, built on what already exists:

1. **`apps/gatekeeper`**: one Hono server that is the Lab Library (content, prices, x402 routes, a judges page) and its Gatekeeper (a challenge, a chain check, a payer check, a daily limit, an approval check).
2. **Seal additions** (`packages/seal`, additive, pure): a signed revocation list, the `ttt-pay/2` purpose grammar, and `verifyChainParts` plus three more fields in the success value of `verifyChain`.
3. **Revocation plumbing**: the Registry stores the latest signed list per owner in files, the Wallet signs and publishes it, and a small shared package `packages/revocation` fetches, verifies and caches it for the Gatekeeper and the pay tool.
4. **Agent side** (`packages/pay`, additive): answer a Gatekeeper challenge with a presentation chain, ask the Owner for a purchase outside the mandate, keep the Guard's revocation file in sync, and store the person presentation.
5. **Wallet delivery**: the mandate offer delivers the mandate and the person presentation together, and the approval screen understands `ttt-pay/2`.

Everything that decides is plain, deterministic code. No LLM is on any path. The payment flow is the x402 flow of the pinned stack (`@x402/*` 2.31.0, `hono` 4.13.19, `viem` 2.58.0), testnet only (Base Sepolia, test USDC).

### Hook discovery (Requirement 6)

Read in `@x402/core` 2.31.0 (`dist/cjs/x402Client-Wqu4hUX7.d.ts` and `server/index.js`):

| Hook | Where | Runs | Payload | Can stop payment |
|---|---|---|---|---|
| `x402HTTPResourceServer.onProtectedRequest` | HTTP | first, on every request to a protected route | no | `{abort}` gives 403, no payment processing |
| `x402ResourceServer.onBeforeVerify` | resource server | in `verifyPayment`, before the facilitator `verify` | yes, plus `transportContext.request` (adapter: headers, path, method) | `{abort, reason}` makes `verifyPayment` return `isValid:false`; a throw also returns `isValid:false` (`before_verify_hook_error`) |
| `x402ResourceServer.onBeforeSettle` | resource server | before `settle` | yes | `{abort, reason}` |

`processHTTPRequest` calls `verifyPayment` and, when it is not valid, answers 402 with the reason in the `error` field, before the route handler and before any settlement. So **`onBeforeVerify` is the gate** and nothing is settled for a rejected agent. `onBeforeSettle` is a second gate. `onProtectedRequest` cannot see the payer, so it is not used.

### Decisions

| # | Decision | Why | Alternative rejected |
|---|---|---|---|
| D-1 | Challenge in a 402 response **header** `TTT-Challenge`; presentation in request headers `TTT-Chain` and `TTT-Approval` | The x402 payload and its extension echo rules stay untouched. Other x402 clients ignore unknown headers. The pay tool's fetch wrapper can read and add headers without touching the x402 client. | A field in the 402 `extensions`: the server validates the echo of extensions in the payment payload (`extension_echo_mismatch`), so an unknown extension is a risk. A field in `accepts[].extra`: it is part of what the client signs. |
| D-2 | Chain as raw tokens, not JSON in base64 | Compact credentials are already header-safe (`A-Za-z0-9-_.~`). It avoids a 33% base64 overhead. Estimated 4 KiB for `TTT-Chain`, 1.5 KiB for `TTT-Approval`, each below the common 8 KiB per-header proxy limit. | One JSON header of about 6.4 KiB. |
| D-3 | Run all checks in `onBeforeVerify`, with the nonce **reserved** first, **committed** at the end, **released** on any rejection | A concurrent request with the same nonce is refused. A rejection for an earlier reason does not burn the nonce (Requirement 6.14). | Let `verifyChain` consume the nonce: it would burn the nonce before the daily and approval checks run. |
| D-4 | `verifyChain` stays the primary check. A new `verifyChainParts` is used only for a purchase over `maxAmountPerPayment` that carries an approval | `verifyChain` fails with `amount_exceeded` and returns no mandate details, but the approval check needs the owner DID, the agent DID and the limits. | Reimplement the chain in the Gatekeeper (duplicates security code), or skip the limit check (weakens the rule). |
| D-5 | New package `packages/revocation` for the fetch, verify and cache of signed lists | The Gatekeeper (an app) and the pay tool (a package) both need the same edge code, and an app must not depend on `packages/pay` or `packages/guard`. It depends only on the Seal, with the HTTP client and the file system injected. | Duplicate about 250 lines in both. It also needs a line in `structure.md`. **Flagged for your review.** |
| D-6 | Registry persistence: one file per owner in a data directory | See "Persistence options" below. | Memory, the Relay, SQLite, a cloud store. |
| D-7 | Page front matter is a JSON block between `---` lines | Zero new dependencies and a strict, total parser. | YAML (a new dependency and a larger attack surface). |
| D-8 | Library_Nonce lifetime default 180 s, maximum 300 s | An Owner approval needs time on the phone. The pay tool caps the approval wait to the nonce expiry minus 10 s. | 120 s, which leaves about 100 s to find the phone. |
| D-9 | At a Gatekeeper shop only `over_payment_limit` and `over_daily_limit` asks go to the Owner | The Gatekeeper never approves a payer, network, asset, counterparty or date fault. A `no_mandate` ask, which includes a mandate outside its dates, is denied without asking. | Ask for every `ask`: the Owner would sign something the Library must reject. |
| D-10 | The Registry routes use a fixed path `/v1/revocations` and put the owner DID in the query (GET) or in the signed payload (PUT) | The Registry's CORS list is exact paths, and its logger logs the path. A fixed path keeps both unchanged and keeps the DID out of the logs. | `/v1/revocations/:did`: needs a prefix rule in CORS and logs the DID. Requirement 12 wording "DID in the path" is updated to match. |

## Architecture

```mermaid
flowchart LR
  subgraph Phone
    W[Wallet PWA]
  end
  subgraph Agent machine
    P[ttt-pay MCP tool]
    G[Guard]
    AS[(Agent store)]
  end
  subgraph Hosts
    R[Registry]
    RL[Relay]
    L[Library + Gatekeeper]
    F[x402 facilitator]
  end
  W -- PUT signed list --> R
  W -- mandate + person presentation --> RL
  RL --> P
  P -- GET list --> R
  L -- GET list --> R
  P -- GET page, then paid retry with TTT headers --> L
  L -- verify, settle after the Gatekeeper accepts --> F
  P -- approval challenge --> RL
  RL --> W
  P --> AS
  G --> AS
```

Dependency rules (from `structure.md`, with one new package):

- `packages/seal`: no network, no UI, no Node-only API. All new Seal code is pure.
- `packages/revocation` (new): depends on the Seal only. The HTTP client and file system are injected ports.
- `apps/gatekeeper`: depends on the Seal and `packages/revocation`. It does not depend on `packages/pay` or `packages/guard`.
- `packages/pay`: depends on the Seal, the Guard exports and `packages/revocation`.
- `apps/registry`: depends on the Seal (new routes only).
- `apps/wallet`: depends on the Seal and `@trick-or-trust/guard/wire` as today.

### The paid request, end to end

```mermaid
sequenceDiagram
  participant A as Pay tool
  participant L as Library (Gatekeeper)
  participant O as Owner phone
  participant F as Facilitator
  A->>L: GET /library/lab-notes/crew-hooks
  L-->>A: 402 + PAYMENT-REQUIRED + TTT-Challenge (aud, nonce, exp)
  A->>A: decide (mandate, limits, ledger)
  alt inside the mandate
    A->>A: sign x402 payment, build KB-JWT for aud + nonce
  else over a limit (ask)
    A->>O: Relay challenge, purpose ttt-pay/2 ... k=nonce
    O-->>A: signed approval
    A->>A: sign x402 payment, build KB-JWT, keep approval
  end
  A->>L: GET again + PAYMENT-SIGNATURE + TTT-Chain (+ TTT-Approval)
  L->>L: onBeforeVerify: all checks, nonce reserved
  alt rejected
    L-->>A: 402 + friendly error + TTT-Rejection + new TTT-Challenge
  else accepted
    L->>F: verify, then settle
    F-->>L: settled
    L-->>A: 200 page Markdown
  end
```

## Wire protocol

### Challenge (response header on every paid-route 402)

`TTT-Challenge: v=1; aud=<Library_Origin>; nonce=<22 base64url chars>; exp=<unix seconds>`

- Added by an outer Hono middleware after the payment middleware has produced a 402, so it is on the first 402 and on every rejection.
- `exp` is at most 300 s after issue. The middleware issues a fresh nonce for each 402 and stores it in the nonce store.
- The pay tool parser accepts only this exact grammar: four `key=value` pairs, in order, separated by `; `, with strict character sets. Anything else is "no challenge". A header that is present but malformed is a fixed deny code (`challenge_invalid`), so a broken Library cannot make the tool pay without a chain.

### Presentation (request headers on the paid retry)

`TTT-Chain: v=1; nonce=<nonce>; person=<token>; binding=<token>; agent=<token>`

- `person` is the person SD-JWT presentation (`createPersonPresentation` output). `binding` is the binding credential. `agent` is the mandate SD-JWT plus the KB-JWT (`createPresentation` output). All tokens use only `A-Za-z0-9-_.~`.
- Size limit 6144 bytes for the header value. A larger value is rejected before parsing (Requirement 5.3).

`TTT-Approval: v=1; challenge=<base64url(JSON {nonce,audience,purpose})>; answer=<compact JWS>` (only for a purchase outside the mandate). Size limit 3072 bytes. The header carries no `expiresAt`: the Owner does not sign it, so the Gatekeeper never reads one from the agent.

### Rejection

The 402 response carries the standard x402 `error` field, set from the abort reason: `<code>: <friendly message>` (at most 160 characters for the message), and the header `TTT-Rejection: <code>`. The outer middleware gets the code from the hook through an `AsyncLocalStorage` store set up per request, because the hook cannot reach the Hono context. The pay tool reads only `TTT-Rejection`, and only when its value is in the closed code list; the message text is untrusted and goes through `sanitizeBody`.
## Components and Interfaces

### 1. Seal additions (`packages/seal`)

All three modules are pure: no clock reads (the clock is in `ctx`), no I/O, no Node-only API. Each is exported from `index.ts`, and the browser bundle and architecture tests are extended to cover them.

**`revocation-signed.ts`** (Requirement 11)

```ts
export const REVOCATION_LIST_JWS_TYP = 'ttt-revocation-list+jws';
export const MAX_SIGNED_LIST_IDS = 1000;
export const MAX_SIGNED_LIST_BYTES = 96 * 1024;

export interface SignedRevocationList {
  readonly list: RevocationList;   // sorted, unique ids
  readonly version: number;        // positive safe integer
  readonly iat: number;            // seconds
  readonly owner: Did;
}

// Header { alg: 'ES256', typ }, payload { v: 1, ids, version, iat, iss: ownerDid }.
export function signRevocationList(args: { ownerKey: SigningKey; ownerDid: Did; ids: readonly string[]; version: number },
  ctx: { clock: Clock }): Promise<Result<{ jws: string }>>;

// Total. Key from the did:jwk, typ, v, ids, version, iat, `iss === expectedOwner`.
export function verifyRevocationList(args: { jws: string; expectedOwner: string }): Promise<Result<SignedRevocationList>>;

// Pure. `cached` is the newest verified copy or undefined.
export type Acceptance = { kind: 'accept' } | { kind: 'unchanged' } | { kind: 'rollback' };
export function acceptRevocationList(cached: SignedRevocationList | undefined, candidate: SignedRevocationList): Acceptance;
```

- Signing goes through the existing `Signer` callback path, the same as `signChallenge`, so the Wallet never holds a `PrivateJwk`.
- The header `typ` is checked first. A challenge, a decline, a proof or a credential JWS has another `typ` and fails with `invalid_input`; a list fails the same way in their verifiers.
- `acceptRevocationList`: no cache accepts; a higher version accepts; the same version and the same canonical content (`serializeRevocationList` of both) is `unchanged`; anything else is `rollback`. So the cached version never decreases.
- New failure reasons: `invalid_revocation_list` already exists and is reused for a bad payload; `revocation_rollback` is added for the Registry's conflict mapping. No existing mapping changes.

**`purpose-v2.ts`** (Requirement 22.3, 22.4)

```ts
export const GATEKEEPER_PURPOSE_PREFIX = 'ttt-pay/2';
export const GATEKEEPER_PURPOSE_REASONS = ['over_payment_limit', 'over_daily_limit'] as const;
export const MAX_GATEKEEPER_ORIGIN_LENGTH = 80;
export interface GatekeeperPurpose { origin: string; payTo: string; amount: number; asset: string; network: string;
  reason: 'over_payment_limit' | 'over_daily_limit'; nonce: string }
export function buildGatekeeperPurpose(facts: GatekeeperPurpose): { ok: true; value: string } | { ok: false; error: 'purpose_too_long' | 'invalid_field' };
export function parseGatekeeperPurpose(text: unknown): GatekeeperPurpose | undefined;
```

Grammar: `ttt-pay/2 s=<origin> p=<payTo> a=<amount> t=<asset> n=<network> r=<reason> k=<nonce>`. The nonce must match `^[A-Za-z0-9_-]{22}$`. The builder never shortens a field. Length with the Allowed_Network (12 characters), an amount of 10 digits, and a 22-character nonce:

`9 (prefix) + 3 + origin + 45 (p) + 13 (a) + 45 (t) + 15 (n) + 21 (r, up to 18) + 25 (k) = 176 + origin`

so an origin of at most 80 characters always fits in 256. The Library checks this at start-up (`origin.length <= 80`). The pay tool still handles `purpose_too_long` by denying. The existing `ttt-pay/1` module in `packages/guard/src/wire` is not touched. The Wallet imports the v2 module from the Seal (it already depends on it).

**`chain.ts`** (Requirement 7.1, 22.9)

- `ChainSuccess` gets three additive fields: `mandateId: string`, `ownerDid: Did`, `agentDid: Did`. Existing fields and tests are unchanged.
- The body of `verifyChainImpl` is split into `verifyChainCore(args, ctx, { authorizeAndConsume: boolean })`. `verifyChain` calls it with `true` and is behavior-identical. `verifyChainParts` calls it with `false`: it runs steps 1 to 6 (person, binding, mandate, links, key-binding proof, counterparty equals audience) and returns `{ ownerClaims, limits, mandateId, ownerDid, agentDid, ownerKey }`. It does not run `authorize` and does not touch the nonce store. A differential property test compares `verifyChain` before and after the split on generated chains (it keeps `legacy-chain.oracle.ts`, like the existing limits oracle).

### 2. `packages/revocation` (Requirements 14, 15)

```ts
export interface RevocationPorts {
  fetchList(did: string, signal: AbortSignal): Promise<{ status: number; body: string } | undefined>; // GET <base>/v1/revocations?did=
  fs: { read(path): Promise<string | undefined>; writeAtomic(path, text, mode): Promise<void> };
  clock: () => number;
}
export interface RevocationVerifier {
  /** The newest verified list for `did`, from the host if reachable and newer, else from the cache. */
  get(did: string): Promise<{ ok: true; value: SignedRevocationList } | { ok: false; code: 'revocation_unavailable' }>;
  /** Cache-only view, no network (judges page, tests). */
  peek(did: string): SignedRevocationList | undefined;
}
export function createRevocationVerifier(cfg: { baseUrl; cachePath; refreshMs; fetchTimeoutMs; maxOwners }, ports: RevocationPorts): RevocationVerifier;
```

Algorithm of `get(did)`:

1. Load the cache once (`revocation-cache.json`, `{ v: 1, owners: { [did]: jws } }`, mode 0600, at most 1000 owners and 1 MiB). A cache file that is unreadable, malformed, too big or of another version makes every `get` return `revocation_unavailable` (Requirement 14.7). It is never replaced by an empty one.
2. Every cached entry is verified again with `verifyRevocationList` when loaded; one that fails is dropped from memory and kept on disk untouched.
3. If the cached copy is younger than `refreshMs` (default 15 s), return it. Otherwise fetch with a 2 s timeout and a 128 KiB size limit. At most 4 fetches run at once; a fetch for a DID already in flight is shared.
4. A fetched body is verified with `verifyRevocationList(…, did)`. A failure or a non-200 answer discards it. A verified candidate goes through `acceptRevocationList`. On `accept`, the new JWS is written to the cache file atomically **before** it is returned. On `unchanged` or `rollback`, the cache stays.
5. If the fetch failed or was discarded, return the cached copy. If there is none, return `revocation_unavailable`.

The version never decreases because step 4 is the only place the cache changes, and it goes through the pure accept function. The age of a list is `now - iat`; it is exposed through `peek` for the operator and never used to reject (Requirement 14.10).

`syncGuardFile(verifier, ports, { guardFilePath, did })` (Requirement 15.2 to 15.4) is also in this package: it reads the Guard file; if it does not parse it returns `{ wrote: false, reason: 'unparsable' }` and writes nothing; otherwise it computes the union of the file ids and the verified ids with the Seal's `normalize`-compatible helper, and writes `serializeRevocationList(union)` atomically only if the union differs. It never removes an id and a second run writes nothing.

### 3. The Library and Gatekeeper (`apps/gatekeeper`)

```
apps/gatekeeper/
  content/<shelf>/<page>.md          Pages (reviewed: false until you say so)
  src/
    config.ts                        env -> Config, refuses to start on a bad value
    index.ts                         bootstrap: Node adapters, serve()
    app.ts                           createApp(deps): Hono app (routes, middlewares)
    content/
      front-matter.ts                total JSON front matter parser
      load.ts                        loads, validates, builds the catalog (reviewed pages only)
      sources.ts                     source checker used by a test
    x402.ts                          resource server, routes from the catalog, hook registration
    gatekeeper/
      challenge.ts                   NonceBook (issue, reserve, commit, release, purge) + header builder
      message.ts                     TTT-Chain and TTT-Approval parsers (total)
      payload.ts                     reads payer, value, to from the exact EVM payload
      verify.ts                      the decision pipeline (pure over ports)
      approval.ts                    Library_Approval check
      ledger.ts                      daily ledger (pure transitions + file edge)
      reject.ts                      closed code list, Seal reason mapping, friendly messages
      accepted.ts                    accepted-payload marker for onBeforeSettle
    log.ts                           Verification_Log ring buffer
    pages/ (html.ts, theme.css.ts)   judges page, escaping helper, CSS variables
    adapters.ts                      node:fs, fetch, clock, random
```

**Routes**

| Route | Price | Notes |
|---|---|---|
| `GET /` | free | Judges page (HTML). |
| `GET /static/theme.css` | free | The one stylesheet. |
| `GET /api/catalog` | free | JSON: shelves, pages, prices, locked flags, sources. No body text. |
| `GET /api/log` | free | JSON of the Verification_Log. |
| `GET /healthz` | free | `{ ok: true }` only. |
| `GET /library/<shelf>/<page>` | 10000 | One concrete route per **reviewed** page, registered at start-up. |
| `GET /library/<shelf>` | 30000 | One concrete route per shelf that has at least one reviewed page. |

Because the paid routes are built from the catalog, an unreviewed or unknown page has no route and answers 404, never 402 (Requirement 3.5). Content is returned as `text/markdown; charset=utf-8` with `X-Content-Type-Options: nosniff`.

**The verification pipeline** (`verify.ts`, called from the `onBeforeVerify` hook; every step that fails returns a rejection code and releases the nonce reservation):

1. Read `TTT-Chain` and `TTT-Approval` from `transportContext.request.adapter.getHeader`. A missing `TTT-Chain` is `no_letter`. A header over its size limit is `bad_message`.
2. Parse them with the total parsers in `message.ts`.
3. Match the requirement: scheme `exact`, network, asset, `payTo`, and the amount equal to the price of the route found from the request path (`priceOf(path)`). Any difference is `price_mismatch`, `wrong_network`, `wrong_asset` or `payload_unreadable`.
4. Read `payer`, `value`, `to` from the payload (`payload.ts`). Require `value === requirement.amount`, `to === payTo` (case-insensitive hex) and a well-formed `from`.
5. `NonceBook.reserve(nonce, now)`: known, unexpired and not reserved or used. Otherwise `challenge_unknown` (unknown or expired) or `challenge_used`.
6. Take the owner DID from the unverified binding `iss`; `revocations.get(ownerDid)`; a failure is `revocation_unavailable`.
7. `verifyChain({ personPresentation, binding, agentPresentation, registryKey, registryIssuer, action, revocations, expectedAudience: libraryOrigin, expectedNonce }, { clock, nonceStore: reservedStore })` with the action `{ action: 'x402.pay', counterparty: libraryOrigin, start: now, payment: { network, asset, amount, payer } }`. `reservedStore.consume` returns `consumed` for the one reserved nonce, because step 5 already checked it, and the real commit comes at step 11.
8. If step 7 failed with `amount_exceeded` and an approval is present, call `verifyChainParts` with the same arguments, then `authorize` with the amount replaced by `limits.maxAmountPerPayment`. If that passes, continue as an **approved** purchase. Any other failure maps through `reject.ts`.
9. Daily check inside the ledger lock (`ledger.ts`): `spentInWindow(entries, now, mandateId)` then `checkDailyLimit(spent, amount, limits.maxAmountPerDay)`. A `daily_limit_exceeded` with an approval present continues as an **approved** purchase. Without an approval it is a rejection.
10. For an approved purchase, `approval.ts` runs the checks of Requirement 22.10 in this order and stops at the first failure: the purpose parses as `ttt-pay/2`; its facts equal this request exactly; `k` equals the reserved Library_Nonce; the Challenge `audience` equals the agent DID of the **verified binding** (the binding `sub`; the chain links make it equal the mandate subject); then the answer verifies with `verifyChallengeResponse({ response, challenge, ownerKey }, { clock, nonceStore: approvalNonces })`. **Freshness comes only from the Library_Nonce inside the signed purpose.** The `Challenge` passed to the Seal is rebuilt by the Gatekeeper as `{ nonce, audience, purpose, expiresAt: <expiry of the reserved Library_Nonce in the NonceBook> }`; no value the agent sent is used as an expiry. That last call consumes the approval's own nonce only when everything else in the Seal check passed.
11. Commit: `NonceBook.commit(nonce)`, then append `{ mandateId, amount, at }` to the ledger (still inside the lock), then mark the payload accepted. A failure of the commit or of the append is a rejection (`store_unavailable`).
12. Return `undefined` to let the facilitator verify. `onBeforeSettle` aborts unless the payload was marked accepted in the last 60 s (`accepted.ts`, bounded to 1000 entries, keyed by the EIP-3009 authorization `nonce` plus `from`).

Any thrown error in the pipeline is caught at the hook boundary and becomes a rejection (`internal`). The hook never throws, so the x402 library's own `before_verify_hook_error` path is not the one in use.

**Daily ledger** (`ledger.ts`, Requirement 7). File `ledger.json` in `GATEKEEPER_DATA_DIR`: `{ v: 1, entries: [{ m: mandateId, a: amount, t: epochMs }] }`, at most 5000 entries and 256 KiB, mode 0600, atomic write, entries older than the Seal's 24 hour window dropped on write. An in-process mutex serialises decisions. The Library runs as one process; a second process on the same directory is unsupported and the README says so. An unreadable, malformed or oversized ledger rejects every payment with `store_unavailable` and is never replaced.

**Nonce book** (`challenge.ts`). In memory, a `Map<nonce, { exp, state }>` bounded at 10000. When full, expired entries go first, then the oldest. `reserve` is atomic in the single event loop. Entries stay `used` until they expire, so a replay within the lifetime is `challenge_used`. A restart empties the book, so every older nonce becomes unknown (Requirement 4.6). Approval nonces use a second bounded `ExpiringNonceStore` with the same rules.

**Rejection codes** (`reject.ts`). A closed list and a total mapping from every Seal `FailureReason` and every Gatekeeper cause. Examples (the full table is a code constant with a test that every `FAILURE_REASONS` entry maps):

| Code | Cause | Message |
|---|---|---|
| `no_letter` | no `TTT-Chain` | Nice costume! This agent carries no letter from its owner. |
| `bad_message` | malformed or oversized headers | The letter is smudged. The ghost librarian cannot read it. |
| `challenge_unknown` | unknown or expired nonce | That claim tag is old or was never ours. Ask the desk for a new one. |
| `challenge_used` | nonce already used | That claim tag was already stamped. Ask the desk for a new one. |
| `bad_signature` | signature fault | A stitch in this letter does not hold. |
| `wrong_key` | key-binding fault | Nice mask! The signature on this letter is not the agent's own. |
| `expired` | expired credential | This letter has gone stale. Ask the owner for a fresh one. |
| `revoked` | revoked person credential, binding or mandate | The owner took back one of this agent's papers, so the door stays shut. Ask the owner for a fresh one. |
| `revocation_unavailable` | no verified list | The ghost librarian cannot check the owner's list right now, so the door stays shut. |
| `chain_broken` | links do not match | These letters do not belong together. |
| `wrong_audience` | audience mismatch | This letter was written for another library. |
| `wrong_shop` | counterparty mismatch | This letter names another shop. |
| `wrong_payer` | payer is not the mandate payer | Nice mask! The purse is not the one named in the letter. |
| `wrong_network`, `wrong_asset` | allow-list | This library takes only test coins on the lab's test network. |
| `price_mismatch`, `payload_unreadable` | request does not match | The price tag and the coin do not match. |
| `amount_exceeded` | over the per-payment limit, no approval | The letter does not stretch this far. A signed note from the owner would. |
| `daily_limit_exceeded` | over the daily total, no approval | The day's purse is empty. A signed note from the owner would help. |
| `outside_dates` | outside the mandate dates | This letter is not valid today. |
| `approval_invalid` | any approval fault | The owner's note does not match this purchase. |
| `store_unavailable` | ledger or nonce store | The lab's books are closed for now. |
| `internal` | anything else | Something in the lab sparked. The door stays shut. |

All messages are at most 160 characters, English, light Halloween tone, and checked by a test against a banned-word list (occult terms) and the names of the forbidden characters. None contains a value taken from the request.

**Verification log** (`log.ts`). A ring buffer (default 50, maximum 500) of `{ at, outcome: 'accepted' | 'rejected', code?, kind: 'page' | 'notebook', shelf, amount, approved }`. It is filled only from the pipeline's result, never from request text. `GET /api/log` returns it. It resets on restart and the page says so.

**Judges page** (`pages/html.ts`). A function that builds the HTML from the catalog and the log with one `esc()` helper applied to every dynamic string, and a stylesheet with CSS variables (`--color-bg`, `--color-text`, `--color-accent`, `--space-1..4`, `--font-body`) and class names (`.shelf`, `.page`, `.price`, `.locked`, `.log`, `.art-slot`). No script, no image, no font file, no external request. CSP: `default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. It also sends `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. The `.art-slot` element is the named region for the later design spec.

**Content rules** (`content/`). A Page file is `---`, a JSON object, `---`, then Markdown. The JSON holds `title`, `shelf`, `summary`, `sources` (`[{ file, where }]`) and `reviewed`. The loader refuses a page over 4096 bytes of body, a missing or mistyped field, or an unknown shelf. `sources.ts` checks, in a test, that each `file` exists and matches the allowed patterns (`docs/*.md`, `.kiro/steering/*.md`, `.kiro/specs/**`, `pnpm-workspace.yaml`, `**/package.json`) and that `where` is a heading in a Markdown file or a quoted line in another file. All pages are written with `reviewed: false`; nothing is served until you change a flag.

### 4. Registry additions (`apps/registry`) (Requirement 12)

| Method and path | Body | Answers |
|---|---|---|
| `PUT /v1/revocations` | `{ "jws": "<compact JWS>" }`, at most 100 KiB | 204 stored or unchanged; 400 invalid; 409 `{ "stored": <version> }` for a version not higher; 507 owner cap reached; 503 no data directory |
| `GET /v1/revocations?did=<did:jwk>` | none | 200 `{ "jws": "..." }`; 404 unknown; 400 bad DID; 503 no data directory |

- `PUT` reads the owner DID from the payload `iss` (`decodeJwtSegment`), then calls `verifyRevocationList({ jws, expectedOwner: did })`, so the DID inside the payload is the one whose key signed it. No login: the signature is the authorization, and the version rule stops a replay.
- Store (`revocation-store.ts`): directory `REGISTRY_DATA_DIR/revocations/`, one file per owner named `<sha256(did) hex>.jws`, content = the JWS text, written to a temporary file in the same directory, flushed, then renamed. Mode 0600. An in-process mutex serialises `PUT`s. The version check and the write happen under the mutex.
- On start the store lists the directory, verifies each file with the Seal, serves the ones that verify and leaves the others untouched (not deleted, not served). Caps: 1000 owners, 100 KiB per file, 16 MiB in total. A full store rejects a new owner and evicts nothing.
- The new routes use the existing rate limiter, body limit and security headers. `CORS_PATHS` gets `/v1/revocations` (additive). The logger already logs method, path and status only, and the DID is in the query or the body, so it is not logged. When `REGISTRY_DATA_DIR` is unset both routes answer 503.

**Persistence options** (Requirement 12.5): the list must survive restarts until 2027-01-29.

| Option | Survives restart | Trust | Cost | Verdict |
|---|---|---|---|---|
| Relay memory | No (300 s by design) | none needed | none | Rejected: wrong lifetime. |
| Registry in memory | No | none needed | none | Rejected: today's behavior, which is the problem. |
| **Registry, file per owner** | Yes, on the host disk | Untrusted host: the signature protects integrity | one directory, no new dependency | **Chosen.** |
| SQLite or another database | Yes | same | a native dependency or a service | Rejected: more supply chain for a few small files. |
| Cloud object store or KV | Yes | same | a new account, keys and cost | Rejected: a new secret and a new vendor. |
| Gatekeeper serves it | Yes | same | couples revocation to one shop | Rejected: the pay tool and every other verifier need it too. |

The host is untrusted (see the threat model section to be written): it can lose or withhold a list, not forge one. Operations: put `REGISTRY_DATA_DIR` on the Lightsail disk (or a Railway volume), take a snapshot before the judging period, and keep the directory out of Git.
### 5. Wallet (`apps/wallet`) (Requirements 13, 16, 22.5)

**Signed list and publishing.** `flows/publish-revocations.ts` is new; `flows/revocation.ts` calls it.

- The existing `revocations` object store is a singleton store keyed by `'current'`. It also gets the keys `'signed'` (the JWS text and its `version`) and `'published'` (the last version the Registry confirmed), so no IndexedDB schema version change is needed. `KeyStore` gets `getSignedList / setSignedList / getPublishedVersion / setPublishedVersion`, and the memory store the same.
- **After a revocation:** `revokeCredential` first stores the new unsigned list as today (the revocation is now effective in the Wallet). Then it asks the unlock gate for one grant that names `revoke` and `revocation-list` (one passkey check for both), signs `{ v, ids, version: previous + 1, iat }` with `signRevocationList` through the Wallet `Signer`, stores the signed text and version, and publishes with `PUT /v1/revocations`. A failure at any step leaves the revocation in place, shows "revoked here, not published yet", and queues a retry.
- **On open:** `GET /v1/revocations?did=<owner>`. If the host has an older version or none, the Wallet re-sends the stored signed text with no new signature. If the Wallet only has the old unsigned list, it keeps the list and signs it the first time a signature is needed (an Owner action or the first mandate delivery).
- **First mandate delivery:** if no signed list was ever published, the delivery flow signs the current list (empty if nothing was revoked) in the same passkey check as the mandate, and publishes it before it posts the mandate to the Relay. If publishing fails the delivery still proceeds (the Gatekeeper then fails closed until a list exists, and the Wallet retries on the next open).
- The Registry origin is the one the Wallet already uses for issuance and is in its allowed hosts. The Wallet's CSP `connect-src` already covers it.
- A reset of a damaged list does not publish (Requirement 13.10).
- `version` is persisted before the `PUT`, so a crash after signing never reuses a version.

**Delivery envelope.** `flows/mandate-offer.ts` builds `{"v":1,"mandate":"<credential>","person":"<presentation>"}` when a valid person credential exists, using `createPersonPresentation` (it discloses only `name`). The confirmation step lists the shared claim ("This agent will be able to show your name, <name>, to shops that ask"). The envelope must be at most 6144 bytes or the Wallet falls back to the plain mandate and says so. Without a valid person credential the plain mandate is posted (today's format). The Relay endpoints are unchanged.

**Approval screen.** `PaymentSummary` parses `ttt-pay/1` or `ttt-pay/2`. For v2 it shows the same fields, the line "This approval is for one purchase at this shop and works once", and does not show the nonce. Approval stays disabled for another network or asset.

### 6. Pay tool (`packages/pay`) (Requirements 15, 16, 17, 22)

New files, all additive:

| File | Purpose |
|---|---|
| `gatekeeper/challenge.ts` | `parseChallengeHeader(value)`: total, returns `none`, `invalid` or the challenge. `checkChallenge(challenge, origin, now)`: audience equals the asked origin, expiry in the future and at most 300 s ahead. |
| `gatekeeper/chain.ts` | `buildChain({ challenge, mandateCredential, ... })`: loads the person presentation and the binding, re-verifies the person presentation, loads the identity key with the Guard's `readAgentIdentity` (DPAPI on Windows), calls `createPresentation({ holderKey, credential: mandate, claims: [], nonce, audience })`, drops the key, and returns the header values. |
| `gatekeeper/approval.ts` | The ask path for a Gatekeeper seller: builds the `ttt-pay/2` purpose from facts, calls `askOwner` with a deadline of `min(existing deadline, challenge expiry - 10 s)`, and returns the evidence (Challenge and answer). |
| `person-store.ts` | `person.json` in the Agent_Store: `{ v: 1, presentation }`, at most 8 KiB, mode 0600, atomic write. |
| `revocations.ts` | Wires `packages/revocation` to the agent store (`revocation-cache.json`), reads `TTT_REVOCATIONS_URL`, runs `syncGuardFile`. |
| `cli/revocations.ts` | `ttt-pay revocations sync`: prints the version and the number of ids, never the JWS. |

Changed files: `pay-tool.ts` (state gets `challenge`, `evidence`; the fetch wrapper reads `TTT-Challenge` from a 402 and adds `TTT-Chain` and `TTT-Approval` to the paid retry), `decide` call site (Gatekeeper mode), `cli/mandate.ts` (envelope), `config.ts` (two settings), `mandates.ts` (`loadRevocationList` unions the file with the verified cache).

**Gatekeeper mode** is on only when the 402 carries a `TTT-Challenge` header. Without one, no new code runs: no identity key read, no person file read, no extra header (Requirement 17.10, checked by a preservation property).

Flow inside `onBeforePaymentCreation` when a challenge is present:

1. `challenge === invalid` is `challenge_invalid`. `checkChallenge` failures are `challenge_audience` or `challenge_expired`.
2. `verifier.get(ownerDid)` (2 s budget); a failure is `revocation_unavailable`. On success `syncGuardFile` runs. The verified list is also passed to the person and mandate checks.
3. The person presentation is loaded and verified with `verifyPersonPresentation` (registry key and issuer from `TTT_REGISTRY_DID`, the clock, the list). Missing is `person_missing`, expired is `person_expired`, other faults `person_invalid`.
4. The existing decision runs. `allow` continues as today. `ask` with `over_payment_limit` or `over_daily_limit` goes to `gatekeeper/approval.ts`. Any other `ask` is `gatekeeper_requires_mandate`; a `deny` stays a deny.
5. If less than 20 s remain before the challenge expiry minus 10 s, the ask is `challenge_too_short` and the Owner is not asked.
6. After `allow` or an approval, the existing ledger record happens, then x402 signs. On the retry request the wrapper calls `buildChain` and attaches the headers, only for the same origin.
7. If the retry gets another 402, the call ends with `gatekeeper_rejected` and the `TTT-Rejection` code if it is in the closed list. The tool never answers a second challenge.

`askOwner` (Guard) gets one additive field: on exit 0 the result carries `evidence: { challenge, jws }`. The Guard ignores it, and a Guard test pins that its decisions and log lines are unchanged. The evidence lives in the call state only.

New error codes are added to `errors.ts` with fixed messages that tell the agent not to retry on its own: `challenge_invalid`, `challenge_audience`, `challenge_expired`, `challenge_too_short`, `person_missing`, `person_expired`, `person_invalid`, `revocation_unavailable`, `gatekeeper_requires_mandate`, `chain_unavailable`, `gatekeeper_rejected`.

**Receive and import.** `ttt-pay mandate receive` and `import` accept the envelope or a plain credential. The mandate runs the existing checks. The person presentation is verified with `verifyPersonPresentation` and must have `sub` equal to the binding issuer DID; if it passes it is stored in `person.json`, otherwise a fixed line names the failed check and the mandate is still stored. The CLI needs `TTT_REGISTRY_DID`; without it the person presentation is not stored and the CLI says why.

`STORE_FILES` in the Guard's `acl.ts` gets `person.json` and `revocation-cache.json` (additive), so the ACL step, the path check and the mention check cover them.

## Data Models

| Item | Location | Format | Bounds |
|---|---|---|---|
| Page | `apps/gatekeeper/content/<shelf>/<page>.md` | `---`, JSON front matter, `---`, Markdown | 4096 bytes of body |
| Library ledger | `GATEKEEPER_DATA_DIR/ledger.json` | `{ v: 1, entries: [{ m, a, t }] }` | 5000 entries, 256 KiB, 0600 |
| Gatekeeper revocation cache | `GATEKEEPER_DATA_DIR/revocation-cache.json` | `{ v: 1, owners: { [did]: jws } }` | 1000 owners, 1 MiB, 0600 |
| Pay revocation cache | `<agent store>/revocation-cache.json` | same | same |
| Person presentation | `<agent store>/person.json` | `{ v: 1, presentation }` | 8 KiB, 0600 |
| Registry list | `REGISTRY_DATA_DIR/revocations/<sha256(did)>.jws` | compact JWS | 100 KiB per file, 1000 owners, 16 MiB total |
| Delivery envelope | Relay credential string | `{ v: 1, mandate, person? }` | 6144 bytes |
| Signed list payload | inside the JWS | `{ v: 1, ids, version, iat, iss }` | 1000 ids, 96 KiB |
| Verification log | memory | ring of entries | 50 default, 500 max |

### Configuration (environment only)

| Variable | Used by | Meaning |
|---|---|---|
| `GATEKEEPER_PUBLIC_ORIGIN` | gatekeeper | Public origin. Must canonicalize, at most 80 characters, `https` unless localhost. |
| `GATEKEEPER_PORT` | gatekeeper | Listen port. |
| `GATEKEEPER_PAY_TO` | gatekeeper | Public receiving address (testnet). |
| `GATEKEEPER_FACILITATOR_URL` | gatekeeper | Default `https://x402.org/facilitator`. |
| `GATEKEEPER_REGISTRY_DID` | gatekeeper | `did:jwk` of the Registry (person credential issuer and key). |
| `GATEKEEPER_REVOCATIONS_URL` | gatekeeper | Registry base URL. |
| `GATEKEEPER_DATA_DIR` | gatekeeper | Ledger and revocation cache. Must exist and be writable. |
| `GATEKEEPER_NONCE_SECONDS` | gatekeeper | 30 to 300, default 180. |
| `GATEKEEPER_LOG_SIZE` | gatekeeper | 1 to 500, default 50. |
| `REGISTRY_DATA_DIR` | registry | Revocation store directory. |
| `TTT_REVOCATIONS_URL` | pay | Registry base URL. Unset means no sync and no Gatekeeper list. |
| `TTT_REGISTRY_DID` | pay | `did:jwk` of the Registry. |

`apps/gatekeeper/.env.example` lists them with no secret. The Library has no private key at all.

## Correctness Properties

*A property is a statement that holds for all valid inputs. Each is a fast-check test with at least 100 runs, tagged `Feature: gatekeeper, Property N`. Tests use generated keys, a fake facilitator that counts calls, a fake Registry host and a virtual clock.*

### Property 1: Wrong key never passes
*For any* chain in which the key-binding proof is signed by a key other than the mandate `cnf` key, or the binding is not signed by the owner key named in the person credential, the Gatekeeper rejects.
**Validates: Requirements 6.6, 19.1**

### Property 2: Expired or revoked never passes
*For any* chain with an expired or revoked binding or mandate, the Gatekeeper rejects with the matching code.
**Validates: Requirements 6.6, 8.3, 19.1**

### Property 3: Nonce rules
*For any* nonce that the Library did not issue, that is expired, or that was used, the Gatekeeper rejects. *For any* accepted request, the same request sent again is rejected. Concurrent requests with one nonce yield at most one acceptance.
**Validates: Requirements 4.4, 4.6, 6.14, 19.1**

### Property 4: Payer binding
*For any* request, it is accepted only if the Payer equals the mandate `payerAddress` ignoring letter case. With the right payer and everything else valid it is accepted.
**Validates: Requirements 6.4, 6.8, 19.1**

### Property 5: Money limits
*For any* request and mandate, a payment outside amount per payment, amount per day, network, asset, counterparty or date range is rejected unless the only fault is the amount or the daily total and a valid approval is attached. No other network or asset is ever accepted.
**Validates: Requirements 6.3, 6.7, 7.2, 22.12, 19.1**

### Property 6: Nothing settles on rejection
*For any* rejected request, the fake facilitator receives no `verify` and no `settle`, and no content is served. `onBeforeSettle` aborts a payload that `onBeforeVerify` did not accept.
**Validates: Requirements 6.1, 6.10, 6.12, 19.1**

### Property 7: Fail closed
*For any* missing or unverifiable revocation list, unreadable ledger or cache, or throwing dependency, the Gatekeeper rejects and the pay tool does not present.
**Validates: Requirements 6.11, 7.7, 8.4, 14.6, 14.7, 19.1**

### Property 8: Signed list integrity
*For any* list, signing then verifying returns the same ids, version and owner. *For any* single changed byte, any other owner key, any other `typ` or any other expected DID, verification fails. No other JWS kind verifies as a list.
**Validates: Requirements 11.1, 11.4, 11.5, 11.7, 19.1**

### Property 9: Anti-rollback
*For any* sequence of candidate lists, the cached version never decreases, a lower or conflicting candidate is never accepted, and the property still holds after a simulated restart that reloads the cache file.
**Validates: Requirements 11.8, 14.3, 14.4, 19.1**

### Property 10: Registry store
*For any* sequence of `PUT`s, the stored version per owner only rises, an invalid list is never stored, a full store evicts nothing, and after a simulated restart `GET` returns exactly what was stored.
**Validates: Requirements 12.2, 12.3, 12.4, 12.7, 19.1**

### Property 11: Guard file sync
*For any* file content and verified list, the sync only adds ids, a second run writes nothing, and an unparsable file is never overwritten.
**Validates: Requirements 15.2, 15.3, 15.4, 19.1**

### Property 12: Wallet publishing
*For any* sequence of revocations, signed versions are strictly increasing, and a failed publish never removes a revoked id from the local list.
**Validates: Requirements 13.2, 13.7, 19.1**

### Property 13: Daily ledger
*For any* interleaving of concurrent decisions for one mandate, the accepted total in the window never passes `maxAmountPerDay` except by approved purchases, and the ledger total equals the exact sum of accepted amounts.
**Validates: Requirements 7.2, 7.4, 7.8, 22.13, 19.1**

### Property 14: Parsers are total
*For any* string, the `TTT-Chain`, `TTT-Approval` and `TTT-Challenge` parsers and the `ttt-pay/2` parser return a value or a rejection and never throw.
**Validates: Requirements 5.4, 5.5, 17.1, 19.1**

### Property 15: Rejections
*For any* Seal failure reason and Gatekeeper cause, a code and a message exist. No message contains a banned word, a forbidden character description, a secret or text from the request.
**Validates: Requirements 9.2, 9.6, 9.8, 19.1**

### Property 16: Presentation scope in the pay tool
*For any* call, the tool presents a chain only to the origin it was asked to pay, only when the Challenge audience equals it, and only after an `allow` or an approval. It never presents for a seller without a challenge.
**Validates: Requirements 17.2, 17.7, 17.10, 19.1**

### Property 17: No secrets in output
*For any* run, no private key and no credential text appears in any output, log or error of the Library, the pay tool or the CLI.
**Validates: Requirements 1.9, 17.11, 20.9, 19.1**

### Property 18: Approval binding
*For any* approval whose amount, shop, `payTo`, asset, network, agent, owner key or Library_Nonce differs from the request, the Gatekeeper rejects. A valid approval is accepted once; a second use, or the same nonce twice, is rejected. Without a valid approval, a purchase outside the mandate is always rejected. *For any* value the agent sends as an expiry, or none, the outcome is the same: freshness is taken only from the Library_Nonce named by `k` in the signed purpose (issued by this Library, unexpired, consumed once), so an approval whose Library_Nonce is expired is rejected even when the agent claims it is fresh, and one whose nonce is fresh is not rejected for an old claimed expiry. *For any* approval whose Challenge audience is not the agent DID of the verified binding, including another agent's DID, the Gatekeeper rejects.
**Validates: Requirements 22.8, 22.10, 22.14, 19.1**

### Property 19: Approval limits
*For any* approval, a payment with a payer, network, asset, counterparty, date, signature, expiry or revocation fault is still rejected. An approval never changes a mandate limit seen by a later payment and always counts toward the daily total.
**Validates: Requirements 22.9, 22.12, 22.13, 19.1**

### Property 20: Purpose v2
*For any* facts, the builder returns text of at most 256 characters that parses back to the same facts, or fails with `purpose_too_long` without cutting a field. *For any* origin of at most 80 characters with the Allowed_Network and a 22-character nonce, it fits.
**Validates: Requirements 22.3, 22.4, 19.1**

### Property 21: Preservation
*For any* 402 without a challenge, the pay tool results, errors and log entries equal those of the previous version. `verifyChain` after the split equals the oracle on generated chains.
**Validates: Requirements 17.10, 18.1, 18.3, 22.16**

### Property 22: Content rules
Every Page names existing sources. A page with `reviewed` not `true` has no route, is not in any paid response and answers 404.
**Validates: Requirements 2.4, 2.5, 3.5**

### Property 23: HTML escaping
*For any* hostile string in a title, summary, code or log field, the page contains it only escaped.
**Validates: Requirements 10.8**

### Property 24: Delivery
*For any* envelope or plain credential string, the receive parser is total. A person presentation is stored only when every check passes, and a failing one never blocks the mandate.
**Validates: Requirements 16.2, 16.5, 16.6, 16.7**

## Error Handling

- Every step of the pipeline returns a typed rejection and releases the nonce reservation. The hook boundary catches everything else and returns `internal`.
- The Library never prints a stack, a DID, a credential or a payload. Start-up errors print only the variable name.
- Registry routes return fixed JSON error bodies. A failed write leaves the previous file in place (temporary file and rename).
- The Wallet shows publish failures as a state, never as a lost revocation.
- The pay tool maps every failure to a code with a fixed message. A seller's rejection message is untrusted: only the code from the closed list is used, and any text goes through `sanitizeBody`.

## Testing Strategy

- **Unit tests** next to each file. **Property tests** in `*.property.test.ts`, one per property above.
- **Differential tests** for the `verifyChain` split and for the pay tool without a challenge, against oracles written before the change (the pattern of `legacy-limits.oracle.ts`).
- **Integration tests** run the real Hono app with a fake facilitator and a fake Registry: a page inside the mandate, a notebook with approval, a notebook without, every rejection code, a restart in the middle (nonces gone, ledger and cache kept).
- **Hook order test**: a facilitator spy proves `verify` is never called before `onBeforeVerify` accepts.
- **Wallet tests** with the existing fake gate and store: publish triggers, retry, envelope size.
- **Opt-in live test** (`TTT_LIVE=1`): the pay tool buys a page inside the demo mandate (`maxAmountPerPayment` 20000, `maxAmountPerDay` 100000) and a notebook with the Owner's approval on Base Sepolia, and a rejected agent is refused with no settlement.
- **Header size test** (Requirement 5.8): an integration test starts the real Hono app on the real Node server (`@hono/node-server`, the one the Registry uses) and sends a paid retry with a realistic maximum request: `PAYMENT-SIGNATURE` of about 1.5 KiB, `TTT-Chain` at its 6144-byte limit, `TTT-Approval` at its 3072-byte limit and ordinary client headers. It checks that the request is read and decided by the pipeline (not refused by the server), and it checks the total header size against the 16 KiB Node default. A second case with a realistic typical size (about 1.2 KiB, 4 KiB and 1.5 KiB) is reported, and a third with a 17 KiB total shows the refusal is a clean 431 and not an acceptance. The README and the deployment notes state the total (about 11 KiB at the limits), the Node 22 default of 16 KiB (`--max-http-header-size`), and that some reverse proxies allow only 8 KiB per header or per request line block, so the proxy must be set to at least 16 KiB for request headers.
- Commands are package scripts (`pnpm --filter ... test -- --run`), never `npx`.

## Supply chain

No new third-party dependency is planned: Hono, `@x402/*`, `viem` and `fast-check` are already pinned in the workspace, front matter is parsed by hand, and the Registry store uses `node:fs`. `apps/gatekeeper` and `packages/revocation` copy the exact pins from `packages/pay`. If a task finds that a dependency is needed, it checks the registry, pins the exact version, and records the 7-day reason.

## Residual risks (go to the threat model)

- A host that withholds updates keeps a stale list in use (the newest cached copy is used when the host is unreachable, by decision).
- A verifier that never saw a newer version can be served an older signed list.
- An attacker can fill the Library's bounded nonce book and push out honest nonces (a denial of service, fails closed).
- The facilitator and the Library are single points. The Registry's own revocation of a person credential is not covered by the owner's list.
- A request with all three headers at their limits is about 11 KiB. A strict proxy that allows only 8 KiB for request headers refuses it (the README and the deployment notes state the minimum header limit, and a test pins the sizes).
