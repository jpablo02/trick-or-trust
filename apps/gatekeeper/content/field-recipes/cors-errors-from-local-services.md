---
{
  "title": "CORS errors from local services",
  "shelf": "field-recipes",
  "summary": "A CORS error in the browser console usually means the allowed-origins setting does not list the page origin exactly.",
  "sources": [
    { "file": "docs/local-e2e.md", "where": "Troubleshooting" }
  ],
  "reviewed": true
}
---
# CORS errors from local services

These two cases come from a local run of this project's Wallet, Registry and Relay.

## The Registry

Symptom: the Wallet says it could not reach the Registry, and the browser console shows a CORS error.

Cause: `REGISTRY_ALLOWED_ORIGINS` in `apps\registry\.env` does not list `http://localhost:5173` exactly.

Fix: correct the value and restart the Registry.

## The Relay

Symptom: the browser console shows a CORS error for the Relay.

Cause: the Wallet is not on `http://localhost:5173`.

Fix: check `RELAY_ALLOWED_ORIGINS` and run the Wallet with `--strictPort`.

## Pattern

In both cases the allowed-origins setting must list the Wallet's origin exactly.
