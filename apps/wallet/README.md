# Wallet

The Trick or Trust Wallet is a mobile-first, installable PWA (React + Vite). It holds the owner's key, protects it with a passkey (fingerprint or face), keeps credentials, and signs approvals and revocations.

Requires Node.js 22 and pnpm. Run all commands from the repository root.

## Run locally

```sh
pnpm install
pnpm --filter @trick-or-trust/wallet dev         # Vite dev server
pnpm --filter @trick-or-trust/wallet test        # Vitest, single run
pnpm --filter @trick-or-trust/wallet typecheck   # tsc --noEmit
pnpm --filter @trick-or-trust/wallet build       # typecheck, then production build into dist/
```

Passkeys and the service worker need a secure context. `http://localhost` counts as one. Any other address must use HTTPS.

## Install on a phone

1. Deploy the contents of `apps/wallet/dist` to an HTTPS host, or open the public URL of the project.
2. Open the URL in the phone browser (Chrome on Android, Safari on iOS).
3. Use "Install app" / "Add to Home Screen".
4. Open the Wallet from the home screen icon and follow the first-run setup. It registers a passkey and creates your owner key on the phone.

The service worker caches only the app shell. Responses from the Registry and from counterparties are never cached. When a new version is ready, the Wallet asks before it updates.

## Configuration

Set these variables in the environment or in `apps/wallet/.env` (or `.env.local`) before `dev` or `build`. They are read at build time, so rebuild after changing them. Never put secrets here: every value ends up in the public bundle.

| Variable | Meaning |
|---|---|
| `VITE_REGISTRY_ORIGIN` | Address of the Registry, for example `https://registry.example.com`. Must be an absolute `https` origin. `http` is accepted only on `localhost`. |
| `VITE_REGISTRY_DID` | The Registry's identifier (`did:jwk:...`). The Wallet pins it, so credentials are accepted only from this issuer. |
| `VITE_DEMO_HOSTS` | Comma-separated origins of the demo counterparties the Wallet may contact, for example `https://clinic.example.com,https://other.example.com`. Optional. Same origin rules as above. |

`VITE_REGISTRY_ORIGIN` and `VITE_DEMO_HOSTS` also feed the Content-Security-Policy that the build writes into `index.html`. The Wallet may only connect to its own origin, the Registry and those hosts. An invalid value in either one stops the build or dev server with an error that names the variable.

If `VITE_REGISTRY_ORIGIN` or `VITE_REGISTRY_DID` is missing or invalid, the Wallet still runs, but issuing a person credential is switched off and the screen names the bad variable.

Example `apps/wallet/.env.local`:

```
VITE_REGISTRY_ORIGIN=http://localhost:8787
VITE_REGISTRY_DID=did:jwk:...
VITE_DEMO_HOSTS=http://localhost:8788
```

## How the key is protected

The unlock mode is chosen once, during setup, based on what the passkey supports.

- **PRF mode.** The passkey supports the PRF extension. The private key is encrypted with a key that only the passkey can produce, and only the encrypted form is stored. For each signing, you unlock with your fingerprint or face, the key is decrypted in memory for that one operation, and then it is discarded. This is the stronger mode.
- **Policy mode.** The passkey does not support PRF. The key is stored as a non-exportable browser key. The Wallet asks for a fresh fingerprint or face check before each use. This is a check enforced by the Wallet on this device. The browser does not tie the key itself to the passkey.

In both modes the private key never leaves the device and cannot be exported. If the browser lacks passkeys with biometrics, WebCrypto or IndexedDB, the Wallet says which capability is missing and creates nothing.
