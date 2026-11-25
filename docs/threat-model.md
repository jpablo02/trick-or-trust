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

- **Retry cooldown per action:** after a denial the Guard remembers the SHA-256 hash of an action key that covers only the executed content. For shell calls that is the command (trimmed, runs of whitespace collapsed) and the working directory, and not the tool name, because Crew sends the command text as `tool_name`. For other tools it is the tool name and every field of `tool_input` except the descriptive free-text fields (`explanation`, `summary`, `description`, `reason`, `title`, `comment`, `note`, `purpose`, in any letter case). Descriptive text and shell whitespace are ignored, so a model that rewrites its explanation between attempts cannot reset the cooldown. Key order and nesting do not change the hash. For the cooldown (default 600 s, `TTT_GUARD_RETRY_COOLDOWN`) the same action is denied with `retry_cooldown` before any challenge or message is created. The Owner is not bothered.
- **Burst limit across all actions:** when the number of active denials reaches the limit (default 3, `TTT_GUARD_DENIAL_BURST`), the Guard denies every sensitive call with `owner_paused`, including new variations, and sends nothing to the Owner. The pause ends when the oldest record leaves the cooldown window.
- **Signed decline:** the Wallet's Deny button signs a decline bound to the challenge nonce (`typ` `ttt-challenge-decline+jws`) and sends it through the Relay. The Guard verifies it with the Seal and stops waiting with `owner_declined`. A decline never verifies as an approval, and an approval never verifies as a decline. An invalid decline is ignored and the Guard waits for the normal deadline.
- **No-retry deny reasons:** every deny reason tells the agent "Do not retry on your own; ask your owner first." and none suggests asking again, so a well-behaved agent does not loop.
- **Hash-only storage:** `retry-denials.json` in the agent store folder holds only hashes and times, never the command or any part of `tool_input`. It is written atomically with mode 0600 and is limited to 256 entries and 64 KiB. A missing, corrupt or oversized file is treated as empty.

All of this is deterministic code with property-based tests. No LLM takes part in the decision.

### Residual risks

- **Guessable short commands:** someone who can read `retry-denials.json` can test guesses (for example `echo hola`) against the stored hashes. This confirms a guess only, it does not reveal unknown input. The file mode 0600 limits reading to the agent's user.
- **Changing the executed content evades the cooldown:** the model can still change what is executed (a different command, path, argument or working directory). That is a new action and gets a normal approval request. The burst limit across all actions is the control for this case. A descriptive field outside the list above still changes the hash; the decision log records the sorted `tool_input` field names (never values) so such fields can be found and added.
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

## Agent key store protection

Scope: the Agent_Key_Store (`%USERPROFILE%\.trick-or-trust\agent`, or the directory in `TTT_AGENT_STORE`). It holds `agent-key.json` (the agent private key), `binding.json`, `guard.log` and `retry-denials.json`. The weak point found in a real Windows 11 run: the folder ACL was inherited (SYSTEM, Administrators and the user had Full control), the key was plaintext JSON, and the Agent_Spec pre-approved `fs_read`, `grep` and `glob`, so the Guard never saw those calls. A prompt-injected agent could read the key and leak it. Four layers close this. None of them involves an LLM.

### Layers

| Layer | Applies to | What it protects | What it does not protect |
|---|---|---|---|
| ACL (`icacls`, SIDs only, inheritance removed, Full control for the current user and `S-1-5-18`) | Windows only | Other accounts and inherited groups cannot read the store | Any process running as the same user, and SYSTEM |
| DPAPI (CurrentUser scope) on the private key in `agent-key.json` v2 | Windows only | A copy of the file taken to another user or another machine cannot be decrypted | Any process running as the same user, which can ask DPAPI to decrypt |
| Path check (Guard in Path_Check_Mode on `fs_read`, `grep`, `glob`) | The Crew gate path | The agent's own file tools cannot read the store | Tools that never reach the gate, and `grep` on a store inside a workspace (see below) |
| Mention check (Guard, at the start of a shell or write call) | The Crew gate path | Shell and write calls whose input names the store path are denied at once, with no phone notification | Obfuscated or computed paths (see below) |

On macOS and Linux the 0600 and 0700 modes stay in use. DPAPI and the ACL step apply only to Windows. The path check and the mention check run on every platform.

### Live_Verification_Record (2026-11-23)

Environment: Kiro Crew 0.13.0, Windows 11, default agent `kirocrew`, `acp_backend` empty (the default backend). The Owner ran Hooks-page `PreToolUse` probe hooks on `fs_read`, `grep` and `glob`. Each probe logged its standard input and exited 2 when the input mentioned a test path.

| Tool | Result |
|---|---|
| `fs_read` | The call reaches the gate with the default agent. `tool_name` is "Read File". `tool_input` has the fields `path`, `offset` and `limit`. `path` is absolute and uses backslashes. Exit 2 blocked the read: Crew showed a "tool call blocked" message, the agent got no content, and its one retry was blocked too. |
| `grep` | The call reaches the gate. `tool_name` is "Grep Search". `tool_input` has the fields `query` and `explanation` and no path field. The tool searches only the Crew workspace (`%USERPROFILE%\.kiro\crew\workspace`). The agent reported that it could not search `D:\`. |
| `glob` | Not observed, because the agent never chose it. Its `tool_name` and `tool_input` fields are unverified. The Guard examines every string field except `explanation`. |
| Shell | After `grep` could not reach `D:\`, the agent fell back to the shell. The Guard denied the call (Relay down, fail closed) with the "Do not retry on your own" reason, and the agent did not retry. |

Matcher names versus display names: the probe hooks matched on `fs_read`, `grep` and `glob`, while the hook input carried the display names "Read File" and "Grep Search" in `tool_name`. The two differ. The Guard therefore recognizes a Protected_Tool by either the matcher name or the display name, and treats an unknown display name as not protected.

Not tested live:

- A tool listed in `allowedTools` bypassing the gate. The design relies on the Crew documentation, which says that a hook is informational where the backend has already approved the call.
- `toolsSettings.read.deniedPaths`. The documentation says it is applied on kiro-cli and KAS only, and does not say whether a `deny` rule overrides `allowedTools`. The design does not rely on it.

Because the bypass is untested, the Agent_Spec `trick-or-trust.json` lists none of `fs_read`, `grep` and `glob` in `allowedTools`, so every call reaches the gate and the Guard.

#### Addendum: Windows 11 run with the protection in place

The Owner's Crew uses the KAS backend (the gateway log shows `kiro_crew.acp.harness.kas`).

- After `ttt-agent protect`, `ttt-agent status` reported `protection: strong`.
- The ACL of the store listed only the user and SYSTEM, and a new file created in the store inherited it.
- With the Guard hooks loaded, an `fs_read` of a file inside the store was blocked with the "off limits" reason. The agent did not try another way.
- The Mention_Check denied `type`, `Get-Content` and `cat` on the store at once, with the usual spellings of the path.
- An 8.3 short name in a shell command falls back to the normal Owner approval. This is by design: the Mention_Check is a textual check, and the shell stays covered by the approval flow.

Later live results are appended to this record with their date. Entries above are not rewritten.

### Residual risks

- **Same-user malware:** the ACL and DPAPI do not stop malware that runs as the same Windows user. Such a process can read the files and call DPAPI. These layers stop other accounts, copies of the file, and the agent's own file tools. They do not stop a compromised user session.
- **The shell is a separate path:** the Mention_Check is a cheap textual check on the store path. Obfuscated or computed paths in `execute_bash` (for example a path built from variables or encoded text) pass it. They stay covered only by the existing Guard approval flow, where the Owner reads the command and signs on the phone. Neither Path_Check_Mode nor the Mention_Check covers them.
- **`grep` has a workspace limit and no path field:** `grep` searches only the Crew workspace. The Guard allows it because `tool_input` has no path field to check. A store inside the Crew workspace or inside the Workspace_Root therefore stays reachable by `grep`. `ttt-agent status` warns about this and reports `protection: weak`. The remedy is to keep the store outside both folders.
- **Non-ASCII account names weaken the ACL check:** `icacls` prints in the OEM code page, so the verifier compares account names after reducing both sides to ASCII. A different account whose name reduces to the same ASCII text would pass the check. The ACL itself is applied by SID and is not affected. Only the read-back verification is weaker.
- **Pre-approved tools elsewhere:** the protection holds only on the path where the Crew gateway approves the call. A tool listed in `allowedTools` of another agent file, for example after `/agent` switches to a broader agent, is outside it. See "Kiro Crew coverage".
- **Untested controls:** the `allowedTools` bypass and `deniedPaths` are not confirmed live (see the record above).
