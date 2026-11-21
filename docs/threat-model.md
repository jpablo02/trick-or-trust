# Threat model

Scope of this file: the Wallet's protection of the Owner key. Other components add their own sections as they are documented.

## Wallet: Owner key protection modes

The Wallet picks a mode at setup by running a passkey assertion with a PRF evaluation. It decides by the assertion, not by the registration flag, because some authenticators report PRF support and then return no output.

| | PRF_Mode | Policy_Mode |
|---|---|---|
| Stored | Wrapped_Key (AES-GCM, PKCS#8), IV, public JWK | Non-extractable private `CryptoKey`, public JWK |
| Protection | The authenticator. The wrapping key comes from the passkey's PRF output, so without a fresh output from the authenticator the key cannot be unwrapped or used. | A local policy gate only. The Wallet requires a passkey assertion with user verification before it signs. |
| Script running in the Wallet origin | Cannot sign without the authenticator's PRF output. | Could use the stored key directly, bypassing the gate. |

### Policy_Mode is a local policy gate

In Policy_Mode the passkey check is a policy decision made by Wallet code, not a cryptographic protection of the key. The key is non-extractable, so it cannot be copied out, but code running in the Wallet origin (for example through an XSS flaw or a malicious dependency) could call it without the gate. The Wallet states this to the Owner on the identity, approval, binding, mandate and revocation screens (Requirement 2.11). Mitigations: a strict Content-Security-Policy, same-origin assets only, an allow-list of hosts for all network access, and exact-version dependencies.

### PRF_Mode protects the key with the authenticator

In PRF_Mode the private key is stored only as a Wrapped_Key. Each signature needs a passkey assertion with PRF, an HKDF-derived AES-GCM key, and `unwrapKey` into a non-extractable Unlocked_Key that is discarded after the signing steps. A wrong or missing PRF output makes the unwrap fail. A script in the Wallet origin cannot sign on its own. Trade-off: if PRF support is lost (new device, removed passkey), the key cannot be unlocked and the only remedy is to reset the Wallet and bind the agents again. There is no key recovery, which is a stated non-goal. The Wallet warns about this at setup and on the settings screen (Requirements 2.14, 2.15).

### Common to both modes

- Every signature needs one fresh, single-use grant that expires after 60 seconds and names the signing steps it allows.
- Signing failures are fail-closed: nothing is released or stored.
- Challenges are single-use and time-limited. Expired or already-used nonces never reach the gate.
- The Wallet makes no request to a host outside the configured allow-list.

## Kiro Crew coverage

Scope: what the Guard (`packages/guard`) does and does not protect when the owner's agent runs in Kiro Crew. The Guard is a `PreToolUse` hook in the Crew Hooks-page file. Crew runs it at the Crew_Permission_Gate. A hook of that file fails closed: any exit code other than 0, a crash or a timeout blocks the tool call. The Guard's decision is deterministic code (the Seal verifies the Owner's signature). No LLM is involved.

### Calls that reach the Crew_Permission_Gate are covered

The Guard covers every call that reaches the Crew_Permission_Gate: shell commands (`execute_bash`), file writes (`fs_write`) and MCP tools whose server has no `autoApprove`. The hook runs for every backend and every turn that admits tools, including Telegram and WhatsApp channel turns. It runs before Crew's own approval and also when `/yolo` auto-approve is on. Each call needs a fresh, single-use, time-limited signature from the Owner's phone. Without it, or if anything fails (Relay down, timeout, bad signature, missing configuration), the call is denied.

### Pre_Approved_Tools are not covered

A Pre_Approved_Tool never reaches the Crew_Permission_Gate, so the Guard never sees it and cannot block it. A tool is pre-approved when it is listed in the `allowedTools` of the running agent, or when it belongs to an MCP server with `autoApprove` while the Crew setting `mcp.honour_auto_approve` is on. Crew's default agent `kirocrew.json` pre-approves `web_fetch`, `web_search` and the whole `@kirocrew-core` server, which includes `send_message`. Consequences: an attacker who controls the chat could make the agent fetch a URL, search, or send a message without any signature.

Mitigation shipped here: the Agent_Spec `trick-or-trust.json` lists only read-only tools in `allowedTools` and declares no MCP `autoApprove`, so state-changing calls stay on the gated path. A test fails if the spec grows a tool outside the read-only list. This reduces the gap only when the bot actually runs with the Agent_Spec.

### Switching with `/agent` to a broader `allowedTools` bypasses the Guard

A user of the chat can switch the running agent with `/agent`. If the target agent has a broader `allowedTools` list (for example the default `kirocrew.json`), its tools become pre-approved and skip the Guard. A thief with a hijacked chat account can do this. The Guard cannot detect it, because it only sees calls that reach the gate.

A Governance_Ceiling is the only control that closes both gaps, the Pre_Approved_Tool gap and the `/agent` gap. It is an administrator-controlled Crew governance setting that limits which agents and tools a Crew user may use. It must be set by an administrator. The Owner (or a thief acting as the Owner in chat) cannot set it. Without it, the Guard is a strong control for gated calls and a partial one for the whole agent.

### Scenario: hijacked Telegram account

1. A thief takes over the Owner's Telegram account and tells the bot to run a shell command or write a file.
2. Crew's own approval prompt goes to the same chat, so the thief could approve it. For this reason the recommended Crew approval mode on the Owner's channel is `auto`: Crew's prompt adds no protection, and the Guard is the real approval.
3. The call reaches the Crew_Permission_Gate and the Guard runs. It creates a challenge (nonce, expiry) and sends an approval link to the Owner's own phone through the Wallet and the Relay.
4. The thief has no Owner key. The Owner's passkey-unlocked key signs on the Owner's device only. No valid signature arrives, the challenge expires, and the call is denied.
5. Residual risk: if the thief steers the bot to a Pre_Approved_Tool, or switches agent with `/agent`, the Guard is not involved. See the two gaps above.

### Why approval mode `auto` is recommended

Crew's built-in approval asks "may I run this?" in the chat. A person holding the hijacked account answers that prompt, so it proves nothing about who the Owner is. The Guard asks the Owner's device and checks a signature, which a chat account cannot produce. With approval mode `auto`, Crew does not add a second, weaker prompt in the attacker's reach, and the Guard decides. This does not widen what runs unguarded: gated calls still need the signature.

### The Relay is untrusted

The Relay carries challenges, challenge responses and Binding_Credentials. Security never depends on it.

- **Forgery:** the Guard verifies each response with the Seal against the challenge it created, the Owner key and the nonce store, all held in the Guard's own process. Nothing from the Relay is used as an input for those three. A forged, replayed, expired or wrong-key response is denied. A response for another challenge is denied as a mismatch.
- **Malformed or odd answers:** a malformed body or an unexpected status is denied.
- **Unavailable Relay:** if the Relay is unreachable the action is denied (fail closed). A malicious or broken Relay can cause denial of service, never an approval.
- **No secrets stored:** challenges are not secret, responses are signed values, and Binding_Credentials are public SD-JWT VCs without private disclosures.

Accepted risks:

- **Leaked id:** a third party who learns a challenge id can read or answer that one challenge. Answering needs the Owner key, so they cannot approve anything.
- **One stolen delivery causes a denial only:** a thief who reads a response or a Binding_Credential delivery before the rightful reader takes the single delivery. The result is a denied action or a failed binding, which the Owner retries. It is not an approval. The binding poll also needs the pairing code, which stays on the agent's terminal, so a QR code seen by a third party does not reveal the Binding_Credential.
- **Rate and size limits:** the Relay limits request rates and stored items. Exhausting them is a denial of service, which fails closed.
