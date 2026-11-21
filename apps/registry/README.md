# Registry

Issuer service for Trick or Trust. Signs in an owner with GitHub and issues a person credential over OID4VCI 1.0 (pre-authorized code flow). Placeholder: full documentation comes with the implementation.

## Environment variables

Required:

- `REGISTRY_KEY`
- `GITHUB_CLIENT_ID`
- `GITHUB_CLIENT_SECRET`
- `PUBLIC_BASE_URL`

Optional:

- `PORT`
- `NONCE_RATE_LIMIT`
- `NONCE_MAX_ENTRIES`
- `STORE_MAX_ENTRIES`
