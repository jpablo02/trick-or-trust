# Gatekeeper: the Lab Library

The Lab Library is a small demo shop in the Frankenstein lab theme. It sells short Markdown pages over x402. The Gatekeeper sits in front of it and checks who the agent works for and what it may do, before any payment is verified or settled.

**Testnet only.** Base Sepolia (`eip155:84532`), test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (6 decimals), scheme `exact`. The code allow-lists exactly this network and asset and refuses anything else. No mainnet, no real money. The Library holds no private key: `GATEKEEPER_PAY_TO` is a public receiving address.

The agent's presentation travels over plain HTTP headers. The format is modelled on SD-JWT VC presentations and aligned with the OID4VP verifier challenge idea (an audience and a single-use nonce). It is not an OID4VP exchange.

Every decision (signatures, limits, expiry, revocation, nonces, the daily ledger) is plain code. No LLM takes part.

## Environment variables

Copy `.env.example` to `.env` and adjust. A bad value makes the Library refuse to start. The error names the variable, never its value. There are no secrets in this file.

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `GATEKEEPER_PUBLIC_ORIGIN` | yes | none | Canonical origin of the Library. It is the audience of every challenge. At most 80 characters. `https`, unless the host is `localhost` or `127.0.0.1`. |
| `GATEKEEPER_PORT` | no | `8790` | Listening port, 1 to 65535. |
| `GATEKEEPER_PAY_TO` | yes | none | Public address that receives the test USDC (`0x` plus 40 hex characters). |
| `GATEKEEPER_REGISTRY_DID` | yes | none | `did:jwk` of the Registry that issues person credentials. |
| `GATEKEEPER_REVOCATIONS_URL` | yes | none | Where owner-signed revocation lists are fetched from. Either the full URL (`https://registry.example/v1/revocations`) or the registry base URL (`https://registry.example`); the Library appends `/v1/revocations` to a base URL, and a trailing slash is fine. Both forms give the same result. The pay tool's `TTT_REVOCATIONS_URL` accepts the same two forms. `https`, unless the host is `localhost` or `127.0.0.1`. No user information in the URL. |
| `GATEKEEPER_FACILITATOR_URL` | no | `https://x402.org/facilitator` | x402 facilitator. Same URL rules as above. |
| `GATEKEEPER_DATA_DIR` | no | `./data` | Directory of the daily ledger. Up to 1024 characters. |
| `GATEKEEPER_NONCE_SECONDS` | no | `180` | Lifetime of a Library nonce, 30 to 300. |
| `GATEKEEPER_LOG_SIZE` | no | `50` | Entries kept in the verification log shown to judges, 1 to 500. |

## Run it locally

```
pnpm install
pnpm --filter @trick-or-trust/gatekeeper build
pnpm --filter @trick-or-trust/gatekeeper start
```

Other scripts: `pnpm --filter @trick-or-trust/gatekeeper test` and `pnpm --filter @trick-or-trust/gatekeeper typecheck`. Use `pnpm`, never `npx`.

The Library listens on `http://localhost:8790` with the defaults of `.env.example`. `GET /healthz` answers `{ "ok": true }`.

## The demo mandate

The Owner signs a mandate for the Library's origin with these limits:

| Limit | Base units | Test USDC |
|---|---|---|
| `maxAmountPerPayment` | `20000` | 0.02 |
| `maxAmountPerDay` | `100000` | 0.10 |

A Page costs `10000` (0.01), so it passes alone. A Notebook costs `30000` (0.03), which is over the per-payment limit, so it needs the Owner's approval on the phone. That approval is bound to that one purchase, is used once and never raises a mandate limit. Without it, a payment outside the limits is always rejected. Amounts are integers in base units, never floats.

## Pages and the review rule

Pages are Markdown files in `content/<shelf>/<page>.md` with JSON front matter (`title`, `shelf`, `summary`, `sources`, `reviewed`). There are three shelves: `lab-notes`, `field-recipes` and `keeping-your-agent-safe`.

- The Library serves a Page, free or paid, only when `reviewed` is `true`.
- A Page with `reviewed` not `true` is listed as "not yet on the shelf". It has no paid route and answers 404, never 402, so no agent pays for it.
- **Only the Owner sets `reviewed: true`.** Pages are written with `reviewed: false`. The Owner reads each one, checks its sources, and then tells Kiro which ones to switch. Do not set the flag yourself in a change.
- Every claim of a Page must come from a source it lists. A test fails if a source file or heading does not exist.

## Deploy over HTTPS behind a proxy

The Library listens on plain HTTP and expects a reverse proxy (for example Caddy or nginx) to terminate TLS.

1. Set `GATEKEEPER_PUBLIC_ORIGIN` to the exact public `https` origin, for example `https://library.example.org`, with no path and no trailing slash. Agents are challenged for this origin, so a mismatch makes every presentation fail.
2. Run the Library on a local port and proxy the public origin to it.
3. Keep `GATEKEEPER_FACILITATOR_URL` and `GATEKEEPER_REVOCATIONS_URL` on `https`.
4. Put `GATEKEEPER_DATA_DIR` on a disk that survives restarts, and give only the Library's user write access to it.
5. Raise the proxy's request header limit (see below).

### Request header sizes

A paid retry carries the x402 payment and the presentation in headers. At their limits:

| Header | Size |
|---|---|
| `TTT-Chain` | 6144 bytes |
| `TTT-Approval` | 3072 bytes |
| `PAYMENT-SIGNATURE` (x402 payment, typical) | about 1.5 KiB |
| Ordinary client headers (`Host`, `User-Agent`, `Accept`, and so on) | under 1 KiB |
| **Total** | **about 11 KiB** |

Node 22 accepts request headers up to 16 KiB by default, so the Library reads this request. Some proxies allow only 8 KiB for the request headers, and they would refuse a paid retry with a 400 or 431 before it reaches the Library. Set a higher request header limit on the proxy, at least 16 KiB. For example, in nginx use `large_client_header_buffers 4 16k;`. A request above the Node limit gets a clean 431 from the Library.

## One process only

The daily ledger is a file in `GATEKEEPER_DATA_DIR`. An in-process mutex serialises decisions, and the nonce books live in memory. Run **exactly one Library process** per data directory. A second process on the same directory is unsupported: the two would not see each other's mutex or nonces, and the daily limit could be overspent. Do not run several replicas behind a load balancer.

An unreadable, malformed or oversized ledger makes the Library reject every payment with `store_unavailable`. It never replaces the file by itself. A restart empties the nonce books, so every older nonce becomes unknown.
