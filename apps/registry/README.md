# Registry

Issuer service for Trick or Trust. It signs in an owner with GitHub and issues a person credential over OID4VCI 1.0 (pre-authorized code flow). The credential holds one claim, `name`: the GitHub display name, or the login when the account has no display name.

The Registry never calls an LLM. Sign-in state is in memory, so a restart drops pending sessions, offers and nonces (the owner just signs in again). Revocation lists are the exception (see Persistence). Issued credentials live in the owner's Wallet, not here.

## Environment variables

The service reads `process.env` only at startup. If a variable is missing or invalid it prints `Invalid or missing configuration: <NAME>` (never the value) and exits with code 1.

| Variable | Required | Default | Format |
|---|---|---|---|
| `REGISTRY_KEY` | yes | none | One-line JSON of a private P-256 JWK: `kty` `EC`, `crv` `P-256`, `x`, `y` and `d`. Generate it with `scripts/gen-registry-key.mjs` (below). |
| `GITHUB_CLIENT_ID` | yes | none | Client ID of your GitHub OAuth app. |
| `GITHUB_CLIENT_SECRET` | yes | none | Client secret of the same app. |
| `PUBLIC_BASE_URL` | yes | none | Public address of this service, for example `http://localhost:8787`. Trailing slashes are removed. It becomes the `credential_issuer` and the base of the OAuth callback. With `https://` the session cookie is marked `Secure`; with `http://` it is not. |
| `PORT` | no | `3000` | Positive integer. The local kit uses `8787`. |
| `REGISTRY_ALLOWED_ORIGINS` | no | empty | Comma-separated exact origins (scheme, host, port; no path, no trailing slash, no `*`), for example `http://localhost:5173`. A request whose `Origin` matches an entry exactly gets `Access-Control-Allow-Origin` with that origin, and `OPTIONS` preflight is answered with `204` for `/.well-known/*`, `/registry-key`, `/nonce`, `/token` and `/credential` (methods `GET, POST, OPTIONS`; headers `Content-Type, Authorization`). No credentials are allowed. Empty means no CORS headers at all. The sign-in pages never get CORS headers. An invalid entry stops the start naming this variable. |
| `REGISTRY_DATA_DIR` | yes, for the Gatekeeper | `./data` in `.env.example` | Directory for the owner-signed revocation lists (see Persistence). Unset or blank: `PUT` and `GET /v1/revocations` answer 503, no Gatekeeper shop works, and nothing falls back to memory. |
| `NONCE_RATE_LIMIT` | no | `30` | Positive integer. Nonce requests per client address per 60 s. |
| `NONCE_MAX_ENTRIES` | no | `1000` | Positive integer. Maximum live nonces. |
| `STORE_MAX_ENTRIES` | no | `10000` | Positive integer. Maximum live sessions, offers and tokens. |

Secrets are `REGISTRY_KEY` and `GITHUB_CLIENT_SECRET`. Keep them in `apps/registry/.env` (ignored by git) or in the host's secret store. Never commit them.

### Registry key and DID

```sh
node scripts/gen-registry-key.mjs
```

The script uses only `node:crypto`, prints to stdout and writes no file. It prints two lines:

```
REGISTRY_KEY='{"kty":"EC","crv":"P-256","x":"...","y":"...","d":"..."}'
VITE_REGISTRY_DID=did:jwk:...
```

Put the first line in `apps/registry/.env` and the second in `apps/wallet/.env.local`. The Wallet pins that DID, so it accepts credentials only from this Registry. If you generate a new key, update both files and restart both. Credentials issued under the old key stop verifying.

Do not redirect the output into a file inside the repository.

### GitHub OAuth app

1. Open GitHub, Settings, Developer settings, OAuth Apps, New OAuth App.
2. Application name: anything, for example `Trick or Trust (local)`.
3. Homepage URL: `http://localhost:8787`.
4. Authorization callback URL: `http://localhost:8787/auth/github/callback`. It must match `PUBLIC_BASE_URL` plus `/auth/github/callback` exactly: same scheme, host and port. A different `PORT` or `PUBLIC_BASE_URL` needs a different callback URL.
5. Register the application, then copy the Client ID into `GITHUB_CLIENT_ID`.
6. Generate a client secret and copy it into `GITHUB_CLIENT_SECRET`. GitHub shows it once.

GitHub accepts `http://localhost` callbacks for OAuth apps, so no tunnel is needed locally.

## Persistence

Sessions, offers and nonces stay in memory. The one thing the Registry stores on disk is the latest owner-signed revocation list per owner, under `REGISTRY_DATA_DIR/revocations/` (one `<sha256(did)>.jws` file per owner, written through a temporary file and a rename, mode 0600). On start it verifies every file and serves only those that verify. It never deletes or rewrites a failing file, so you can inspect it. Without `REGISTRY_DATA_DIR` the revocation routes answer 503 and no Gatekeeper shop works.

- **Until 2027-01-29.** Point `REGISTRY_DATA_DIR` at persistent storage of the host (a mounted disk or volume, not a container layer or a temporary directory) and keep it there at least until the end of judging on 2027-01-29. If the directory is lost, revoked agents are no longer refused by verifiers that have no cached list.
- **Snapshot before judging.** Before judging starts, copy the whole data directory to a safe place (for example a provider disk snapshot, or `tar czf registry-data.tgz <dir>`). Copy it again after any change you care about. The files are signed lists, so a copy can be restored as is.
- **Keep it out of Git.** Use a path outside the repository. If it must be inside, use `apps/registry/data/`, which `.gitignore` already covers. Never commit the directory.
- **Host trust model.** The files are signed by the owners, so the host cannot forge or alter a list. A host operator can still delete a file, restore an older one, or refuse to serve a list. Verifiers defend against rollback by keeping the highest version they have seen, and a missing or unreachable list makes them fail closed. The Registry holds no secret for this feature.

## Formats

| Item | Value |
|---|---|
| Credential format | `dc+sd-jwt` (SD-JWT VC) |
| Configuration id | `PersonCredential` |
| `vct` | `urn:trickortrust:person:1` |
| Signature | ES256 with `REGISTRY_KEY` |
| Claims | `name`, selectively disclosable |
| Lifetime | 365 days |
| Holder proof | `proof_types_supported.jwt` with `ES256`. The credential is bound to the key that signed the proof. |
| Credential offer | `openid-credential-offer://?credential_offer=<URL-encoded JSON>`. The JSON has `credential_issuer`, `credential_configuration_ids: ["PersonCredential"]` and the `urn:ietf:params:oauth:grant-type:pre-authorized_code` grant. |
| Lifetimes | Pre-authorized code, access token and nonce: 5 minutes, single use. OAuth state: 10 minutes. Browser session: 15 minutes. |

## Endpoints

| Method and path | Purpose |
|---|---|
| `GET /` | Sign-in page |
| `GET /auth/github` | Starts the GitHub sign-in |
| `GET /auth/github/callback` | OAuth callback. Shows the offer (QR code and link) |
| `POST /offer/refresh` | New offer for the current session |
| `GET /.well-known/openid-credential-issuer` | Issuer metadata |
| `GET /.well-known/oauth-authorization-server` | Authorization server metadata |
| `GET /registry-key` | Public key and DID of the Registry |
| `POST /token` | Exchanges the pre-authorized code for an access token |
| `POST /nonce` | Fresh `c_nonce` for the holder proof |
| `POST /credential` | Issues the credential |
| `GET /static/theme.css` | Page stylesheet |

To check the key the Registry runs with, open `http://localhost:8787/registry-key`. Its `did` must equal `VITE_REGISTRY_DID`.

The request body limit is 16 KiB. The nonce route is rate limited per TCP address. `X-Forwarded-For` is not trusted, so behind a reverse proxy all clients share one limit.

## Run

From the repository root. The Registry depends on the Seal, so build both:

```sh
pnpm install
pnpm --filter @trick-or-trust/registry... build
```

Create the settings file and start. Node reads the file with `--env-file`, and `pnpm exec` runs it from `apps/registry`:

```sh
copy apps\registry\.env.example apps\registry\.env
# edit apps\registry\.env: REGISTRY_KEY, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET
pnpm --filter @trick-or-trust/registry exec node --env-file=.env dist/server.js
```

It prints `Registry listening on port 8787`. Without a `.env` file, set the variables in the shell and use `pnpm --filter @trick-or-trust/registry start`.

## Test

```sh
pnpm --filter @trick-or-trust/registry test
pnpm --filter @trick-or-trust/registry typecheck
```

The tests use no network and no GitHub account. `gen-registry-key.script.test.ts` covers `scripts/gen-registry-key.mjs`.

For the full local setup with Relay, Wallet and Guard, see [docs/local-e2e.md](../../docs/local-e2e.md).
