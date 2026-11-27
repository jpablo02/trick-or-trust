---
{
  "title": "Keep the agent key out of reach",
  "shelf": "keeping-your-agent-safe",
  "summary": "An agent's private key in a readable folder can be leaked by a prompt-injected agent. Layers help, and none stops same-user malware.",
  "sources": [
    { "file": "docs/threat-model.md", "where": "Agent key store protection" },
    { "file": "docs/threat-model.md", "where": "Layers" },
    { "file": "docs/threat-model.md", "where": "Agent payments" }
  ],
  "reviewed": true
}
---
# Keep the agent key out of reach

## The threat

If the agent's private key sits in a folder the agent's own tools can read, a prompt-injected agent can read it and leak it. In one real Windows 11 run of this project, the folder ACL was inherited and the key was plaintext JSON.

## Layers one project used

Trick or Trust applies four layers, none of which involves an LLM:

- On Windows, an ACL with inheritance removed and Full control only for the current user and SYSTEM.
- On Windows, DPAPI (CurrentUser scope) on the key, so a copy taken to another user or machine cannot be decrypted.
- A Guard path check on the agent's file tools (`fs_read`, `grep`, `glob`).
- A mention check that denies shell and write calls whose input names the store path.

On macOS and Linux the 0600 and 0700 file modes stay in use.

## What these layers do not stop

Any process running as the same user can read the files and ask DPAPI to decrypt. Obfuscated or computed paths in a shell command pass the mention check. A store inside the Crew workspace stays reachable by `grep`.

## A related rule for payments

The agent's payment key is stored the same way. With it, same-user malware could sign payments outside every mandate limit. So the project allows testnet funds only, and advises keeping only a small amount of test USDC in the payer address.

## Takeaway

Keep keys outside any folder your agent's tools can search, and assume same-user malware is out of scope for these layers.
