# Relay

A small Hono service that carries Challenges, signed responses and Binding credentials between the Guard (the agent's hook) and the Wallet (the owner's phone).

## Untrusted transport

The Relay is an untrusted transport. Security never depends on it.

- It never verifies signatures and never decides whether an action is allowed. The Guard verifies every response with the Seal against the Challenge it created and the Owner key.
- It stores Challenges exactly as received and stores responses and Binding credentials as opaque strings. It holds no private keys, tokens or other secrets.
- A malicious or compromised Relay can drop, delay or replay messages, which makes the action fail closed. It cannot forge an owner approval.
- Challenges are single-use and carry a nonce and an expiry. The Relay deletes a Challenge and its response once the response is delivered to the Guard.
- Binding credentials are handed over once, and only to a poller that sends the pairing code in the `X-Pairing-Code` header. A wrong, missing or malformed code gets the same 404 as an unknown id.

## State

All state is in memory only. Nothing is written to disk, and a restart drops everything. Every entry (Challenges, responses, Binding offers, rate-limit counters) is removed no later than 300 seconds after its creation. A purge runs at the start of each request and every 30 seconds.

## Routes

All routes live under `/v1`. Every response, including errors, carries `Cache-Control: no-store`. Request bodies are JSON and capped at 8 KiB (8,192 bytes).

| Method and path | Caller | Success | Notes |
|---|---|---|---|
| `POST /v1/challenges` | Guard | `201 {"id"}` | Body `{"challenge": {nonce, audience, purpose, expiresAt}}`. `400` if malformed, already expired, or `expiresAt` is more than 300 s ahead. `503` when the store is full. |
| `GET /v1/challenges/:id` | Wallet | `200 {"challenge"}` | `404` if unknown, expired, answered or delivered. The 404 stays identical (same status, same body) for every unknown, expired or answered id. |
| `POST /v1/challenges/:id/response` | Wallet | `202` | Body `{"jws": "<signed response>"}`. `400` if malformed, `404` if unknown or expired (the same identical 404), `409` if a response is already stored. |
| `GET /v1/challenges/:id/response` | Guard | `200 {"jws"}` | Long poll. Holds the request up to 25 s, then `204` (poll again). `410` when the Challenge expires, `404` if unknown, `503` when too many polls are held. Delivery deletes the Challenge and response. |
| `POST /v1/bindings` | Agent CLI | `201 {"id"}` | Body `{"agentDid", "pairingCode"}`. `agentDid` must be a valid `did:jwk`. `pairingCode` is 43 base64url characters. `400` otherwise. |
| `POST /v1/bindings/:id/credential` | Wallet | `202` | Body `{"credential": "<string>"}`. `404` if unknown or expired, `409` if already delivered. |
| `GET /v1/bindings/:id/credential` | Agent CLI | `200 {"credential"}` | Requires header `X-Pairing-Code`. `204` while no credential is stored. Delivery deletes the offer and credential. The pairing code is never returned and is not accepted in the URL. |

The Relay protocol, status codes and rate limits are unchanged by the approval screen. The 404 stays identical for every unknown, expired or answered id, so the Relay never reveals which case applies. The Wallet maps any 404 to one friendly message ("This request expired or was already answered") and does not say which cause it was.

Common error answers:

| Status | Body | Cause |
|---|---|---|
| 413 | `{"error":"payload_too_large"}` | Body larger than 8,192 bytes. |
| 429 | `{"error":"rate_limited"}` | Per-address limit reached. The `Retry-After` header gives the seconds until the 60 s window ends. |
| 500 | `{"error":"internal_error"}` | Unexpected error. No stack trace, stored data or configuration is included. The service keeps running. |
| 503 | `{"error":"store_full"}` or `{"error":"too_many_polls"}` | A configured maximum is reached. Existing entries and polls are not touched. |

## Configuration

Configuration is read from environment variables at startup. Every variable is optional. If a value is set but invalid, the Relay prints `Invalid configuration: <VARIABLE_NAME>` (never the value) and exits with code 1.

| Variable | Default | Range | Meaning |
|---|---|---|---|
| `PORT` | `8788` | 1 to 65535 | TCP port to listen on. |
| `RELAY_ALLOWED_ORIGINS` | empty | comma-separated origins | Exact origins (scheme, host, optional port, no path or trailing slash) that get CORS headers, for example `https://wallet.example.com,http://localhost:5173`. Empty means no CORS headers are ever sent. |
| `RELAY_RATE_LIMIT_PER_MINUTE` | `120` | 1 to 10000 | Requests per client address per 60 s window. |
| `RELAY_MAX_CHALLENGES` | `1000` | 1 to 100000 | Maximum stored Challenges. New ones get `503` at the limit. Nothing is evicted. |
| `RELAY_MAX_POLLS` | `200` | 1 to 10000 | Maximum simultaneous long polls. New ones get `503` at the limit. |

CORS: only an `Origin` that exactly matches an allow-list entry gets CORS headers. The Guard and Agent CLI are not browsers, so they do not need CORS. Only the Wallet's origin has to be listed.

Rate limiting keys on the socket's remote address. Behind a reverse proxy or platform router, every client may appear as the proxy's address and share one limit. Raise `RELAY_RATE_LIMIT_PER_MINUTE` in that setup.

## Run and build

From the repository root:

```sh
pnpm install
pnpm --filter @trick-or-trust/relay build       # compiles to apps/relay/dist
pnpm --filter @trick-or-trust/relay start       # node dist/server.js (build first)
pnpm --filter @trick-or-trust/relay test        # unit and property tests
pnpm --filter @trick-or-trust/relay typecheck
```

`start` runs the compiled `dist/server.js`, so run `build` first. The Relay depends on `@trick-or-trust/seal`, which must be built too. `pnpm --filter @trick-or-trust/relay... build` builds the Relay and its workspace dependencies in order.

Example local run:

```sh
PORT=8788 RELAY_ALLOWED_ORIGINS=http://localhost:5173 pnpm --filter @trick-or-trust/relay start
```

## Deploy notes

The Relay is one Node.js 22 process with no database, so it fits the smallest paid tier of a host. The target is 10 USD/month or less for the whole demo server.

- **AWS Lightsail (preferred):** the smallest Linux instance (around 5 USD/month at the time of writing, check current pricing) is enough. Install Node.js 22 and pnpm, clone the repository, build, and run `pnpm --filter @trick-or-trust/relay start` under a process manager such as systemd. Put a TLS reverse proxy (Caddy or nginx) in front, forward to `PORT`, and disable proxy response buffering and set a read timeout above 25 s for the long poll routes.
- **Railway (alternative):** create a service from the repository, set the build command to `pnpm --filter @trick-or-trust/relay... build`, the start command to `pnpm --filter @trick-or-trust/relay start`, and set `RELAY_ALLOWED_ORIGINS` to the Wallet's public origin. Railway provides `PORT` and TLS.
- Serve the Relay over HTTPS only. Run a single instance: state is in memory, so a second instance would not share Challenges.
- Restarts lose pending Challenges. That is safe: the approval fails closed and the owner retries.
- The Relay never calls an LLM, so it costs nothing beyond the host.
