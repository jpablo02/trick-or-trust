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

## Approval fatigue

Scope: the Guard (`packages/guard`) asking the Owner to approve actions on their phone, and what stops an agent from wearing the Owner down.

### Threat

Approval fatigue (also called MFA fatigue or push bombing) means asking the Owner again and again until they approve out of habit or annoyance. A compromised or prompt-injected agent can do this in two ways:

- **Repeat:** it retries an action the Owner already ignored or denied, for example because a deny reason said "Ask again".
- **Variation:** it sends many slightly different calls (extra whitespace, reordered JSON keys, other commands) so that each one is a new request.

Each request is a real approval request on the Owner's phone. One tired approval of a harmful action is enough for the attacker. The signature check itself stays correct, so the weak point is the Owner's attention, not the cryptography.

### Mitigations

- **Retry cooldown per action:** after a denial the Guard remembers the SHA-256 hash of the tool name and the canonical JSON of `tool_input`. Key order and nesting do not change the hash. For the cooldown (default 600 s, `TTT_GUARD_RETRY_COOLDOWN`) the same action is denied with `retry_cooldown` before any challenge or message is created. The Owner is not bothered.
- **Burst limit across all actions:** when the number of active denials reaches the limit (default 3, `TTT_GUARD_DENIAL_BURST`), the Guard denies every sensitive call with `owner_paused`, including new variations, and sends nothing to the Owner. The pause ends when the oldest record leaves the cooldown window.
- **Signed decline:** the Wallet's Deny button signs a decline bound to the challenge nonce (`typ` `ttt-challenge-decline+jws`) and sends it through the Relay. The Guard verifies it with the Seal and stops waiting with `owner_declined`. A decline never verifies as an approval, and an approval never verifies as a decline. An invalid decline is ignored and the Guard waits for the normal deadline.
- **No-retry deny reasons:** every deny reason tells the agent "Do not retry on your own; ask your owner first." and none suggests asking again, so a well-behaved agent does not loop.
- **Hash-only storage:** `retry-denials.json` in the agent store folder holds only hashes and times, never the command or any part of `tool_input`. It is written atomically with mode 0600 and is limited to 256 entries and 64 KiB. A missing, corrupt or oversized file is treated as empty.

All of this is deterministic code with property-based tests. No LLM takes part in the decision.

### Residual risks

- **Guessable short commands:** someone who can read `retry-denials.json` can test guesses (for example `echo hola`) against the stored hashes. This confirms a guess only, it does not reveal unknown input. The file mode 0600 limits reading to the agent's user.
- **Parallel runs can lose an entry:** two Guard runs that finish together can overwrite each other's write, so one record is lost. The cost is one extra normal approval request. It never approves anything.
- **Refusals do not extend the cooldown:** `retry_cooldown` and `owner_paused` are not recorded, so a repeating agent cannot keep itself locked out or the Owner's pause going. The flip side is that the same action can ask the Owner again once the cooldown has passed. The Owner can still refuse each time.
- **A decline only shortens the wait:** it can never grant anything. An attacker who forges or replays a decline gets at most an early denial of their own request. An invalid decline is ignored.
- **A slow, patient agent:** a request spaced just beyond the cooldown and burst window is a normal request. The Owner still decides each one with a biometric signature.
- **Local state can be deleted:** an attacker with write access to the agent store can delete `retry-denials.json` and reset the limits. Such an attacker already controls the agent's machine, which is outside this model.

## Hidden commands in approval requests (Trojan Source and hidden tail)

Scope: what the Owner reads on the Wallet approval screen and in the Telegram message before signing, for a request built by the Guard (`packages/guard`) and shown by the Wallet (`apps/wallet`). The signature check is not affected. The weak point is what the Owner can see.

### Threats

- **Trojan Source:** Unicode format characters (general category `Cf`) change how text displays without changing what it does. Bidirectional controls (U+202A to U+202E, U+2066 to U+2069) can reorder a command on screen, and zero-width characters (U+200B to U+200D, U+2060) and the byte order mark (U+FEFF) can be invisible. A command can look harmless and run something else. See [Trojan Source](https://trojansource.codes/) (CVE-2021-42574).
- **Hidden tail:** a long command is cut to fit the Purpose limit (256 UTF-16 units). If only the start is shown, the dangerous part sits at the end and the Owner approves text they never saw.
- **Hidden middle:** a head and tail view can still hide a dangerous middle.
- **Habitual approval:** a warning alone does not stop an Owner who approves out of habit.

### Mitigations

- **Hidden characters are made visible:** `buildPurpose` removes control characters and replaces each `Cf` character with its escape `<U+XXXX>` (upper-case hexadecimal, at least four digits) before the length limit is applied. The result has no raw `Cf` character. The escape is applied before trimming, so a leading BOM does not vanish silently.
- **Head and tail view:** a Purpose over the limit is returned as the start, the marker ` … ` and the end, never as a start followed by a bare `…`. The end part is at least 64 units. Cuts are made on whole code points and whole escapes, so no lone surrogate or half escape is shown.
- **The Wallet does not trust the Guard:** it renders each `Cf` character it finds in a Purpose as its escape, so an older or hostile Guard cannot send raw bidirectional controls. The Purpose is shown as text in a monospace block that wraps, and is never interpreted as HTML.
- **Shared inspector:** a pure function `inspectPurpose` in the browser-safe wire module reports `shortened` (the Purpose contains the marker) and `hiddenFound` (a `Cf` character or an escape is present). The Guard and the Wallet use the same code, so they agree. It never throws.
- **Warnings:** the screen shows a long-command warning, a hidden-characters warning, or both, in `role="alert"` regions directly above the Purpose.
- **Acknowledgement:** when the Purpose is shortened or has hidden characters, Approve stays disabled until the Owner ticks "I understand part of this command is hidden or changed, and I still want to approve it." Deny stays enabled. The checkbox state only enables the button. It is not added to the Challenge, the signed response or any Relay request.
- **Telegram text:** the message is plain text, carries the Purpose verbatim with its start, marker and end, and contains no control or `Cf` character.
- **Signals stay inside the signed Purpose:** the marker and the escapes are part of the signed `purpose` text. The Challenge shape, the Seal and the Relay protocol do not change.

All of this is deterministic code with property-based tests. No LLM takes part in the decision.

### Residual risks

- **A false warning is possible:** if a real command contains the text ` … ` or `<U+202E>`, the Wallet shows the warning and asks for the tick. The cost is one extra click. A missed warning would be the dangerous case, so the check errs on the side of warning.
- **The middle of a long command is still not shown:** the Owner sees the start and the end only. The acknowledgement makes the Owner accept that explicitly. An Owner who ticks without care can still approve a harmful command.
- **Look-alike characters are not detected:** letters from other scripts that look like Latin letters (homoglyphs) are visible characters, not `Cf`, and are shown as they are.
- **Fatigue is handled elsewhere:** repeated requests are limited by the approval fatigue controls above.
