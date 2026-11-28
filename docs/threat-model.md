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

## Agent payments

Scope: the `ttt-pay` MCP server and CLI (`packages/pay`) paying x402 URLs for the owner's agent, and the payment mandate it checks (`packages/seal`, `apps/wallet`). Testnet only: Base Sepolia (`eip155:84532`) and its test USDC. The limits are deterministic code, checked before anything is signed. No LLM takes part in a payment decision. The Guard's six hook entries are unchanged. `ttt-pay` has a server name that none of them matches (see the live record below), so the tool enforces the limits itself and asks the Owner through the Seal for anything outside them.

### Threats and layers

Each entry says what the layer protects, what it does not, and the residual risk.

- **Hijacked chat account spending inside a mandate.**
  - Protects: the thief cannot pay outside a mandate the Owner already signed. A payment needs the mandate's origin (the seller's canonical origin), at most the per-payment and per-day amounts, the bound payer address and the dates. Anything else asks the Owner, who answers with a passkey signature the thief cannot produce. No answer means deny. Each payment inside a mandate sends the Owner a Telegram notice.
  - Does not protect: a payment that fits the mandate. The agent is allowed to make it, whoever steers the agent. This is the authority the Owner chose.
  - Residual risk: loss up to the daily cap per 24 hours, until the Owner revokes the mandate. The notice is the only signal, and it arrives after the payment.
- **Hostile or changing seller (amount, payTo, body with instructions).**
  - Protects: the amount and payTo of the 402 are checked at signing time, so a raised price is checked against the limits again. Another network, another asset (any case change of the asset passes) or a scheme other than `exact` is denied and nothing is signed. The approval screen and the log show the payTo. The response body is untrusted data: it is truncated, starts with a banner that marks it as untrusted, and has control and hidden format characters escaped before it reaches the agent.
  - Does not protect: the counterparty is the origin, not the payTo. A seller can move its payTo to another address inside the same origin and the same caps. The agent can still follow instructions in a body if the model chooses to, but those instructions gain no payment authority.
  - Residual risk: payments to a changed payTo up to the caps. Every payment's payTo is logged and shown in the notice. A later mandate field `payTo` can close this.
- **Compromised agent choosing the URL.**
  - Protects: a URL whose origin matches no valid mandate is not paid. The Owner is asked and sees the real origin and payTo from the 402, never text from the agent. Over-long, non-https (other than localhost) and user-info URLs are rejected before any request.
  - Does not protect: a URL on an origin the Owner already trusts with a mandate. The agent decides which path to call on that origin.
  - Residual risk: spending inside the caps at an approved origin.
- **Race on the daily limit.**
  - Protects: the ledger is read, checked and written under an exclusive lock, and the amount is reserved before the library signs. Two parallel payments cannot both fit in the same remaining amount. A failed write denies.
  - Does not protect: a lock that cannot be taken within 5 s. That payment is denied (`ledger_busy`), which is a denial of service and never an approval.
  - Residual risk: see "Stale lock reclaim race" below.
- **Tampering with the Spend_Ledger or Mandate_Store.**
  - Protects: both files live in the Agent_Store, with the ACL, DPAPI, path check and mention check described in "Agent key store protection". A mandate is verified again on every payment (owner signature, binding link, payer address, revocation, dates), so a pasted or edited mandate is dropped. A ledger or store that is corrupt, oversized, of an unknown version or unreadable denies and is never replaced by an empty one.
  - Does not protect: a process running as the same user, which can edit or delete `payment-spend.json` and so reset the daily total. It cannot create a valid mandate without the Owner's key.
  - Residual risk: same-user malware can lift the daily limit by deleting the ledger. It cannot create a valid mandate without the Owner's key, and a payment through 	tt-pay still needs a verified mandate, but with a reset total the daily cap is no longer enforced. Keeping the files out of reach of other code is the only control.
- **Theft of the Pay_Key by same-user malware.**
  - Protects: `pay-key.json` is stored like the identity key (mode 0600, or DPAPI `CurrentUser` on Windows, inside an ACL-restricted folder). A copy taken to another account or machine cannot be decrypted. The agent's own file tools cannot read it, and shell calls that name the store are denied by the Guard.
  - Does not protect: any process running as the same user, which can ask DPAPI to decrypt. With the key, such a process can sign payments outside `ttt-pay` and outside every mandate limit.
  - Residual risk: the key's balance. Keep only a small amount of test USDC in the payer address. This is why only testnet funds are allowed.
- **Untrusted Relay.**
  - Protects: the agent verifies a received mandate itself (the Owner's signature, the links to the binding and to the Pay_Key address), so a forged credential on the Relay is rejected and the Owner retries. Approval answers are verified with the Seal against the challenge the tool created. The deadline is `min(290, tool timeout - 10, approval setting)` seconds.
  - Does not protect: availability. A broken or hostile Relay can make an approval fail, never succeed. Anyone who sees the mandate QR could post a forged credential first. It is rejected.
  - Residual risk: denial of service on the `ask` path.
- **Stale local revocation list.**
  - Protects: revocations are read from the local file in `TTT_GUARD_REVOCATIONS` on every payment. A mandate listed there is not usable, and an unreadable file denies. The Relay keeps entries for at most 300 seconds, so it never holds a revocation list.
  - Does not protect: a revocation the Owner made in the Wallet that was not copied to the file. Until the gatekeeper spec publishes signed lists, the Owner copies the Wallet's list by hand.
  - Residual risk: a revoked mandate stays usable until the list is copied, up to its expiry. Short mandates reduce this.
- **Approval fatigue.**
  - Protects: payments reuse the Guard's owner flow (`askOwner`) and its denial store. A denied payment is not asked again inside the cooldown, and a burst of denials pauses all asks (`retry_cooldown`, `owner_paused`). The signed decline works as in the Guard. Every deny reason says "Do not retry on your own".
  - Does not protect: an Owner who approves different, plausible payments out of habit. The payment hash covers origin, payTo, amount, asset and network, so a changed amount is a new request.
  - Residual risk: the same as in "Approval fatigue" above. The approval screen shows the facts from the 402 and the mandate, and the Owner decides each one.
- **The Spend_Window edge.**
  - Protects: the window is a rolling 24 hours with no midnight reset: an entry counts when `at > now - 24 h`. An entry dated in the future (clock change or tampering) counts as inside, so a skew can only tighten the limit.
  - Does not protect: a clock set far back by an attacker with control of the machine, which makes old entries look recent and so also only tightens it. Moving the clock forward expires entries early, and the next write drops them for good, so moving the clock forward and then back erases that spend from the ledger.
  - Residual risk: same-user control of the clock or the ledger file. A full ledger (1000 entries inside the window) denies new payments (`ledger_full`).
- **The testnet-only rule.**
  - Protects: the code allow-lists exactly Base Sepolia and its test USDC and denies everything else (fail closed). A seller that asks for another network or asset gets a denial, with nothing signed. Property tests cover every other network and asset. No mainnet identifier exists in code or configuration outside tests that assert refusal.
  - Does not protect: the meaning of test tokens. They have no value, so a loss costs nothing, but the facilitator is a public service that the code does not control.
  - Residual risk: the public testnet facilitator can be down or slow. The payment then fails and the entry stays counted.

### The paid notice

After a payment inside a mandate has settled (HTTP 2xx and a settlement header that reports success), the tool sends the Owner one Telegram message from a pure function with a fixed template. Its inputs are the amount, the canonical origin, the payTo, the total spent in the window and the daily cap. No seller body, header, transaction hash, URL path or query, agent text, key or credential can enter it. The send does not delay or change the tool result. A failed or timed-out send is logged as `notify_failed`, missing settings as `notify_skipped`, and the payment, the ledger and the result stay as they were. The log holds no token, chat id or message text. Nothing is sent for an approved, denied or unsettled payment.

- Does not protect: the notice comes after the payment, so it informs and does not stop. If Telegram is down, or the Owner does not read it, nobody sees the spending in time. The facts come from the signed requirement and the verified mandate, so the notice reports what the tool checked, not what the seller settled on chain.

### Stale lock reclaim race

A lock file older than 30 s is treated as left by a crash and removed once. Two processes that both reclaim the same stale lock at the same moment could both enter the critical section. This needs a crash and an exact race. The window of the critical section is a ledger read, a decision and a write. Residual risk: in that case two payments could each fit the remaining daily amount, so the day total could pass the cap by one payment.

### Reserved but unsigned amounts

The tool reserves the amount in the ledger before the library signs. If the library then throws before signing, the entry stays. After signing, a seller failure leaves the entry too. Both only make the limit tighter, never looser. Residual risk: failed payments can use up the daily cap, so the agent may be refused until the entries leave the window.

### The library's own cap

`@x402/core` 2.31.0 refuses payments above $1 per payment on recognized assets by default, before any policy runs. That would silently refuse an approved payment above 1 USDC. The client is created with a cap of $1000 (1000000000 base units, the Seal's upper bound), so the library is a second layer that can refuse more and never allow more. Does not protect: it is a coarse ceiling, not the Owner's limit. The mandate's limits are the real control.

### Revocation

The Pay_Tool reads revocations only from the local file, checked on every payment. See "Stale local revocation list" above.

### Live verification record (probe)

Probe date: 2026-11-26. Kiro Crew 0.13.1 (win32-x64, KAS backend) and Kiro IDE 1.5.11 (Kiro Agent 0.66.123). The probe is `tools/mcp-probe` (an MCP server with probe tools and probe hooks). It ran every step of `tools/mcp-probe/PROBE.md`, including a control test. Later results are appended with their date. Entries below are not rewritten.

| Item | Crew | IDE |
|---|---|---|
| MCP tool title in hook input | `tool_name` is `@<server>/<tool>`, for example `@ttt-pay/probe_url`. The other fields are `hook_event_name`, `cwd`, `tool_input` and `session_key`. There is no separate server field. A URL appears only in `tool_input`, never in the title. | Same name shown: `@ttt-pay/probe_sleep`. |
| Matchers that fire | Only `*` fired for `ttt-pay`. `ttt-pay`, `@ttt-pay`, `ttt-pay*` and `*trick-or-trust*` did not fire, also when the URL contained `trick-or-trust`. Control: the server `trick-or-trust-probe` (title `@trick-or-trust-probe/probe_url`) was matched by `*trick-or-trust*`, and the real Guard denied the call. A matcher is a glob against `tool_name` only. Later hooks still run after an earlier hook denies. | Not applicable. |
| MCP tool timeout | 30, 55, 65, 125 and 305 seconds all returned. The timeout is at least 305 s. | The same: at least 305 s. |
| Approval prompt for MCP tools | No Crew prompt in any of the four modes (Normal, Lecturas, Confianza, YOLO). The Guard still denied the `trick-or-trust-probe` call in all four. | Prompts in "Accept file changes". No prompt in "Approve for me". |
| Hooks on a Telegram turn | PreToolUse hooks fire for MCP tools on Telegram turns (`session_key` `telegram:...`). This contradicts the Crew documentation, which says they do not run on messaging turns, and confirms the Guard README. | Not applicable. |

What this means, as of these versions and this date:

- Hooks run on Telegram turns, and the Guard holds in every Crew approval mode, including YOLO.
- The title of a `ttt-pay` tool is `@ttt-pay/pay_x402`. None of the six Guard matchers (`execute_bash`, `fs_write`, `*trick-or-trust*`, `fs_read`, `grep`, `glob`) matches it, so the six entries stay unchanged. The hooks checker applies the measured semantics: a glob against `@<server>/<tool>`, never the bare server name and never `tool_input`.
- The payment tool timeout defaults to 305 s, so the approval deadline is 290 s and no `pending` result is built.
- Crew also reads the user-level `~/.kiro/settings/mcp.json`, so one registration there serves the IDE and Crew.
- Scope of the record: one machine, one agent. It does not show that a future Crew or IDE version behaves the same. Re-run the probe after an upgrade.

## Gatekeeper

Scope: the Lab Library (a demo x402 shop) and the Gatekeeper in front of it (`apps/gatekeeper`), the agent side that answers it (`packages/pay`), and the owner-signed revocation list (`packages/seal`, `packages/revocation`, `apps/registry`, `apps/wallet`). Testnet only: Base Sepolia (`eip155:84532`) and its test USDC. Every decision is deterministic code with property-based tests. No LLM is on any verification path.

The agent's presentation travels over plain HTTP headers (`TTT-Challenge` in the 402, `TTT-Chain` and, for an approved purchase, `TTT-Approval` on the paid retry). The format is modelled on SD-JWT VC presentations and aligned with the OID4VP idea of a verifier challenge (an audience and a single-use nonce). It is not an OID4VP exchange, and the agent does not verify the shop's own credential. Those two points are out of scope.

### What the Gatekeeper decides

The Gatekeeper uses the `onBeforeVerify` hook of `@x402/core` 2.31.0 as its gate. The hook order is the guarantee that nothing is settled for a rejected agent:

1. `onProtectedRequest` runs first but cannot see the payer, so it is not used.
2. `onBeforeVerify` runs inside `verifyPayment`, before the facilitator `verify`. The Gatekeeper decides here. An abort makes the library answer 402 with the reason, before the route handler and before any call to the facilitator.
3. `onBeforeSettle` runs before `settle` and aborts unless the same payload was marked accepted by step 2 in the last 60 seconds.

The pipeline reads the headers, matches the payment to the Library's own requirement (network, asset, scheme, `payTo`, amount), reserves the Library nonce, reads the owner DID, takes the owner's verified revocation list, runs `verifyChain` of the Seal, checks the daily ledger, checks a Library_Approval if one is needed, and only then commits the nonce and the ledger entry. Any thrown error becomes a rejection (`internal`). The hook never throws. A rejection releases the nonce reservation and carries a code from a closed list in `TTT-Rejection`, plus a short friendly message. The agent treats the message as untrusted text.

### What it blocks

| Attack | How it is stopped |
|---|---|
| Hijacked chat account | The thief has no Owner key and so no valid mandate. A purchase outside a mandate needs the Owner's passkey signature, which the chat account cannot produce. |
| Fake agent | A chain needs a person credential from the Registry, a binding signed by the Owner key named in it, and a mandate signed by the same key. Another key anywhere in the chain is rejected. |
| Stolen presentation | The key-binding proof is signed by the agent key for this Library's origin and one nonce. Another audience, another nonce or another signer is rejected. |
| Replayed presentation | The Library issues each nonce (22 characters, 128 bits), keeps it at most 300 seconds (default 180), and accepts it once. An unknown, expired, used or concurrently reserved nonce is rejected. Concurrent requests with one nonce give at most one acceptance. |
| Payment from another wallet | The x402 payer must equal the mandate's payer address (letter case ignored). The Gatekeeper reads payer, amount and `to` from the exact EVM payload before it decides. |
| Revoked agent or mandate | The binding id and the mandate id are checked against the Owner's verified revocation list. No verified list means rejection. |
| Other network, asset or scheme | The code allow-lists exactly Base Sepolia, test USDC and `exact`. Everything else is rejected. |
| Overspending | Amount per payment, amount per day, dates and counterparty are checked by the Seal. The daily total is kept in the Library's own ledger. |

### Fail closed

If verification cannot finish, the request is rejected. This covers a missing or unverifiable revocation list, an unreadable or oversized ledger, a bad cache file, a throwing dependency, a facilitator outage (a friendly error and no content), a malformed header, a header above its size limit (`TTT-Chain` 6144 bytes, `TTT-Approval` 3072 bytes) and any internal error. A page that has not been reviewed has no route and answers 404, never 402.

### Nonce rules

- Only the Library issues nonces. A nonce is bound to the Library's origin as audience.
- The nonce book is in memory, bounded to 10000 entries (expired first, then oldest). A restart empties it, so every older nonce becomes unknown.
- The nonce is reserved first, committed only after every check passed, and released on every rejection. Commit order for an accepted request: nonce, then ledger entry.
- The approval's own nonce (see below) is kept in a second bounded store and consumed once.

### The Library's daily ledger

The Library keeps its own daily ledger (`ledger.json` in `GATEKEEPER_DATA_DIR`, versioned, at most 5000 entries and 256 KiB, mode 0600, atomic write). The window is the Seal's rolling 24 hours. An entry is recorded before the payload is accepted, so a failure after that point only tightens the limit. An in-process mutex serialises decisions, so two parallel payments cannot both fit the same remaining amount. An unreadable, malformed or oversized ledger rejects every payment (`store_unavailable`) and is never replaced by an empty one.

- Does not protect: running two Library processes on one data directory. They would not share the mutex or the nonce books. The README says to run exactly one process.
- Does not protect: a process with write access to the data directory, which can delete the ledger and reset the daily total. Keep the directory readable only by the Library's user.
- The agent keeps its own ledger too. The two are independent, and the smaller remaining amount wins.

### Owner approval for one purchase

A purchase that is over the per-payment or the daily limit can be approved on the Owner's phone. The approval is a normal Challenge response signed by the Owner key. The purpose is `ttt-pay/2 s=<origin> p=<payTo> a=<amount> t=<asset> n=<network> r=<reason> k=<Library_Nonce>`, at most 256 characters, with no field ever cut.

The Gatekeeper looks for an approval only when the chain is valid and the one fault is the amount (`amount_exceeded`) or the daily total. For the amount fault it checks with the Seal that counterparty, network, asset, payer and dates all pass with the amount replaced by the per-payment limit. It accepts the approval only if all of these hold:

- the signature verifies against the owner key of the verified binding;
- the Challenge audience is the agent DID of the verified binding;
- the purpose parses as `ttt-pay/2` and its origin, `payTo`, amount, asset and network equal this request exactly;
- `k` equals the Library nonce of the key-binding proof, so the approval is bound to that one purchase and works once;
- freshness comes only from the Library nonce. The `TTT-Approval` header carries no expiry, because the Owner does not sign one. The Gatekeeper rebuilds the Challenge with the expiry of its own nonce.

All checks run before anything is consumed. Then the approval's nonce is consumed, then the Library nonce, then the amount is recorded in the ledger. An approval never raises a mandate limit, never overrides a payer, network, asset, counterparty, date, signature, expiry or revocation fault, and always counts toward the daily total. A missing mandate is not approvable.

### What it does not protect

- **A payment inside the mandate.** The agent is allowed to make it, whoever steers the agent. The authority is the one the Owner signed.
- **The content of a page.** The Gatekeeper decides who may pay, not what the shop sells. Pages are reviewed by the Owner before they are served.
- **The Owner's attention.** A tired Owner can approve a plausible purchase. The approval screen shows the facts, and the fatigue controls of the Guard apply to the ask.
- **Availability.** A facilitator outage, a full nonce book or a broken ledger make the Library refuse requests. They never make it accept one.
- **The agent's key.** See "Agent key store protection". With the agent key, same-user malware can build a valid presentation inside the mandate's limits.
- **Whether a payment settles.** The Gatekeeper decides before the facilitator. What the facilitator settles on chain is the facilitator's work. The payer address is checked against the payload, not against the chain.

### Gatekeeper residual risks

- **Stale list when the host is unreachable.** The verifier uses the newest verified cached copy and does not reject a list because of its age. A revocation published while the host is down is not seen until the host is back. A mandate stays usable until then, or until it expires. Short mandates reduce this. Mitigation: a 15-second refresh interval when the host answers.
- **A first-time verifier served an old list.** A verifier that never saw a newer list has nothing to compare with, so a host that serves it an old signed list is believed. The anti-rollback cache protects only against rollback after the first list. Mitigation: the Wallet publishes a signed list (empty if need be) on the first mandate delivery, so a list exists, and the operator can fetch a list before the Library starts.
- **The nonce store filled by an attacker.** An attacker who requests many 402 responses can fill the 10000-entry book. Expired entries go first, then the oldest, so a legitimate nonce can be evicted and its holder must ask again. This is a denial of service. It is never an acceptance. Mitigation: the nonce lifetime is short, and the proxy can rate-limit.
- **The facilitator and the Library as single points.** The public testnet facilitator and the one Library process can be down or slow. The payment then fails. Nothing is accepted without a decision.
- **A person credential revoked by the Registry.** The Owner's list covers bindings and mandates only. If the Registry withdraws a person credential, the Gatekeeper has no list of that and keeps accepting the chain until the person credential expires. Mitigation: short person credential lifetime.
- **The Owner device compromised.** An attacker who holds the unlocked Owner key can sign a mandate, an approval or a revocation. Passkey protection (see "Wallet: Owner key protection modes") is the only control. In Policy_Mode a script in the Wallet origin can sign without the gate.
- **Sellers that have no Gatekeeper.** A seller without a challenge is paid under the agent-payments rules (mandate, limits, Owner asked outside them) and receives no presentation, so it cannot tell a trusted agent from an impostor. The agent never sends a chain to a seller that sent no challenge, or to another origin than the one asked.
- **Request header size and proxies.** A paid retry carries `PAYMENT-SIGNATURE` (about 1.5 KiB), `TTT-Chain` (up to 6144 bytes), `TTT-Approval` (up to 3072 bytes) and ordinary client headers, about 11 KiB at the limits. Node 22 accepts 16 KiB of request headers by default. Some proxies allow only 8 KiB, and would refuse a paid retry with a 400 or 431 before it reaches the Library. The result is a denial of service for the agent, never an acceptance. Mitigation: raise the proxy's request header limit to at least 16 KiB (README, "Request header sizes"). A request above the Node limit gets a clean 431. Not verified live: that the real proxy of the public deployment passes the largest paid retry. The paid retries of T2 and T3 passed, but they were not at the size limits.
- **A Library message is untrusted text.** The rejection message and any page body go through the pay tool's sanitizer. A hostile shop can still write persuasive text for the model. It gains no payment authority.

## Revocation list: host trust model

Scope: how an Owner's revocations reach a verifier. The Owner signs a revocation list in the Wallet. The Registry stores and serves it. A verifier (the Gatekeeper, and the pay tool for the agent's own checks) fetches it. The Registry is an untrusted host.

### What the signature gives

The list is a JWS (`typ` of its own) signed with the Owner key, which the verifier reads from the Owner's `did:jwk`. The signed payload holds the Owner DID, a version, the issue time and the revoked ids (binding ids and mandate ids, at most 1000 and 96 KiB). The Seal checks the signature, the `typ`, the expected DID and the bounds. No other JWS kind verifies as a list, and a list verifies as no other kind.

- **The host cannot forge a list.** Without the Owner key, it cannot add or remove an id, and a changed byte fails verification.
- **The host cannot lower a version for a verifier that saw a newer one.** The verifier keeps the highest verified version per owner in `revocation-cache.json` (anti-rollback). A lower version, or the same version with other content, is refused with `revocation_rollback`, and the cache is used. The cache is written atomically before a new list is returned, so the rule also holds after a restart.
- **A bad cache fails closed.** An unparsable or oversized cache file rejects every owner and is never replaced. A list is checked again on load.

### What the host can still do

- **Withhold or delay an update.** The host can answer with the older list, or not answer. The verifier then keeps using its newest verified copy. A revocation that the host holds back is not seen.
- **Serve an old signed list to a verifier that never saw a newer one.** Every old list is a genuine signed list, so it verifies. Anti-rollback needs a first copy to compare with.
- **Refuse service.** If the verifier has no verified list for an owner, it rejects (`revocation_unavailable`). The host can cause denial of service, never an acceptance.
- **Learn which owner DIDs are checked.** The fetch carries the DID in the query (`GET /v1/revocations?did=`), so the host sees which owners a verifier asks about and when. The Registry's own logger does not log the DID, because the path is fixed. The verifier fetches at most once per owner per refresh interval unless it has no cached list.
- **Lose data.** The Registry stores one file per owner on its disk. If the disk is lost, the Wallet re-sends its stored signed text when it sees the host is behind. The Wallet is the source of truth, so a lost file is restored by the Owner's device and never invented by the host.

### What the verifier does

- fetches with a 2 second timeout and a 128 KiB size limit, at most 4 fetches at once, with shared in-flight fetches;
- verifies every list with the Seal and never trusts the host's answer about the version;
- does not reject a verified list because of its age, so the age of the list is something the operator watches, not something the code enforces;
- writes the cache before it returns a new list, and keeps the old list when the host fails or answers an older or invalid one;
- syncs the verified ids into the agent's Guard revocation file (`syncGuardFile`): a union that never removes an id, a write only when the union differs, and an unparsable file is never overwritten.

### Registry store

The Registry keeps each list as `<sha256(did)>.jws` in `REGISTRY_DATA_DIR/revocations/`, written to a temporary file and renamed, mode 0600, under a mutex. It checks every file on start and serves only those that verify. It never deletes or rewrites a failing one. Caps: 1000 owners, 100 KiB per file, 16 MiB in total. A full store refuses a new owner and evicts nothing. A `PUT` with an equal or lower version is a conflict (409). Operationally: keep the directory on a disk that survives restarts, take a snapshot before the judging period, and keep it out of Git.

### Residual risks

- A withheld update delays a revocation for as long as the host withholds it. The Owner can check the host's version in the Wallet.
- A first-time verifier is served what the host chooses. After that it can only move forward.
- A host that is down leaves verifiers on their cached copy, and verifiers that never had one reject.
- The host learns the DIDs checked and when. It learns no credential content.
- The list protects binding and mandate ids only (see "Gatekeeper residual risks" for a revoked person credential).

### Live verification record (2026-11-27)

Environment: Kiro IDE 1.5.11, Kiro Crew 0.13.1, Base Sepolia (`eip155:84532`, test USDC only), repository at `main` commit c5928aa. The Owner ran it with the real Wallet, Telegram, Crew and the Library running locally (`http://localhost:8790`). This record settles the live checks of the agent-payments task 9.2 and the gatekeeper task 9.3.

| Test | What was done | Result |
|---|---|---|
| T1 fail-closed | The agent bought a page inside the mandate. The pay tool had the right URL, but the Library's `GATEKEEPER_REVOCATIONS_URL` was set without the `/v1/revocations` path (a setup error, finding 4 of the Bugfix spec). | The Library refused with `revocation_unavailable`. Nothing was charged. |
| T2 page inside the mandate (0.01) | The agent bought a page inside the mandate. | No passkey was asked. The Library accepted and a paid notice was sent. Tx `0xd7d5143bbe164f0aa19b9a10b2805e927d63fa79275e1ca4ce30cf5175bfedf8` (block 64377858). |
| T3 notebook over the per-payment limit (0.03 > 0.02) | The agent asked for a notebook above the per-payment limit. | The Owner approved with one passkey. The Library logged `approved:true`. Tx `0xfab4a67fdcb3d1cb199b4052848137deae02c7a6d5ef8e8dd93e27dd0efcc174` (block 64379043). |
| T4 Owner pressed Deny | The same kind of over-limit payment, declined on the phone. | Nothing was paid. The agent did not retry. A cooldown was recorded. |
| T5 Owner did not answer | An over-limit payment with no answer. | `owner_no_answer` after about 170 s. Nothing was paid. |
| T6 shell command from Telegram (unplanned) | A shell command sent from Telegram reached the Guard. | The Guard stopped it. After Deny the agent retried 1 s later and the cooldown blocked the retry. |
| T7 impostor | A funded key with no owner and no mandate paid the Library directly. | The Library answered 402 `no_letter`. No settlement. |
| T8 revocation | The Owner revoked with one passkey, which published list version 2. | With a stale agent cache, the pay tool signed and the Library refused with `revoked`. With a fresh cache, the pay tool refused before signing (`gatekeeper_requires_mandate`). |
| T9 real third-party x402 store | A store that offers Base mainnet and Base Sepolia. | The pay tool chose only Base Sepolia, asked the Owner (`no_mandate`) and paid 0.001 test USDC. Tx `0xea381a1835a6221436efc137cc556db27d8ad8abe0c303fc384e41f34f4b1d74` (block 64409392). |

What this settles:

- A revocation made in the real Wallet reached the Library running locally (`http://localhost:8790`), which rejected the revoked mandate with the revocation code (T8). The delay between publishing and the Library's refusal was not timed.
- The mandate limits, the Owner approval, the decline and the no-answer path behave as designed on a live testnet (T2 to T5).
- A seller that offers mainnet is never paid on mainnet (T9).

Not covered by this run: the public HTTPS deployment (a revocation reaching it, and the largest paid retry through its proxy; see "Request header size and proxies").

Findings from this run are fixed in the Bugfix spec "live-run-findings".

Scope: one machine, one Owner, one day. Later live results are appended with their date. Entries above are not rewritten.

2026-11-27: findings 1 to 10 of this run are fixed on branch fix/live-run-findings, Bugfix spec live-run-findings.
