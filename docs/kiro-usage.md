# Kiro usage

Running log of the Kiro features used in Trick or Trust.

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Spec | `.kiro/specs/seal` | Requirements, design and tasks for the Seal, the deterministic core that issues, signs and verifies credentials. Tasks are executed one at a time from `tasks.md`. | [.kiro/specs/seal](../.kiro/specs/seal) |
| Steering | `.kiro/steering/product.md` | Product rules: actors, core flows, non-negotiable principles (deterministic identity decisions, fail closed, single-use challenges). | [product.md](../.kiro/steering/product.md) |
| Steering | `.kiro/steering/tech.md` | Tech stack rules: TypeScript strict, SD-JWT VC, OID4VCI/OID4VP, no custom crypto, Vitest and fast-check. | [tech.md](../.kiro/steering/tech.md) |
| Steering | `.kiro/steering/structure.md` | Monorepo layout and conventions: one spec per package, tests next to code, shared types in the Seal. | [structure.md](../.kiro/steering/structure.md) |

## Seal

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Property-based testing | `packages/seal/src/*.property.test.ts` | The Seal's security rules are written as fast-check properties (23 in the design): wrong signer always rejected, expired or revoked credentials always rejected, reused nonce always rejected, limits never exceeded, fixed failure precedence. Each runs 100 times and is tagged with its property number and requirements. | [packages/seal/src](../packages/seal/src) |
| Spec-driven tasks | `.kiro/specs/seal/tasks.md` | Each task, including its property tests, was executed one at a time and traced to requirements. | [tasks.md](../.kiro/specs/seal/tasks.md) |
| Test support | `packages/seal/src/testing` | Shared arbitraries, fake clock and spy nonce stores used by the property tests. | [testing](../packages/seal/src/testing) |
| Public API docs | `packages/seal/README.md` | Lists every exported function, its inputs, return type, failure reasons and the atomic `NonceStore` contract. | [README.md](../packages/seal/README.md) |

No hooks or MCP servers were used while building the Seal. The steering files listed above guided its design.

## Seal browser compatibility (bugfix spec)
| Feature | Artifact | Description | Link |
|---|---|---|---|
| Bugfix spec | `.kiro/specs/seal-browser-compat` | The Seal imported `node:crypto` and used `Buffer`, so the Wallet PWA could not bundle or run it. The bugfix spec (bugfix, design, tasks) replaced both with WebCrypto and jose `base64url` behind one internal module, `platform.ts`. | [seal-browser-compat](../.kiro/specs/seal-browser-compat) |
| Bug condition tests | `packages/seal/src/browser-bundle.test.ts`, `buffer-less.property.test.ts`, `node-free-flow.test.ts` | Written first and run on the unfixed code to show the bug: a rolldown browser bundle of `index.ts`, verification with `Buffer` stubbed away, and a full flow with `node:crypto` mocked to throw. | [src](../packages/seal/src) |
| Property-based preservation test | `packages/seal/src/platform.property.test.ts` and the preservation tests from task 2 | fast-check properties check that the new SHA-256 and ES256 match `node:crypto` (P1363), that a flipped signature bit never verifies, and that Node.js 22 results and failure reasons did not change. | [src](../packages/seal/src) |
| Architecture test | `packages/seal/src/architecture.test.ts` | Fails and names the file on any `node:*` import or `Buffer` use, and allows `subtle` and `getRandomValues` only in `platform.ts`. | [architecture.test.ts](../packages/seal/src/architecture.test.ts) |

## Registry

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Spec | `.kiro/specs/registry` | Requirements, design and tasks for the Registry, the Hono service that signs in a person with GitHub and issues a person credential over OID4VCI (pre-authorized code, token, nonce and credential endpoints). Tasks were executed one at a time from `tasks.md`, each traced to requirements. | [registry](../.kiro/specs/registry) |
| Requirements | `.kiro/specs/registry/requirements.md` | Acceptance criteria for configuration, sign-in, offers, metadata, token, nonce and credential endpoints, error shapes, the Halloween pages and offline testing. | [requirements.md](../.kiro/specs/registry/requirements.md) |
| Design | `.kiro/specs/registry/design.md` | Architecture, interfaces, the single-use stores and the 22 correctness properties derived from the requirements. | [design.md](../.kiro/specs/registry/design.md) |
| Tasks | `.kiro/specs/registry/tasks.md` | Bottom-up plan: scaffolding, pure logic, Hono app and routes, server entry point, cross-cutting tests, end-to-end test, docs. Property tests are sub-tasks next to the code they test. | [tasks.md](../.kiro/specs/registry/tasks.md) |
| Property-based testing | `apps/registry/src/*.property.test.ts` | The security rules are fast-check properties, at least 100 runs each, tagged `Feature: registry, Property N: <title>` with their requirements. They run offline with fake clocks and a stubbed GitHub client. | [apps/registry/src](../apps/registry/src) |
| End-to-end test | `apps/registry/src/e2e.test.ts` | Sign-in, offer link, token, nonce and credential, then verification with the Seal against the Registry DID. | [e2e.test.ts](../apps/registry/src/e2e.test.ts) |
| Steering | `.kiro/steering/*.md` | `product.md`, `tech.md` and `structure.md` shaped the Registry: fail closed, single-use time-limited challenges, no custom crypto (Seal and `jose` only), tests next to code. | [steering](../.kiro/steering) |

### Registry properties (fast-check)

1. Configuration failures name only the variable.
2. Verified name derivation (display name, else login, else failure).
3. OAuth state is single-use, session-bound and time-limited.
4. Offer link round trip.
5. Reissued offers invalidate the previous code.
6. Metadata derives from the base URL and never leaks private keys.
7. A pre-authorized code is accepted at most once, including concurrent redemption.
8. Entries expire exactly at their lifetime.
9. Token endpoint rejects malformed requests with the right OAuth error.
10. A proof signed by a foreign key is rejected.
11. Malformed proof headers and keys are rejected.
12. Proof claims (`aud`, `iat`) are checked.
13. Reused, expired and unissued nonces are rejected.
14. A fresh nonce from either source is accepted exactly once.
15. Nonce endpoint responses are fresh, unauthenticated and uncacheable.
16. Nonce endpoint limits fail closed (429 over the rate limit, 503 when the store is full or fails).
17. Credential subject, name and expiry are correct.
18. Invalid or consumed access tokens are rejected.
19. Every failure is a JSON error with no credential.
20. Store capacity is bounded.
21. HTML output is escaped.
22. Secrets never appear in responses or logs.

No hooks (`.kiro/hooks` is empty) or MCP servers were used while building the Registry.

## seal-signer-callback

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Spec (feature) | `.kiro/specs/seal-signer-callback` | Seal signing functions (`issueBinding`, `issueMandate`, `issuePersonCredential`, `signChallenge`, `createPresentation`) accept a `Signer` (`{ publicJwk, sign(data) }`) instead of a `PrivateJwk`, so non-extractable WebCrypto keys can sign without exposing the private key. Adds `signProofJwt` for the OID4VCI `openid4vci-proof+jwt`. Backward compatible: `PrivateJwk` callers, failure reasons and the 244 existing tests stay unchanged. | [seal-signer-callback](../.kiro/specs/seal-signer-callback) |
| Dependency | `.kiro/specs/wallet` (Requirement 4) | The Wallet spec depends on this spec: the Wallet signs with a non-extractable WebCrypto `CryptoKey` that cannot be exported to a JWK. Build order: this spec first, then the Wallet. | [wallet](../.kiro/specs/wallet) |
| Property-based testing | `packages/seal/src/*.property.test.ts`, `apps/registry/src/proof.signer.property.test.ts` | fast-check property tests cover the Signer rules: signer output verifies like `PrivateJwk` output, a signer with a different key is always rejected, malformed or throwing signers are always rejected, `sign` receives only the signing input, and the Registry accepts every Proof JWT the Seal produces. | [packages/seal/src](../packages/seal/src) |

The Wallet is the second consumer of this spec: it builds a `Signer` over its non-extractable WebCrypto Owner key and passes it to `issueBinding`, `issueMandate`, `signChallenge` and `signProofJwt`. Each Signer call needs a fresh single-use grant from the passkey gate, and the Wallet never holds a `PrivateJwk`.

## Wallet

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Spec | `.kiro/specs/wallet` | Requirements, design and tasks for the Wallet PWA: passkey-protected Owner key, OID4VCI issuance, binding, mandate, challenge approval and revocation. Tasks were executed one at a time from `tasks.md`, each traced to requirements. | [wallet](../.kiro/specs/wallet) |
| Spec dependency | `.kiro/specs/seal-signer-callback` | The Wallet uses the Seal `Signer` callback (Requirement 4) so the Owner key never leaves WebCrypto. | [seal-signer-callback](../.kiro/specs/seal-signer-callback) |
| Steering | `.kiro/steering/product.md`, `tech.md`, `structure.md` | Fail closed, single-use time-limited challenges, no custom crypto, `@simplewebauthn/*` for passkeys, `apps/wallet` depends on the Seal and never the reverse. | [steering](../.kiro/steering) |
| Property-based testing | `apps/wallet/src/**/*.property.test.ts` | The 14 properties in the design are fast-check tests (100 runs or more): non-extractable key, Proof JWT shape and wrong-key rejection, one fresh grant per signature, fail-closed signing, revocation list round trip, offer parsing, expired or used challenges never signed, binding at most 30 days, mandate never outliving `notAfter`, host allow-list, single-use codes and nonces, PRF-wrapped key binding, Assertion_Check. | [apps/wallet/src](../apps/wallet/src) |
| Hooks | `.kiro/hooks` | No hooks were used while building the Wallet. The Guard hooks belong to the `guard` package. | [hooks](../.kiro/hooks) |
| MCP | none | No MCP servers were used while building the Wallet. | |

Threat model notes for the Wallet (Policy_Mode and PRF_Mode) are in [threat-model.md](threat-model.md).

## Guard (guard and relay)

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Spec | `.kiro/specs/guard` | One combined spec covers the Guard package (`packages/guard`), the Relay service (`apps/relay`) and the Wallet change that posts approvals to the Relay. Requirements, design and tasks were written first, and tasks were executed one at a time from `tasks.md`, each traced to requirements. | [guard](../.kiro/specs/guard) |
| Hooks | `PreToolUse` Guard hooks: `packages/guard/hooks/ide.json`, `cli-v3.json`, `cli-agent-snippet.json` | The Guard runs as a `PreToolUse` hook (`ttt-guard`) in Kiro IDE and Kiro CLI. It intercepts sensitive tool calls, asks the Seal for the Owner's signed approval through the Relay and exits with a block code on denial or timeout (fail closed). The hook timeout is 300 s and the Guard exits within 290 s. | [hooks](../packages/guard/hooks) |
| Hooks | Crew Hooks-page hooks: `packages/guard/hooks/crew-hooks.json` | A Crew_Hooks_File template with one `PreToolUse` hook for each Crew canonical tool id, using `--assume-sensitive`, imported through the Kiro Crew Hooks page. It is not delivered through `agent.kiro_hooks` or Agent_Spec hooks, because a crash or timeout there lets the tool run. | [hooks](../packages/guard/hooks) |
| Steering | `.kiro/steering/product.md`, `tech.md`, `structure.md` | The three rule files shaped the Guard: deterministic identity decisions with no LLM on the verification path, fail closed, single-use time-limited challenges, no custom crypto (Seal only), `packages/guard` depends on the Seal and never the reverse, tests next to code. | [steering](../.kiro/steering) |
| Crew | `packages/guard/hooks/crew-hooks.json`, `packages/guard/agents/trick-or-trust.json` and the Crew bot | The hook config gates every permission request that reaches the Crew permission gate, including Telegram and WhatsApp turns. The Agent_Spec `trick-or-trust` pre-approves only read tools (`fs_read`, `grep`, `glob`) and an MCP server without `autoApprove`, so sensitive calls reach the gate. The Crew bot runs with that spec. Coverage limits are in [threat-model.md](threat-model.md). | [agents](../packages/guard/agents) |
| Property-based testing | `packages/guard/src/**/*.property.test.ts`, `apps/relay/src/**/*.property.test.ts` | The 54 correctness properties in the design are fast-check tests, at least 100 runs each, tagged with their property number and requirements. They cover the Guard decision rules (wrong signer, reused or expired challenge, mismatched action always denied), the Relay as an untrusted transport, and fail-closed behavior on every error or timeout. | [packages/guard/src](../packages/guard/src) |

No MCP servers were used while building the Guard. The `.kiro/hooks` folder stays empty: the Guard hooks are shipped as configs in `packages/guard/hooks` for the user's own Kiro, not enabled on this repository.

## Guard approval fatigue (bugfix spec)

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Bugfix spec | `.kiro/specs/guard-approval-fatigue-fix` | Bug condition methodology with three documents: `bugfix.md` (current, expected and unchanged behavior), `design.md` (root cause, formal bug condition, 15 correctness properties, fix plan) and `tasks.md` (exploration tests first, preservation tests second, then the fix). The bug: the Guard kept no state between runs, so a compromised or prompt-injected agent could repeat a denied sensitive call, or send small variations of it, until the Owner approved out of tiredness. An explicit Deny in the Wallet also never reached the Guard. | [guard-approval-fatigue-fix](../.kiro/specs/guard-approval-fatigue-fix) |
| Property-based testing (exploration) | `packages/guard/src/guard.cooldown.property.test.ts`, `guard.burst.property.test.ts`, `guard.decline.property.test.ts`, `apps/wallet/src/flows/challenge.decline.property.test.ts` | fast-check tests written before the fix and run on the unfixed code, where they failed and showed the bug: a retry at 285 s created a second challenge and a second Owner message, deny reasons said "Ask again", whitespace variations after three denials still notified the Owner, and Deny sent nothing to the Relay. They use the e2e harness with the real Relay, the Seal and a virtual clock. They pass after the fix. | [packages/guard/src](../packages/guard/src) |
| Property-based testing (preservation) | `packages/guard/src/guard.preservation.property.test.ts`, `config/config-preservation.property.test.ts`, `apps/wallet/src/flows/challenge.preservation.property.test.ts`, `packages/seal/src/challenge-approval.preservation.property.test.ts` | Written before the fix, observation first, and passing on the unfixed code: first calls, different actions, approvals (exit 0), failures (exit 2), non-sensitive calls, existing config variables, the approval JWS format and the local Deny state stay the same. | [packages/guard/src](../packages/guard/src) |
| Hooks (Guard change) | `PreToolUse` Guard hook, `packages/guard/src/guard.ts` | The hook script now checks a hash-only denial record (`retry-denials.json`) before it contacts the Owner. An identical denied call inside the cooldown (`TTT_GUARD_RETRY_COOLDOWN`, default 600 s) gets `retry_cooldown`, and a burst of denials (`TTT_GUARD_DENIAL_BURST`, default 3) gets `owner_paused`. Both exit 2 with no Relay call and no Owner notification. A valid signed decline ends the wait with `owner_declined`. Deny reasons now say "Do not retry on your own". Crew `hooks.json` and the hook timeout did not change. | [packages/guard](../packages/guard) |
| Cross-package change | `packages/seal/src/challenge.ts`, `apps/wallet/src/flows/challenge.ts` | The structure rule says one spec per package. This bugfix spec crosses it on purpose, because Deny can only reach the Guard through a signed message. The Seal gets an additive decline API (`CHALLENGE_DECLINE_JWS_TYP`, `signChallengeDecline`, `verifyChallengeDecline`) with its own `typ` and a `decision` claim, so a decline never verifies as an approval. The Wallet `denyChallenge` signs and delivers it. The approval path and the Relay are unchanged. | [seal](../packages/seal/src), [wallet](../apps/wallet/src/flows) |

The threat model entry for approval fatigue is in [threat-model.md](threat-model.md).

## Wallet approval flow UX

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Spec (feature) | `.kiro/specs/wallet-approval-flow-ux` | Requirements, design and tasks for a clearer Owner flow, written after a real end-to-end run (Registry, Wallet with a PRF passkey, Relay, Guard, Kiro Crew over Telegram) showed confusing screens and a command that could hide its dangerous part. It adds a dedicated Guard approval screen with direct Approve and Deny, a clear final state, a friendly message for an expired or answered link, a head-and-tail view of long commands, visible hidden characters, an acknowledgement checkbox, a one-line binding text, a "Bind a new agent" button and a clearer Identity screen. Tasks were executed one at a time from `tasks.md`, each traced to requirements. | [wallet-approval-flow-ux](../.kiro/specs/wallet-approval-flow-ux) |
| Cross-package change | `packages/guard`, `packages/guard/src/wire`, `apps/wallet` | The structure rule says one spec per package. This spec crosses it on purpose, because the Guard builds the Purpose, the Wallet shows it, and both must agree on what "shortened" and "hidden characters" mean. The shared pure `inspectPurpose` lives in the browser-safe `@trick-or-trust/guard/wire` module, the only part of the Guard the Wallet imports. The Seal, the Challenge shape and the Relay protocol are unchanged. | [guard](../packages/guard), [wallet](../apps/wallet) |
| Steering | `.kiro/steering/product.md`, `tech.md`, `structure.md` | Fail closed, deterministic identity decisions, no custom crypto, tests next to code, and the rule that the Wallet imports only the Guard wire module. | [steering](../.kiro/steering) |
| Property-based testing | `packages/guard/src/**/*.property.test.ts`, `apps/wallet/src/**/*.property.test.ts` | The correctness properties in the design are fast-check tests, at least 100 runs each, tagged with their property number and requirements. They cover: `buildPurpose` always returns 1 to 256 units with no control or hidden character; a short Purpose comes back complete; a long one keeps its start, the marker and an end of at least 64 units, with no lone surrogate or split escape at a cut; the inspector is exact and total for any string; the Telegram text carries the Purpose verbatim; the binding text is one line and round-trips; Relay statuses map to the right error code; Approve is disabled until the acknowledgement for a flagged Purpose and Deny stays enabled; a plain Purpose shows no checkbox; each Challenge starts unticked; an expired Challenge is never decidable; a Challenge is decided at most once; Retry is shown only for a transient failure before expiry; the agent fingerprint comes from the DID in the binding text. | [packages/guard/src](../packages/guard/src), [apps/wallet/src](../apps/wallet/src) |
| Hooks and MCP | none | No hooks or MCP servers were used while building this feature. The Guard `PreToolUse` hooks are unchanged. | |

Threat model notes for this spec (Trojan Source and hidden-tail risks) are in [threat-model.md](threat-model.md).

## Agent key store protection

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Spec (feature) | `.kiro/specs/agent-key-store-protection` | Requirements, design and tasks for protecting the agent's private key at rest, in `packages/guard`. A live run showed that the agent could read its own key store with the Crew file tools. The spec closes this in four layers: a restricted Windows ACL on the store (`icacls`), DPAPI encryption of the key (`CurrentUser` scope, key file V2), a Guard path check that denies `fs_read`, `grep` and `glob` calls reaching the store, and a mention check that denies shell and write calls naming the store path. Binding, approval flow, Relay, Wallet and decisions for calls that do not name the store are unchanged. Tasks were executed one at a time from `tasks.md`, each traced to requirements. | [agent-key-store-protection](../.kiro/specs/agent-key-store-protection) |
| Hooks | Six Crew `PreToolUse` hooks: `packages/guard/hooks/crew-hooks.json` | The Hooks-page template now has six hooks. The three existing ones (`execute_bash`, `fs_write` and `*trick-or-trust*`) use `--assume-sensitive`. The three new ones, `trick-or-trust-guard-read`, `-grep` and `-glob`, use `--check-paths=<fs_read\|grep\|glob>` with timeout 300. In check mode the Guard resolves every string in the tool input against the store and exits 2 when it lands inside (`key_store_off_limits`), without a challenge, Relay call or Owner message. `fs_read`, `grep` and `glob` are removed from `allowedTools` in `packages/guard/agents/trick-or-trust.json`, because a pre-approved tool never reaches the gateway and a hook cannot stop it. The hook checker (`hooks-check/validate.ts`) now requires six hooks, ties each `--check-paths` flag to its matcher and reports a protected tool found in `allowedTools`. | [hooks](../packages/guard/hooks), [agents](../packages/guard/agents) |
| Property-based testing | `packages/guard/src/**/*.property.test.ts` | The design lists 21 correctness properties, each a fast-check test with at least 100 runs, tagged `Feature: agent-key-store-protection, Property N: <title>` and linked to requirements. They cover: key file round trip and malformed files; ACL command shape (SIDs, argument arrays, inheritance removal), ACL verdict, protection level and Store_In_Workspace; DPAPI data only on stdin and fixed-code failures; `protect` keeps the identity, leaves no plaintext and is idempotent; unreadable V2 keys always deny without leaks; no platform tool runs off Windows; every spelling of a store path (case, `..`, separators, `\\?\`, `~`, `%USERPROFILE%`, symlinks, junctions, 8.3 names) is inside, siblings stay outside, resolution errors fail closed; glob reach; path check and mention check decisions; denials with no side effects and no logged text; unchanged decisions for other calls; the hook checker rules. Pure logic lives in `core/`, and the real ACL and DPAPI effects are covered by an opt-in Windows smoke test (`TTT_WINDOWS_SMOKE=1`). | [packages/guard/src](../packages/guard/src) |
| Check of the Crew docs | `.kiro/specs/agent-key-store-protection/requirements.md` ("Crew documentation findings") | Before designing, the Crew docs installed on the machine (`agent-spec-fields.md`, `steering-and-hooks.md`, `tool-approvals.md`) were read. Findings that shaped the design: only `PreToolUse` exit codes decide anything, and only where the gateway approves the call; the matcher accepts an exact name, `prefix*`, `*suffix`, `*contains*` or `*`; `deniedPaths` applies only on kiro-cli and KAS and is not relied upon; Hooks-page hooks are a separate mechanism from Agent_Spec hooks. | [requirements.md](../.kiro/specs/agent-key-store-protection/requirements.md) |
| Live check against Kiro Crew 0.13.0 | `docs/threat-model.md` (Live_Verification_Record, 2026-11-23) | Probe hooks on `fs_read`, `grep` and `glob` ran on Windows 11 with the default agent. `fs_read` reaches the gate, gets an absolute backslash `path`, and exit 2 blocks it. `grep` has no path field and searches only the Crew workspace. `glob` was not observed. The hook input carries display names ("Read File", "Grep Search") while the matcher uses `fs_read` and `grep`. A pre-approved tool bypassing the gate and `deniedPaths` were not tested live. | [threat-model.md](threat-model.md) |
| Steering | `.kiro/steering/product.md`, `tech.md`, `structure.md` | Fail closed, deterministic decisions with no LLM, no custom crypto (DPAPI through the OS, no new dependency), pure functions with side effects at the edges, tests next to code, and no change under `apps/relay`, `apps/wallet` or `packages/seal`. | [steering](../.kiro/steering) |
| MCP | none | No MCP servers were used while building this feature. | |

The residual risks (same-user malware, the shell as a separate path, the `grep` workspace limit) are in [threat-model.md](threat-model.md).

## Doctor command (`pnpm ttt-doctor`)

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Spec (feature) | `.kiro/specs/doctor-command` | Requirements, design and tasks for a read-only diagnostic command, run as `pnpm ttt-doctor` (root script `ttt-doctor`, code in `tools/doctor`). It checks the local setup of the Owner's agent: tools (Node), Wallet DID, Guard settings and key files, the Crew gateway, the Guard log and the Crew hooks, then prints a report and sets the exit code. Tasks were executed one at a time from `tasks.md`, each traced to requirements. | [doctor-command](../.kiro/specs/doctor-command) |
| Guard hook family verified | Six Crew `PreToolUse` hooks: `packages/guard/hooks/crew-hooks.json` | The Doctor checks that the Crew hooks are installed and valid: `Trick or Trust Guard: shell` (`execute_bash`), `file writes` (`fs_write`), `Trick or Trust MCP tools` (`*trick-or-trust*`), `fs_read`, `grep` and `glob`. Hook checks are covered by `hooks.valid.property.test.ts` (the shipped config passes) and `hooks.mutations.property.test.ts` (removing or altering a hook is reported). | [hooks](../packages/guard/hooks) |
| Property-based testing: no secret printed | `tools/doctor/src/leak.secret.property.test.ts`, `leak.argv.property.test.ts` | fast-check tests that generate secret values (private JWK fields, keys, tokens) in the files and environment the Doctor reads, and assert that no report line, error message or exit path prints them. `leak.argv.property.test.ts` covers command-line arguments. Related: `formats.jwk.property.test.ts`, `report.property.test.ts`, `scan.*.property.test.ts`. | [tools/doctor/src](../tools/doctor/src) |
| Property-based testing: fail closed | `tools/doctor/src/runner.exit.property.test.ts`, `runner.isolation.property.test.ts` | The exit code is non-zero whenever any check fails, errors or cannot complete, and a check that throws is reported as a failure and does not stop the other checks. Related: `crew-gateway.*.property.test.ts`, `agent-status.*.property.test.ts`, `guard-log.property.test.ts`, `args.property.test.ts`. | [tools/doctor/src](../tools/doctor/src) |
| Steering | `.kiro/steering/product.md`, `tech.md`, `structure.md` | Fail closed, deterministic checks with no LLM, no secrets in output, tests next to code, and `pnpm` scripts only. | [steering](../.kiro/steering) |
| MCP | none | No MCP servers were used while building this feature. | |

## Guard retry, key and bind fixes (bugfix spec)

Spec: [guard-retry-key-bind-fixes](../.kiro/specs/guard-retry-key-bind-fixes). This bugfix spec fixes the unstable retry-cooldown hash, `bind` with a protected key, the fingerprint in `--owner` and the doctor 7-day binding warning. It used bug condition exploration tests (written first, failing on the old code), preservation property tests, property-based tests for each fix (fast-check) and the caller audit below.

### Key reader audit (H33)

Every non-test call to `readAgentIdentity`, `readKeyFile` or `createDpapi` in `packages/guard/src` and `tools/doctor/src`. `ttt-agent bind` omitted the Dpapi; it now uses the shared helper `resolveAgentDpapi` in `packages/guard/src/agent-cli/dpapi-wiring.ts`.

| Caller | Call | v2 file possible | Dpapi passed | Result |
|---|---|---|---|---|
| `agent-cli/bind.ts` | `readAgentIdentity` | yes (after `protect`) | no (defect) | Fixed: `resolveAgentDpapi(deps, options.dpapi)`; `missing`, `undecryptable` and `unreadable` map to distinct messages |
| `agent-cli/status.ts` | `readAgentIdentity` | yes | yes | Inline expression replaced by `resolveAgentDpapi` (same behavior) |
| `agent-cli/status.ts` (`reportProtection`) | `readKeyFile` | yes | not needed | Only checks the file version; no change |
| `binding.ts` (Guard binding check) | `readAgentIdentity` | yes | yes (`input.dpapi`, built in `guard.ts` `dpapiOf` from `createDpapi`) | No change; any non-ok result still denies with `key_store_unreadable` |
| `agent-cli/init.ts` (`existingDid`) | `readKeyFile`, then `readAgentIdentity` without Dpapi | v2 is handled by `readKeyFile` first | not needed | The Dpapi-less `readAgentIdentity` only runs for v1; allow-listed |
| `agent-cli/init.ts` (create) | `createDpapi` | no (writes the key) | builds it | No change |
| `agent-cli/protect.ts` | `createDpapi` (parses the file itself) | yes | builds it | No change |
| `guard.ts` / `bin/guard.ts` | `createDpapi` | n/a | builds it | No change |
| `tools/doctor/src/agent-status.ts` | no direct key read; calls `runStatus` with `createProcessRunner()` | yes | yes, through `runStatus` and `resolveAgentDpapi` | No change; confirmed a runner is passed |

`agent-cli/index.ts` passes the same `deps` (with `runner` and `proc`) to `runBind`, so no change was needed there.

## Agent payments

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Spec (feature) | `.kiro/specs/agent-payments` | Requirements, design and tasks for letting the owner's agent pay x402 URLs on Base Sepolia within a mandate the Owner signs in the Wallet. It adds payment limits to the Seal, an MCP server and CLI (`packages/pay`), a payment mandate screen in the Wallet and a Telegram notice. It was written requirements-first, then design, then tasks, and tasks run one at a time, each traced to requirements. | [agent-payments](../.kiro/specs/agent-payments) |
| Spec pattern: BLOCKED Gate P | `.kiro/specs/agent-payments/tasks.md` | Tasks that depend on facts only a live Crew and IDE can show were marked BLOCKED by "Gate P" and not started until the Owner recorded the probe. The work that does not depend on the probe ran first. After the probe, the dependent text was finalized and the "to confirm" marks were removed. | [tasks.md](../.kiro/specs/agent-payments/tasks.md) |
| Live probe tool | `tools/mcp-probe` | A private MCP server (not shipped) with probe tools and a template of probe hooks, plus `PROBE.md` with the steps. It was run on 2026-11-26 in Kiro Crew 0.13.1 and Kiro IDE 1.5.11. The results are in the design and in [threat-model.md](threat-model.md). | [mcp-probe](../tools/mcp-probe) |
| Steering | `.kiro/steering/tech.md`, `product.md` | The testnet rule (only `eip155:84532` and its test USDC, never mainnet, amounts as integers, limits checked before signing, the agent key in the protected store) and the theme rules (friendly lab tone, no occult wording, no Kiro ghost, no monster look) shaped the code, the Wallet copy and the docs. | [steering](../.kiro/steering) |
| Hooks | six Crew `PreToolUse` hooks: `packages/guard/hooks/crew-hooks.json` | The design was settled by the probe. `ttt-pay` was chosen as the server name because Crew matchers are globs against the tool title `@<server>/<tool>` and have no negation, so no Guard matcher matches `@ttt-pay/pay_x402`. The six Guard hooks are unchanged. The hook checker (`hooks-check/validate.ts`) has a new rule: a server that runs the pay server must have a tool title that none of the six matchers matches, using the glob semantics the probe measured. The probe also showed that hooks fire on Telegram turns for MCP tools and that the Guard denies in every Crew approval mode, including YOLO. | [hooks](../packages/guard/hooks) |
| MCP | `packages/pay`, server `ttt-pay` | The first MCP server of the project. Its tool pays an x402 URL and enforces the mandate limits in the tool itself, asking the Owner through the Seal for anything outside them. It is registered in the Agent_Spec and in `~/.kiro/settings/mcp.json`, which both Kiro IDE and Crew read. It is built so that it can later be packaged as a Kiro Power. The probe measured a tool timeout of at least 305 s in both, so the tool defaults to 305 s and waits for the Owner up to 290 s, with no `pending` fallback. | [packages/pay](../packages/pay) |
| Crew | `packages/guard/agents/trick-or-trust.json` and the Crew bot | The Agent_Spec gets the `ttt-pay` server without `autoApprove`, and `allowedTools` stays empty. The bot pays through the tool and the Owner gets a Telegram notice after each payment inside a mandate. | [agents](../packages/guard/agents) |
| Property-based testing | `packages/seal/src/*.property.test.ts`, `packages/pay/src/**/*.property.test.ts`, `apps/wallet/src/**/*.property.test.ts`, `packages/guard/src/**/*.property.test.ts` | The 28 correctness properties in the design are fast-check tests, at least 100 runs each, tagged `Feature: agent-payments, Property N`. They are listed below. | [packages/pay/src](../packages/pay/src) |
| Docs tests | `packages/guard/src/docs.test.ts` | Checks that the threat-model section "Agent payments" and this entry exist. | [docs.test.ts](../packages/guard/src/docs.test.ts) |

### Agent payments properties (fast-check)

1. A payment above the per-payment limit is always rejected, and one at or below it is accepted.
2. The daily limit is exact: spent plus new passes only when it is at most the daily maximum.
3. Any network other than Base Sepolia and any asset other than its test USDC is always rejected.
4. Any payer other than the mandate's payer address is always rejected.
5. A payment outside the mandate's dates is always rejected.
6. Another counterparty, an expired mandate and a revoked mandate are always rejected.
7. The decision functions never throw and never accept a malformed request.
8. Issuing then verifying a payment mandate returns the same limits, and amount formatting round-trips.
9. A payment mandate never carries a duration, and another mandate never carries a payment field.
10. Mandates and requests that are not payments behave exactly as before the change.
11. The canonical origin is stable, and a counterparty is valid only in canonical form.
12. The rolling 24-hour sum matches a reference, counts future entries and ignores other mandates.
13. The payment decision allows only with a verified mandate and every check passing, and never allows above a limit.
14. Mandate selection is deterministic: latest issue time, then smallest id.
15. Under any interleaving of concurrent payments, the daily total never passes the maximum, and a failed write denies.
16. A damaged ledger, mandate store or revocation file always denies and is never reset.
17. One approval authorizes one signing, and limits never change after it.
18. The approval text comes from the payment facts only, round-trips, and is never cut.
19. The owner flow gives the same verdict as the Guard for any answer, including the cooldown and pause.
20. No output contains the Pay_Key in any common encoding.
21. A seller's body is always bounded, marked as untrusted and free of hidden characters.
22. URL validation accepts only the allowed forms.
23. The hook checker rejects any server name that a Guard matcher matches and accepts `ttt-pay`.
24. The Wallet signs a payment mandate only when every field is confirmed.
25. A failed mandate delivery leaves no stored mandate.
26. The Guard log format is unchanged.
27. The paid notice depends only on the five verified facts and contains no seller or agent text.
28. A failed notice never changes the payment, the ledger or the result, and exactly one log entry is written.

The threat model entry for agent payments, with the dated live probe record, is in [threat-model.md](threat-model.md).

## Gatekeeper (the Lab Library)

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Spec (feature) | `.kiro/specs/gatekeeper` | Requirements (22), design (24 correctness properties) and tasks for the shop side: the Lab Library (`apps/gatekeeper`, a demo x402 shop) and its Gatekeeper, the owner-signed revocation list (Seal, `packages/revocation`, Registry, Wallet), person presentation delivery and the agent's answer to a Gatekeeper in `packages/pay`. It was written requirements-first, then design, then tasks. Tasks ran one at a time, each traced to requirements, in dependency waves (Seal, revocation package, Guard and Registry, then the Wallet, the Library and the pay tool). Task 1 wrote differential and preservation baselines on the unchanged code before any change. Tasks 7.4 and 9.3 are marked OWNER ACTION and Kiro does not run them: the Owner reviews every page of the Library and runs the live check with the real Wallet and Crew. | [gatekeeper](../.kiro/specs/gatekeeper) |
| Cross-package spec | `packages/seal`, `packages/revocation`, `apps/registry`, `apps/wallet`, `apps/gatekeeper`, `packages/pay`, `packages/guard` | The structure rule says one spec per package. This spec crosses it on purpose, because the owner's revocation list, the presentation and the shop check must agree. The changes are additive: new Seal modules (`revocation-signed`, `purpose-v2`, `verifyChainParts`), new Registry routes, a Wallet publish flow, and two small Guard changes (`askOwner` returns its evidence, and `person.json` and `revocation-cache.json` join the protected store files). `apps/relay` and `packages/guard/hooks/crew-hooks.json` do not change. | [packages](../packages), [apps](../apps) |
| Steering updates | `.kiro/steering/product.md`, `structure.md`, `tech.md` | Updated before the tasks started, and checked by a test (`packages/pay/src/steering.test.ts`). `product.md` flow 4 says the HTTP presentation is modelled on SD-JWT VC and aligned with the OID4VP verifier-challenge idea, never "compliant", and puts the agent verifying the shop's credential and OID4VP endpoints out of scope. `structure.md` describes the Gatekeeper as sitting in front of the Lab Library, with the presentation over HTTP, and has the new `revocation/` line. `tech.md` no longer lists OID4VP as a protocol we implement. | [steering](../.kiro/steering) |
| Library discovery: `onBeforeVerify` | `.kiro/specs/gatekeeper/requirements.md` (Requirement 6), `design.md` (hook table) | Before writing requirements, the pinned `@x402/core` 2.31.0 was read to find where a resource server can refuse a payment before anything is settled. The finding: `x402ResourceServer.onBeforeVerify` runs before the facilitator's `verify`, receives the payment payload and the matched requirements, and gets the request headers and path in `transportContext.request`. Returning `{ abort: true, reason }` (or throwing) makes `verifyPayment` answer `isValid: false`, and the HTTP transport then answers 402 before the route handler runs. So `onBeforeVerify` is the gate and a rejected agent never reaches `verify` or `settle`. `onBeforeSettle` is a second gate that aborts any payload the first hook did not accept. `onProtectedRequest` cannot see the payer, so it is not used. The x402 extension echo rules led to the `TTT-Challenge`, `TTT-Chain` and `TTT-Approval` headers instead of a 402 extension. | [design.md](../.kiro/specs/gatekeeper/design.md) |
| MCP tool change | `packages/pay`, server `ttt-pay` | The existing `ttt-pay` MCP server (`pay_x402`) now answers a Gatekeeper. A 402 with a `TTT-Challenge` header switches the tool to Gatekeeper mode. It checks the challenge audience and expiry, loads the verified revocation list and the stored person presentation, applies the mandate limits, asks the Owner through the Seal only for `over_payment_limit` and `over_daily_limit` (with the new `ttt-pay/2` purpose bound to the Library nonce), and sends `TTT-Chain` and `TTT-Approval` with the paid retry to that origin only. New fixed error codes such as `challenge_audience`, `person_missing`, `revocation_unavailable`, `gatekeeper_requires_mandate` and `gatekeeper_rejected` tell the agent not to retry on its own. New CLI commands: `ttt-pay revocations sync`, and `ttt-pay mandate receive` accepts an envelope with the person presentation. A seller without a challenge behaves exactly as before, which a fixture baseline from task 1.1 pins. The tool name, server name and the six Guard matchers are unchanged, so no Guard matcher matches `@ttt-pay/pay_x402`. | [packages/pay](../packages/pay) |
| Hooks | `PreToolUse` Guard hooks, `packages/guard/hooks/crew-hooks.json` | No new Kiro or Crew hook was added and the six Crew hooks are unchanged. The Guard still gates sensitive tool calls. The two Guard changes are additive: `askOwner` returns `evidence: { challenge, jws }` on approval, which the pay tool uses for `TTT-Approval` while the Guard ignores it, and the key store path check and mention check now also protect `person.json` and `revocation-cache.json`. The `onBeforeVerify` and `onBeforeSettle` hooks above are x402 server hooks in the Library, not Kiro hooks. The `.kiro/hooks` folder stays empty. | [hooks](../packages/guard/hooks) |
| Crew | `packages/guard/agents/trick-or-trust.json` and the Crew bot | The Crew bot pays the Library through `ttt-pay`, and the Owner approves a purchase outside the mandate from Telegram and the Wallet with the existing Relay challenge flow. The live check with the real Wallet and Crew is task 9.3, run by the Owner. | [agents](../packages/guard/agents) |
| Property-based testing | `packages/seal/src/*.property.test.ts`, `packages/revocation/src/*.property.test.ts`, `apps/gatekeeper/src/**/*.property.test.ts`, `apps/registry/src/*.property.test.ts`, `apps/wallet/src/**/*.property.test.ts`, `packages/pay/src/**/*.property.test.ts` | The 24 correctness properties in the design are fast-check tests, at least 100 runs each, tagged `Feature: gatekeeper, Property N`. They use generated keys, a fake facilitator that counts calls, a fake Registry host and a virtual clock. They are listed below. | [apps/gatekeeper/src](../apps/gatekeeper/src) |
| End-to-end test | `tools/gatekeeper-e2e` | A private workspace package with a fake facilitator and a fake clock. It runs a page inside the demo mandate, a notebook with the Owner's approval, a notebook without approval (rejected before any settlement), a revoked mandate after the Wallet publishes, a wrong payer, a restart of the Library and of the Registry in the middle, and a seller without a challenge. An opt-in live test (`TTT_LIVE=1`, Base Sepolia only) is skipped by default. | [gatekeeper-e2e](../tools/gatekeeper-e2e) |

### Gatekeeper properties (fast-check)

1. Wrong key never passes: a proof signed by a key other than the mandate key, or a binding not signed by the owner key, is rejected.
2. Expired or revoked never passes: an expired or revoked binding or mandate is rejected with the matching code.
3. Nonce rules: an unknown, expired, used or concurrently reserved nonce is rejected, and a nonce is accepted at most once.
4. Payer binding: only the mandate's payer address passes, ignoring letter case.
5. Money limits: a payment outside the amount, daily, network, asset, counterparty or date limits is rejected, unless the only fault is the amount or the daily total and a valid approval is attached.
6. Nothing settles on rejection: the facilitator sees no `verify` and no `settle` for a rejected request, and `onBeforeSettle` aborts an unaccepted payload.
7. Fail closed: a missing revocation list, an unreadable ledger or cache, or a throwing dependency rejects, and the pay tool does not present.
8. Signed list integrity: a round trip returns the same ids, version and owner, and any changed byte, other key, other `typ` or other DID fails.
9. Anti-rollback: the cached list version never decreases, also after a simulated restart.
10. Registry store: stored versions only rise, invalid lists are never stored, a full store evicts nothing and a restart keeps the data.
11. Guard file sync: the sync only adds ids, is idempotent, and never overwrites an unparsable file.
12. Wallet publishing: signed versions strictly increase, and a failed publish never drops a revoked id.
13. Daily ledger: under concurrent decisions the accepted total is exact and stays within the daily limit except for approved purchases.
14. Parsers are total: the `TTT-Chain`, `TTT-Approval`, `TTT-Challenge` and `ttt-pay/2` parsers never throw.
15. Rejections: every Seal failure reason and Gatekeeper cause has a code and a clean message with no banned word, secret or request text.
16. Presentation scope: the pay tool presents a chain only to the asked origin, only when the audience equals it, only after an allow or an approval, and never to a seller without a challenge.
17. No secrets in output: no private key or credential text appears in any output, log or error.
18. Approval binding: an approval that differs in amount, shop, `payTo`, asset, network, agent, owner key or Library nonce is rejected, is used once, and takes its freshness only from the Library nonce in the signed purpose.
19. Approval limits: an approval never overrides a payer, network, asset, counterparty, date, signature, expiry or revocation fault, never changes a mandate limit, and always counts toward the daily total.
20. Purpose v2: the builder round-trips or fails with `purpose_too_long`, and never cuts a field.
21. Preservation: a 402 without a challenge gives the same results, errors and log entries as before, and `verifyChain` after the split equals the oracle.
22. Content rules: a page that is not `reviewed: true` has no route, is in no paid response and answers 404.
23. HTML escaping: a hostile string in a title, summary, code or log field appears only escaped.
24. Delivery: the receive parser is total, and a person presentation is stored only when every check passes.

### What the end-to-end test found

The end-to-end test found a real bug that the unit and property tests had missed. The revocation verifier read the Registry's answer as a bare compact JWS, but `GET /v1/revocations` answers `{"jws": "<compact JWS>"}`. Every unit test fed the verifier the shape the verifier expected, so they all passed, and only the real Registry app in `tools/gatekeeper-e2e` exposed the mismatch. The list never verified, so the Gatekeeper failed closed with `revocation_unavailable` for every agent. It was the safe failure, but it made every purchase fail. The fix is in `packages/revocation/src/verifier.ts`: the verifier reads the `{jws}` body and still accepts a bare JWS, and `verifier.test.ts` now covers the Registry shape and refuses other JSON bodies.

The threat model entries for the Gatekeeper and for the revocation list host trust model are in [threat-model.md](threat-model.md).

## Live run findings (bugfix spec)

Spec: [live-run-findings](../.kiro/specs/live-run-findings). This bugfix spec fixes findings 1 to 10 of the live verification run of 2026-11-27, on branch `fix/live-run-findings`. It follows the bug condition methodology: `bugfix.md` (current, expected and unchanged behavior), `design.md` (root cause, formal bug condition, correctness properties, fix plan) and `tasks.md` (exploration tests first, preservation tests second, then the fixes).

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Bugfix spec | `.kiro/specs/live-run-findings` | Bug condition methodology with three documents (`bugfix.md`, `design.md`, `tasks.md`). | [live-run-findings](../.kiro/specs/live-run-findings) |
| Property-based testing (fast-check) | `purpose-redaction`, `approval-gate`, `config`, `response`, `notifier`, `reject`, `first-mandate` property tests | One property test group per area: purpose redaction, the approval gate, configuration, the pay response, the notifier, the Gatekeeper reject path and the first mandate. Exploration tests were written first and failed on the old code. Preservation tests pass before and after the fix. | [specs](../.kiro/specs/live-run-findings) |

The threat model record for this run is in [threat-model.md](threat-model.md), section "Live verification record (2026-11-27)".

## One QR connect

Spec: [one-qr-connect](../.kiro/specs/one-qr-connect). Today the Owner connects an agent in two rounds: `ttt-agent bind` (one QR, one passkey check) and `ttt-pay mandate receive` (a second QR, typed limits, a second passkey check). This feature connects the agent and sets its spending limits with one QR code and one passkey check, through the new command `ttt-pay connect` and a Wallet Connect screen.

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Spec (feature) | `.kiro/specs/one-qr-connect` | Requirements, design (23 correctness properties) and tasks, written in that order. The user reviewed and approved each phase before the next one started. The requirements were checked against the code first, which showed that the Relay delivers each offer once (so Connect posts two offers), that the Unlock_Gate accepts only known step sequences, and that only `issueBinding` enforced the 30-day binding cap. | [one-qr-connect](../.kiro/specs/one-qr-connect) |
| Corrections made during review | `requirements.md`, `design.md`, `tasks.md` | `bind.ts`, `mandate-receive.ts` and `mandate-offer.ts` are not refactored. Connect carries its own small copies of their private helpers on purpose, and does not extract or export the originals. Property 20 has a lower bound of 1 second (a binding from 1 second to 90 days is accepted, one above 90 days is rejected). On the Connect path the validity is a choice of 7, 30 or 90 days (default 90) with no free input, and the mandate end date is derived from the same clock reading as the binding, so a mandate never outlives its binding. The existing Bind screen keeps 1, 7 and 30 days. | [tasks.md](../.kiro/specs/one-qr-connect/tasks.md) |
| Preservation rule | `packages/guard/src/agent-cli/bind.ts`, `packages/pay/src/cli/mandate-receive.ts`, `apps/wallet/src/flows/mandate-offer.ts` | A hard constraint in `tasks.md`: these files stay byte-for-byte unchanged, as do `bind-agent.ts`, `bind-payload.ts`, `mandate-payload.ts` and everything under `apps/relay`. Task 11 checks it with `git diff --stat`. The few edits to existing code are additive, except three called out in the design: the Seal cap constant, the optional grant parameter of `issueOwnerBinding` and the Unlock_Gate step sequences. | [tasks.md](../.kiro/specs/one-qr-connect/tasks.md) |
| Property-based testing | `*.property.test.ts` in `packages/seal`, `packages/guard`, `packages/pay` and `apps/wallet` | The 23 properties in the design are fast-check tests, at least 100 runs each, tagged `Feature: one-qr-connect, Property N`. They are listed below. | [packages](../packages), [apps/wallet/src](../apps/wallet/src) |
| Preservation tests | `packages/guard/src/wire/connect-payload.preservation.property.test.ts`, `apps/wallet/src/ui/scan-input.property.test.ts` | Property 7 in two halves. The wire half compares the Bind and Mandate payload encode and decode with a test-local copy of the original behavior as oracle. The routing half is the scan routing oracle: bind and mandate texts route exactly as before. | [wire](../packages/guard/src/wire), [ui](../apps/wallet/src/ui) |
| Integration tests | `packages/pay/src/binding-lifetime.integration.test.ts`, `apps/gatekeeper/src/binding-lifetime.test.ts` | One 90-day binding is accepted by `verifyBinding`, the Guard `loadBinding`, the Pay intake context and the Gatekeeper binding check (Property 20, integration half). The Gatekeeper case lives in `apps/gatekeeper` so Pay keeps its dependency rules. This is the only change under `apps/gatekeeper`, and it adds a test only. | [pay](../packages/pay/src), [gatekeeper](../apps/gatekeeper/src) |
| Task orchestration | `.kiro/specs/one-qr-connect/tasks.md` | Tasks ran one at a time through `spec-task-execution` sub-agents, in the dependency waves at the end of `tasks.md`. Checkpoints (tasks 4, 7 and 13) stop the run to check that the tests pass and to ask the user. | [tasks.md](../.kiro/specs/one-qr-connect/tasks.md) |
| Steering | `.kiro/steering/product.md`, `tech.md`, `structure.md` | Fail closed, deterministic identity decisions, no custom crypto, integer base units, testnet only, tests next to code, only pnpm package scripts, nothing fetched and run from the registry. | [steering](../.kiro/steering) |
| Hooks and MCP | none | No new hooks or MCP servers. The six Crew Guard hooks and the `ttt-pay` MCP server are unchanged. `ttt-pay connect` is a CLI command, not an MCP tool. | |

Packages touched:

- **Seal** (`packages/seal`): `MAX_BINDING_MS` raised from 30 to 90 days in `binding.ts`. `verifyBinding` is unchanged.
- **Guard** (`packages/guard`): new `wire/connect-payload.ts` (`trickortrust://connect?v=1&...`), exported from `wire/index.ts`. `bind-payload.ts` and `mandate-payload.ts` are not modified.
- **Wallet** (`apps/wallet`): two new Unlock_Gate step sequences (`['binding','mandate']`, `['binding','mandate','revocation-list']`), an optional `grant` parameter and the 90-day value in `issueOwnerBinding`, scan routing for the `connect` prefix, `flows/connect.ts` (`prepareConnectOffer`, `validateConnectForm`, `deliverConnect`, `retryConnectMandate`) and the `Connect.tsx` screen.
- **Pay** (`packages/pay`): new `cli/connect.ts` (`ttt-pay connect`), registered in `dispatch.ts`, and the optional setting `TTT_SHOP_ORIGIN` in `config.ts`.
- **Gatekeeper** (`apps/gatekeeper`): one test file only. No runtime change.

### One QR connect properties (fast-check)

1. `ttt-pay connect` fails closed before any network call.
2. Limits flags override the defaults exactly.
3. USDC amount conversion is exact and round-trips.
4. `TTT_SHOP_ORIGIN` normalizes like a mandate counterparty.
5. The Connect payload round-trips and ignores unknown fields.
6. Connect payload decoding is total and fails closed.
7. Bind and Mandate payload behavior is preserved (wire half and routing half).
8. Scan routing classifies by prefix and validity, exhaustively.
9. Only a verified, matching binding is ever stored.
10. Connect exits 0 only when both credentials are stored, and otherwise leaves exactly the documented artifacts.
11. Proposed limits are validated exactly as if typed.
12. An unreadable payload or an untrusted field never reaches a signature (preparation and retry halves).
13. Validity is 7, 30 or 90 days and the end date is derived.
14. "Share my name" reflects exactly the Wallet's unexpired person credentials.
15. The Unlock_Gate accepts exactly the known step sequences.
16. `issueOwnerBinding` keeps grant ownership and branches correctly.
17. The Connect grant is released exactly once, whatever fails.
18. A binding delivery failure is cleaned up only on the Connect path.
19. "Try again" only re-signs the mandate.
20. A binding lifetime from 1 second to 90 days is accepted and one beyond 90 days is rejected (Seal half and integration half).
21. `issueOwnerBinding` accepts exactly 1, 7, 30 and 90 days.
22. A Connect-created mandate never outlives its Connect-created binding.
23. No secret appears in Connect's output (Wallet half and Pay half).

Property test files, by package:

- Seal: `packages/seal/src/binding.property.test.ts` (20).
- Guard: `packages/guard/src/wire/connect-payload.property.test.ts` (5, 6) and `connect-payload.preservation.property.test.ts` (7).
- Wallet: `apps/wallet/src/unlock/gate.steps.property.test.ts` (15), `flows/binding.property.test.ts` (16, 21), `ui/scan-input.property.test.ts` (7, 8), `flows/connect.prepare.property.test.ts` (11, 12, 13), `flows/connect.deliver.property.test.ts` (17, 18, 22, 23), `flows/connect.retry.property.test.ts` (12, 19) and `ui/screens/Connect.property.test.tsx` (11, 14).
- Pay: `packages/pay/src/config.property.test.ts` (4), `cli/connect.input.property.test.ts` (1, 2, 3) and `cli/connect.run.property.test.ts` (9, 10, 23).

## Wallet push

Spec: [wallet-push](../.kiro/specs/wallet-push). The Guard sends its approval alert as a Web Push to the phone where the Wallet is installed. Telegram stays as the fallback when push is missing or fails, and it carries a short history line after each decision.

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Spec (feature) | `.kiro/specs/wallet-push` | Requirements, design (8 correctness properties) and tasks, written in that order. The design starts with a table that checks each brief fact against the code (for example, `publish` is the single place that sends the alert, and the Relay already delivers an offer once, so it needs no change). | [wallet-push](../.kiro/specs/wallet-push) |
| Task orchestration | `.kiro/specs/wallet-push/tasks.md` | Tasks ran one at a time through `spec-task-execution` sub-agents, in the dependency waves at the end of `tasks.md`: Guard, then Pay, then Wallet, then docs. | [tasks.md](../.kiro/specs/wallet-push/tasks.md) |
| Pinned dependency | `packages/guard/package.json` | `web-push` **3.6.7** and `@types/web-push` **3.6.4**, exact versions, in `packages/guard` only. The registry check is recorded in the design. The Wallet never imports `web-push`. | [package.json](../packages/guard/package.json) |
| Property-based testing | `*.property.test.ts` in `packages/guard`, `packages/pay` and `apps/wallet` | The 8 properties in the design are fast-check tests tagged `Feature: wallet-push, Property N`. They are listed below. | [packages](../packages), [apps/wallet/src](../apps/wallet/src) |
| Changed existing test | `apps/wallet/src/flows/connect.deliver.property.test.ts` | The one-qr-connect Property 18 now says the stored binding is removed only on a rejected status. A network failure or timeout keeps the binding. | [connect.deliver.property.test.ts](../apps/wallet/src/flows/connect.deliver.property.test.ts) |
| Steering | `.kiro/steering/product.md`, `tech.md`, `structure.md` | Fail closed, no custom crypto (Web Crypto AES-GCM and the `web-push` library), exact pins, only pnpm package scripts. | [steering](../.kiro/steering) |
| Hooks and MCP | none | No new hooks or MCP servers. | |

### Wallet push properties (fast-check)

1. Connect payload round-trip, with and without the push fields.
2. Push box round-trip and authenticity.
3. Subscription parsing accepts only well-formed values.
4. The subscription store keeps the last valid one.
5. Telegram versus push decision.
6. Push content is fixed and bounded.
7. The service worker never trusts push data.
8. No secret leaves in output.

Property test files:

- Guard: `packages/guard/src/wire/connect-payload-push.property.test.ts` (1), `wire/push-box.property.test.ts` (2, 3), `push-alert.property.test.ts` (6) and `owner-approval-push.property.test.ts` (5).
- Pay: `packages/pay/src/push-store.property.test.ts` (4) and `cli/connect-push.property.test.ts` (8).
- Wallet: `apps/wallet/src/pwa/push-sw.property.test.ts` (7).
