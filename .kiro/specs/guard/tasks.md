# Implementation Plan: Guard

## Overview

This plan builds the Guard in dependency order. It starts with workspace wiring and the Seal fingerprint function, then the browser-safe `wire` subpath, the Relay, the Guard core (pure functions), the Guard edges and orchestration, the security property tests, the Agent_CLI, the hook configs and Agent_Spec, the Wallet changes, the end-to-end test and the documentation. Every task is required, including tests and property tests. All code is TypeScript in strict mode. Tools run with `pnpm exec <tool>` or package scripts. `npx` is never used.

## Tasks

- [x] 1. Workspace wiring and package scaffolding
  - [x] 1.1 Scaffold `packages/guard` (`@trick-or-trust/guard`)
    - Create `package.json` with name `@trick-or-trust/guard`, `type: module`, `exports` for `"."` and `"./wire"`, `bin` entries `ttt-guard` and `ttt-agent`, and scripts `build`, `test` (`vitest --run`), `typecheck` (`tsc --noEmit`). No script may use `npx`.
    - Create `tsconfig.json` extending `tsconfig.base.json` with `strict: true`, `vitest.config.ts`, and empty `src/index.ts`, `src/wire/index.ts`, `src/bin/guard.ts`, `src/bin/agent.ts` placeholders so the build passes.
    - Declare dependencies: `@trick-or-trust/seal` (workspace), `jose`, `qrcode`; dev dependencies: `vitest`, `fast-check`, `typescript`, `@types/node`, `@types/qrcode`. Verify current package names and versions before installing.
    - _Requirements: 22.2, 22.3, 22.8, 22.9_

  - [x] 1.2 Scaffold `apps/relay` (`@trick-or-trust/relay`)
    - Create `package.json` with name `@trick-or-trust/relay`, scripts `build`, `test`, `typecheck`, `start` (no `npx`), and `exports` for `createApp` and its config loader.
    - Create `tsconfig.json` (strict), `vitest.config.ts` and placeholder `src/app.ts`, `src/server.ts`.
    - Declare dependencies: `hono`, `@hono/node-server`, `@trick-or-trust/seal` (workspace); dev dependencies: `vitest`, `fast-check`, `typescript`, `@types/node`. Verify current versions before installing.
    - _Requirements: 22.1, 22.3, 22.8, 22.9_

  - [x] 1.3 Wire the workspace
    - Make sure `pnpm-workspace.yaml` covers `packages/*` and `apps/*`. Add root scripts for the two new packages if the root has per-package scripts.
    - Add `@trick-or-trust/guard` (workspace) as a dependency of `apps/wallet`, and `@trick-or-trust/relay` (workspace) as a dev dependency of `packages/guard` (for the e2e test). Confirm that `packages/seal` declares neither.
    - Run `pnpm install` and check that `pnpm --filter @trick-or-trust/guard typecheck`, `pnpm --filter @trick-or-trust/relay typecheck` and `pnpm --filter @trick-or-trust/seal typecheck` resolve and exit 0.
    - _Requirements: 22.1, 22.2, 22.3, 22.8_

- [x] 2. Seal addition: owner fingerprint
  - [x] 2.1 Implement `ownerFingerprint` in `packages/seal`
    - Add `src/fingerprint.ts`: `ownerFingerprint(did): Promise<Result<string>>`. Validate with `didToJwk` (fail with `invalid_did`), hash the DID string with the existing SHA-256 adapter, take the first 8 bytes, format as `XXXX-XXXX-XXXX-XXXX` in upper-case hex.
    - Export it from `src/index.ts`.
    - Add `fingerprint.test.ts` with a known-answer test against a fixed SHA-256 value and examples of rejected input.
    - _Requirements: 23.1, 23.2, 23.3, 23.4_

  - [x] 2.2 Write property test for the owner fingerprint
    - **Property 45: Owner fingerprint format, determinism and rejection**
    - File `fingerprint.property.test.ts`, at least 100 cases, tag comment `// Feature: guard, Property 45`.
    - **Validates: Requirements 23.3, 23.4, 23.5**

- [x] 3. Guard `wire` subpath (browser-safe formats)
  - [x] 3.1 Implement `packages/guard/src/wire/`
    - `approval-link.ts`: `buildApprovalLink`, `parseApprovalLink` (fragment form `#/approve?relay=...&id=...`, id must match `^[A-Za-z0-9_-]{43}$`).
    - `bind-payload.ts`: `encodeBindPayload`, `decodeBindPayload` (`trickortrust://bind?v=1&did=...&relay=...&id=...`, at most 4,096 characters, typed errors `too_long`, `unparsable`, `missing_field`, `bad_did`, `bad_relay`, `bad_id`, never throws).
    - `relay-shapes.ts`: wire types (`PostChallengeBody`, `PostResponseBody`, `PostOfferBody`, `PostCredentialBody`, `ChallengeId`) and small validators (including the 43-character base64url pairing code check).
    - `index.ts` re-exporting the public surface. No `node:*` imports and nothing outside `@trick-or-trust/seal`.
    - _Requirements: 16.1, 16.18, 17.9, 18.1, 18.2, 18.3_

  - [x] 3.2 Write property test for the approval link
    - **Property 42: Approval link round trip and strict id check**
    - **Validates: Requirements 17.9**

  - [x] 3.3 Write property test for the bind payload
    - **Property 38: Bind payload round trip and total rejection of bad payloads**
    - **Validates: Requirements 16.18, 18.1, 18.2, 18.3**

  - [x] 3.4 Write architecture test for `wire`
    - Assert that `src/wire/**` imports nothing from `node:*` and nothing outside `@trick-or-trust/seal`, and that `packages/seal` imports neither `@trick-or-trust/guard` nor `@trick-or-trust/relay`.
    - _Requirements: 22.3_

- [x] 4. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Relay (`apps/relay`)
  - [x] 5.1 Implement Relay configuration, constants and deps
    - `config.ts`: `loadConfig(env)` for `PORT`, `RELAY_ALLOWED_ORIGINS`, `RELAY_RATE_LIMIT_PER_MINUTE` (default 120, 1 to 10,000), `RELAY_MAX_CHALLENGES` (default 1000, 1 to 100,000), `RELAY_MAX_POLLS` (default 200, 1 to 10,000). On error, return one offending variable name and never its value.
    - `constants.ts` (8,192-byte body cap, 300 s lifetime, 25 s hold, 30 s purge interval) and `deps.ts` with injected `clock`, `random`, `clientAddress`, following `apps/registry`.
    - _Requirements: 5.10, 5.11, 22.1_

  - [x] 5.2 Write property test for Relay configuration
    - **Property 10: Relay configuration validation**
    - **Validates: Requirements 5.10, 5.11**

  - [x] 5.3 Implement the in-memory store and pure helpers
    - `store.ts`: challenge and binding maps, ids `base64url(random(32))`, `purge(now)` (removes expired entries and entries at least 300 s old, including rate-limit counters), `get(id, now)` that treats expired entries as absent.
    - Pure `pollOutcome(entry, now)` returning `delivered`, `wait`, `expired` or `unknown`, and pure `checkPairing(offer, headerValue)` (43-character base64url check, then `timingSafeEqual`).
    - _Requirements: 1.1, 1.5, 1.6, 2.3, 4.1, 4.5, 4.6, 5.6, 6.1, 6.9_

  - [x] 5.4 Implement limits
    - `limits.ts`: 8,192-byte `bodyLimit` (413 before parse), per-address fixed-window rate limiter with `Retry-After`, maximum stored challenges (503, no eviction), maximum concurrent polls (503), and the long-poll waiter registry with abort handling.
    - _Requirements: 4.7, 5.1, 5.3, 5.4, 5.5, 5.6_

  - [x] 5.5 Implement challenge routes in `app.ts`
    - `POST /v1/challenges`, `GET /v1/challenges/:id`, `POST /v1/challenges/:id/response`, `GET /v1/challenges/:id/response` (long-poll with 200, 204 after 25 s, 410, 404, 503), identical 404 body for unknown, expired, answered and delivered ids, `Cache-Control: no-store` on every response, `hono/cors` with an exact allow-list, and `app.onError` returning `500 { "error": "internal_error" }`.
    - Export `createApp(deps)` from the package entry for the e2e test.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 5.1, 5.2, 5.3, 5.4, 5.5, 5.7, 5.8, 5.9_

  - [x] 5.6 Implement binding routes in `app.ts`
    - `POST /v1/bindings`, `POST /v1/bindings/:id/credential`, `GET /v1/bindings/:id/credential` reading only the `X-Pairing-Code` header. A missing, malformed or wrong code returns the same 404 body as an unknown id and changes nothing. Never return the pairing code. Apply the same limits and `no-store` rule.
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10_

  - [x] 5.7 Implement `server.ts`
    - Start with `@hono/node-server`, run the 30-second purge timer, and on invalid configuration print `Invalid configuration: <VARIABLE>` (no value) and exit non-zero.
    - _Requirements: 5.6, 5.10, 5.11, 22.1_

  - [x] 5.8 Write Relay unit tests
    - Long-poll with fake timers (hold, release on response, 204 at 25 s, 410 at expiry, disconnect keeps the response), poll capacity 503, store faults (500 or 503, no partial entry), generic 500 body, non-zero exit on bad configuration, `pnpm --filter @trick-or-trust/relay build` entry check.
    - _Requirements: 2.7, 3.7, 4.2, 4.3, 4.4, 4.5, 4.7, 5.5, 5.7, 5.11, 22.1_

  - [x] 5.9 Write property test for the stored challenge round trip
    - **Property 1: Stored challenge round trip with unique ids**
    - **Validates: Requirements 1.1, 1.5, 2.1, 2.4**

  - [x] 5.10 Write property test for invalid challenges
    - **Property 2: Invalid challenges are rejected without side effects**
    - **Validates: Requirements 1.2, 1.3, 1.4, 1.7**

  - [x] 5.11 Write property test for expiry
    - **Property 3: Expired and aged entries are uniformly not found**
    - This also covers the "no entry retrievable 300 seconds or more after creation" property of Requirement 20.9(b).
    - **Validates: Requirements 1.6, 2.2, 2.3, 5.6, 20.9**

  - [x] 5.12 Write property test for the challenge lifecycle
    - **Property 4: Challenge lifecycle matches a reference model**
    - This also covers Requirement 20.9(a): one response per Challenge_Id.
    - **Validates: Requirements 2.5, 3.1, 3.2, 3.3, 3.4, 3.6, 20.9**

  - [x] 5.13 Write property test for the poll outcome
    - **Property 5: Poll outcome is a pure function of entry state and time**
    - **Validates: Requirements 4.1, 4.5, 4.6**

  - [x] 5.14 Write property test for the body size limit
    - **Property 6: Body size limit boundary on every route**
    - This also covers Requirement 20.9(c).
    - **Validates: Requirements 5.1, 5.2, 6.8, 20.9**

  - [x] 5.15 Write property test for the rate limit
    - **Property 7: Rate limit admits exactly the configured count per window**
    - **Validates: Requirements 5.3**

  - [x] 5.16 Write property test for the full store
    - **Property 8: A full store rejects new challenges without eviction**
    - **Validates: Requirements 5.4**

  - [x] 5.17 Write property test for CORS
    - **Property 9: CORS headers appear only for exact allow-list matches**
    - **Validates: Requirements 5.8, 5.9**

  - [x] 5.18 Write property test for the binding offer lifecycle
    - **Property 11: Binding offer lifecycle matches a reference model**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7**

  - [x] 5.19 Write property test for `no-store`
    - **Property 12: Every Relay response is `no-store`**
    - **Validates: Requirements 2.6, 4.8, 6.8**

  - [x] 5.20 Write property test for the pairing code check
    - **Property 49: A Binding poll without the right pairing code gets nothing**
    - **Validates: Requirements 6.9, 6.10, 20.18**

- [x] 6. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Guard core: pure functions, policy and configuration
  - [x] 7.1 Define injectable interfaces and test helpers
    - `src/deps.ts`: `Clock`, `Network`, `Fs`, `Stdin`, `Tty`, `Process`, `GuardDeps` as in the design.
    - `src/testing/`: virtual clock (sleep advances the counter), in-memory `Fs` (symbolic links, drives, modes, per-method fault switch), scripted `Network` (drop, delay, status, body), fake `Stdin`, `Tty` and `Process` spies, and cached owner, attacker and agent keys built with `jose`.
    - _Requirements: 22.4_

  - [x] 7.2 Implement hook input parsing
    - `core/hook-input.ts`: `parseHookInput` (empty, over 1 MiB, bad JSON, missing `tool_name`, bad `tool_input`, non-string session fields denied with the field named; `session_key` wins over `session_id`; neither is allowed) and `serializeHookInput`.
    - Each function at most 50 lines, no `node:*`, `Date`, `process` or `fetch`.
    - _Requirements: 8.1, 8.2, 8.4, 8.5, 8.6, 8.7, 8.8, 22.4_

  - [x] 7.3 Write property test for hook input round trip
    - **Property 21: Hook input parse round trip**
    - **Validates: Requirements 8.1, 8.5, 8.6, 8.8**

  - [x] 7.4 Implement deny codes, reasons and redaction
    - `core/deny.ts`: closed `DenyCode` union, `denyReason(code, names?)` from a fixed catalog (one plain sentence, at most 160 characters, no path, stack trace or exception name, Halloween wording only where the outcome stays explicit), Seal `FailureReason` to `DenyCode` mapping, and `redact(text, secrets)`.
    - _Requirements: 7.2, 7.3, 7.4, 11.4, 11.7, 19.1, 19.2, 19.3, 19.4, 19.6_

  - [x] 7.5 Write property test for deny reasons
    - **Property 34: Deny reasons are short, plain sentences**
    - **Validates: Requirements 19.4**

  - [x] 7.6 Implement purpose, Time_Budget and poll deadline
    - `core/purpose.ts` (`buildPurpose`: 1 to 256 characters, full tool name first, control characters removed, truncated with `…`) and `core/budget.ts` (`timeBudgetSeconds`, `pollDeadline`).
    - _Requirements: 10.1, 10.3, 10.7, 10.11, 11.1, 11.10_

  - [x] 7.7 Write property test for the purpose
    - **Property 29: Purpose is bounded and starts with the tool name**
    - **Validates: Requirements 10.1, 10.7**

  - [x] 7.8 Implement the Policy schema, default and loading
    - `policy/`: `Policy` type, `DEFAULT_POLICY` (read-only, file-write, shell, sensitive lists as in the design), `parsePolicy` (typed error, rejects a tool name in two lists with different classes), `serializePolicy` (canonical JSON), and `loadPolicy` (`--policy` beats `TTT_GUARD_POLICY`, missing file means default, over 1 MB, unreadable, malformed or invalid means deny `policy_invalid`).
    - _Requirements: 9.1, 9.2, 9.3, 9.8, 9.12_

  - [x] 7.9 Write property test for the Policy round trip
    - **Property 23: Policy round trip**
    - **Validates: Requirements 9.12**

  - [x] 7.10 Implement classification and path resolution
    - `core/classify.ts`: `extractTargets`, `isInside` (Windows drive letters and case), `classify` with the five default rules.
    - `resolvePaths` at the edge: canonicalize with `Fs.realpath`, falling back to the nearest existing ancestor; failure marks the path `unresolved`; the workspace root is resolved only for tools that need it. `classify` is a pure function of `(HookInput, Policy, Resolved)`.
    - _Requirements: 9.4, 9.5, 9.6, 9.7, 9.9, 9.10, 9.11_

  - [x] 7.11 Write property test for read-only and unlisted tools
    - **Property 24: Read-only tools are never sensitive and unlisted tools always are**
    - **Validates: Requirements 9.5, 9.6, 9.15, 20.12**

  - [x] 7.12 Write property test for classification determinism
    - **Property 25: Classification is deterministic**
    - **Validates: Requirements 9.7**

  - [x] 7.13 Write property test for file-write classification
    - **Property 26: File writes are sensitive exactly when the canonical path leaves the workspace**
    - **Validates: Requirements 9.4, 9.9, 9.10**

  - [x] 7.14 Implement configuration modules
    - `config/`: `parseGuardArgs` (`--assume-sensitive`, `--policy <path>`, unknown argument is `args_invalid`), `parseEnvFile` (NAME=value, comments, blanks, CRLF, one pair of matching quotes removed, error without line content, at most 64 KiB), `mergeConfigSources` (process environment wins), `resolveWorkspaceRoot`, `loadEnvSources` (path from `TTT_GUARD_ENV_FILE` or `<homedir>/.trick-or-trust/guard.env`, refuse any path with a `.git` entry in itself or an ancestor, missing file means environment alone), and `loadGuardConfig` (reports every missing or invalid variable once, `https` rule with `http://localhost` only when `TTT_GUARD_DEV=1`). Values read from the file join the secrets list.
    - _Requirements: 10.10, 13.1, 13.2, 13.3, 13.4, 13.8, 13.9, 13.10, 13.11, 13.12, 13.13, 13.14, 14.8_

  - [x] 7.15 Write property test for configuration validation
    - **Property 32: Configuration validation names every offender**
    - **Validates: Requirements 10.10, 13.1, 13.2, 13.3, 14.8**

  - [x] 7.16 Write property test for env file parsing and precedence
    - **Property 50: Guard_Env_File parsing and precedence**
    - **Validates: Requirements 13.1, 13.8, 13.9, 13.10, 13.12**

  - [x] 7.17 Write property test for the env file path and Git guard
    - **Property 51: Env file path and Git work tree guard**
    - **Validates: Requirements 13.8, 13.9, 13.11**

  - [x] 7.18 Write property test for workspace root resolution
    - **Property 52: Workspace root resolution**
    - **Validates: Requirements 13.13, 13.14**

  - [x] 7.19 Implement the pure poll mapping
    - `core/poll.ts`: `nextPollAction(answer, errorWindow, now)` returning `verify`, `again`, `pause` or `deny(code)` with the rules of the design (204 repolls at once; 410 means `owner_no_answer`; 429, 5xx and transport errors pause 1 s and deny after 10 s; other statuses and malformed 200 deny `relay_bad_answer`).
    - _Requirements: 7.4, 11.1, 11.6_

  - [x] 7.20 Write unit tests for the Guard core
    - Policy boundary at 1 MB, `--policy` over the environment variable, missing policy means default, env file examples (CRLF, quoted values, missing file, win32 and POSIX default path, `.git` in a parent directory), `TTT_WORKSPACE_ROOT` unset, relative, missing and valid, `nextPollAction` table, purpose truncation example.
    - _Requirements: 9.1, 9.2, 9.3, 9.8, 11.1, 11.6, 13.8, 13.9, 13.10, 13.11, 13.13, 13.14_

- [x] 8. Guard edges
  - [x] 8.1 Implement the Agent_Key_Store reader and binding loader
    - `keystore.ts` (read `agent-key.json` and `binding.json`, default store `~/.trick-or-trust/agent`, `TTT_AGENT_STORE` override) and `binding.ts` (`loadBinding`: key store errors, optional revocation list through `parseRevocationList`, `verifyBinding` within 5 s, subject and `cnf` must equal the Agent_Did, Owner_Key from `didToJwk(claims.iss)`; maps to `key_store_unreadable`, `revocation_unreadable`, `binding_invalid`, `binding_missing`, `binding_unverifiable`).
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7_

  - [x] 8.2 Implement the Relay client
    - `relay-client.ts`: `postChallenge` (5 s timeout, 201 gives the id, 4xx or 5xx means `relay_rejected`, transport failure means `relay_unavailable`) and `pollResponse` (30 s timeout, returns a typed `PollAnswer`). Responses are validated with the `wire` validators.
    - _Requirements: 7.4, 7.7, 10.4, 10.8, 11.1_

  - [x] 8.3 Implement the Owner_Notifier
    - `notifier.ts`: `sendApproval` posting JSON `{ chat_id, text, disable_web_page_preview: true }` (no `parse_mode`) to the Telegram `sendMessage` endpoint with a 5 s timeout. Message text carries the purpose and the Approval_Link. Every error is mapped to a coded error through `redact([token, chatId], ...)`; the raw exception is dropped.
    - _Requirements: 10.5, 10.6, 10.9, 13.5_

  - [x] 8.4 Implement the decision log
    - `log.ts`: append one JSON line (`at`, `decision`, `tool`, `challengeId`, `reason`) to `TTT_GUARD_LOG` or `<store>/guard.log` with mode 0600. The tool name is passed through `redact` and cut to 256 characters. No `tool_input`, no secrets. An append failure maps to `log_unavailable`.
    - _Requirements: 13.5, 13.6, 13.7_

  - [x] 8.5 Implement the fatal handlers
    - `fatal.ts`: `installFatalHandlers(proc)` registers `onFatal` once, writes `denyReason('internal_error')` and exits 2. It never reads or prints the error value and has no path that exits 0.
    - _Requirements: 11.7, 11.11, 11.12_

  - [x] 8.6 Write unit tests for the edges
    - 5-second timeouts on post, notify and `verifyBinding`, notifier token and chat id never in output, poll cadence (immediate repoll after 204, 1-second pause otherwise, 10-second error window), log append and failure, fatal handler registration order and exit code.
    - _Requirements: 10.4, 10.5, 10.6, 10.8, 10.9, 11.1, 11.6, 11.11, 11.12, 12.5, 13.6, 13.7_

- [x] 9. Guard orchestration
  - [x] 9.1 Implement `runGuard`
    - `guard.ts`: `installFatalHandlers` first, then `parseGuardArgs`, bounded stdin read (5 s, 1 MiB), `parseHookInput`, then `--assume-sensitive` skips the Policy entirely (never opens the file) or Policy mode runs `loadPolicy`, `resolvePaths`, `classify`. A not-sensitive call returns 0 with no config check, no network and no log entry. A sensitive call runs `loadGuardConfig`, `loadBinding`, the Time_Budget check (under 10 s denies), `createChallenge` (audience = Agent_Did, lifetime = floor(budget)), `postChallenge`, `notifier.send`, the poll loop, `verifyChallengeResponse` with the Guard's own Challenge, Owner_Key and `InMemoryNonceStore`, then log and exit code. A rejected response is final. A hard watchdog at 288 s races the work. A log failure denies even after a valid approval.
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 8.1, 8.2, 8.3, 8.7, 9.11, 9.13, 9.14, 9.15, 10.1, 10.2, 10.3, 10.4, 10.5, 10.8, 10.9, 10.10, 10.11, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.10, 12.1, 12.2, 12.8, 13.4, 13.6, 13.7, 22.5_

  - [x] 9.2 Implement real dependency adapters, `bin/guard.ts` and package exports
    - `bin/guard.ts` wires real `Clock`, `Network` (fetch), `Fs` (node:fs), `Stdin`, `Process` (registering `uncaughtException` and `unhandledRejection`) and calls `process.exit(await runGuard(deps))`. Re-export the library surface from `src/index.ts`. Confirm `pnpm --filter @trick-or-trust/guard build` produces `dist/bin/guard.js`.
    - _Requirements: 14.1, 22.2, 22.4_

  - [x] 9.3 Write unit tests for `runGuard` flows
    - Not-sensitive call exits 0 with no I/O and no log entry, stdin timeout, 5 s step timeouts, sensitive call with bad configuration sends no Relay request, `--assume-sensitive` never opens the Policy file, deny reason written to stderr and nothing on stdout, same decision with the same input from the three config wrappers.
    - _Requirements: 8.3, 8.7, 9.11, 9.13, 9.14, 10.10, 13.4, 14.9_

- [x] 10. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. Guard security property tests
  - [x] 11.1 Build the Relay-chaos generator and the oracle
    - `testing/relay-chaos.ts` (fast-check arbitraries for status 100 to 599, bodies of 0 to 16 KiB, delays of 0 to 120 s, dropped connections, bodies that embed another challenge or owner key) and `testing/oracle.ts` (`expected = signed by ownerKey ∧ matches posted Challenge ∧ before expiresAt ∧ nonce unused`). Valid responses come from the real Seal `signChallenge`.
    - _Requirements: 20.6, 20.7, 22.4_

  - [x] 11.2 Write property test for the Relay-is-untrusted guarantee
    - **Property 13: Guard allows only a valid owner response to its own challenge**
    - **Validates: Requirements 7.1, 7.4, 7.5, 7.6, 11.4, 11.5, 20.6, 20.7**

  - [x] 11.3 Write property test for signatures from other keys
    - **Property 14: A signature from any key other than the Owner_Key is denied**
    - **Validates: Requirements 7.2, 12.2, 12.8, 20.1**

  - [x] 11.4 Write property test for forged responses
    - **Property 15: Forged responses are denied**
    - **Validates: Requirements 7.2, 20.2**

  - [x] 11.5 Write property test for single use
    - **Property 16: Each response is accepted at most once**
    - **Validates: Requirements 7.2, 11.3, 11.9, 20.3**

  - [x] 11.6 Write property test for expiry
    - **Property 17: Responses at or after expiry are denied**
    - **Validates: Requirements 20.4**

  - [x] 11.7 Write property test for responses to another challenge
    - **Property 18: Responses for another challenge are denied**
    - **Validates: Requirements 7.3, 20.5**

  - [x] 11.8 Write property test for final rejection
    - **Property 19: A rejected response is final and leaves the nonce store unchanged**
    - **Validates: Requirements 7.2, 11.8**

  - [x] 11.9 Write property test for single injected faults
    - **Property 20: A single injected fault always denies**
    - **Validates: Requirements 7.7, 10.8, 10.9, 10.10, 11.7, 12.4, 12.5, 12.7, 13.7, 20.8**

  - [x] 11.10 Write property test for invalid hook input
    - **Property 22: Invalid hook input is denied before any I/O**
    - **Validates: Requirements 8.2, 8.4, 8.5**

  - [x] 11.11 Write property test for not-sensitive calls
    - **Property 27: Not-sensitive calls exit 0 with no I/O and no configuration check**
    - **Validates: Requirements 9.11, 13.4**

  - [x] 11.12 Write property test for unusable policy files
    - **Property 28: An unusable policy file denies**
    - **Validates: Requirements 9.8**

  - [x] 11.13 Write property test for the Time_Budget
    - **Property 30: Time_Budget bounds the challenge and the run**
    - **Validates: Requirements 10.3, 10.11, 11.10, 20.11**

  - [x] 11.14 Write property test for the posted challenge
    - **Property 31: Posted challenge carries the agent identity and a fresh nonce**
    - **Validates: Requirements 10.2, 10.3**

  - [x] 11.15 Write property test for secrets in outputs
    - **Property 33: Secrets never reach any output**
    - **Validates: Requirements 10.6, 13.5, 13.12, 15.8**

  - [x] 11.16 Write property test for logging
    - **Property 35: Every sensitive decision is logged once, and a log failure denies**
    - **Validates: Requirements 13.6, 13.7**

  - [x] 11.17 Write property test for bad bindings
    - **Property 36: A bad binding denies before any challenge is created**
    - **Validates: Requirements 12.1, 12.2, 12.3, 12.6**

  - [x] 11.18 Write property test for product independence
    - **Property 37: Decisions do not depend on which Kiro product calls the hook**
    - **Validates: Requirements 14.9**

  - [x] 11.19 Write property test for assume-sensitive mode
    - **Property 46: Assume-sensitive mode asks the Owner for every call**
    - **Validates: Requirements 9.13, 9.14, 20.15**

  - [x] 11.20 Write property test for session independence
    - **Property 47: The session identifier never changes the decision**
    - **Validates: Requirements 8.5, 8.6, 20.16**

  - [x] 11.21 Write property test for fatal handlers
    - **Property 48: Fatal handlers always deny with a short reason**
    - **Validates: Requirements 11.7, 11.11, 11.12, 20.17**

- [x] 12. Agent_CLI
  - [x] 12.1 Implement `init` and `status`
    - `agent-cli/init.ts`: refuse a store path inside a Git work tree (names the path), generate the key with `jose` `generateKeyPair('ES256', { extractable: true })` and `exportJWK`, derive the DID with the Seal `jwkToDid`, write atomically (mode 0600, directory 0700), keep an existing valid key untouched, never overwrite an invalid key, print a permissions warning on `win32`, never print the private key, leave no partial file on write failure.
    - `agent-cli/status.ts`: print the Agent_Did, expiry date and `valid` or `not valid` from `verifyBinding` at the current time; with no binding print that none exists.
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8, 15.9, 15.10, 16.16, 16.17_

  - [x] 12.2 Implement `bind`
    - `agent-cli/bind.ts`: validate `--owner` with `didToJwk` before any network call, post the Binding_Offer, render the QR with `qrcode` and print the DID, Relay origin and offer id as text, generate a 43-character pairing code from `deps.random(32)` kept only in memory, poll every 2 s with `X-Pairing-Code`, stop 300 s after the offer was posted, run `verifyBinding`, check `claims.sub` and `cnf` against the agent key, apply the pin or the interactive `y` confirmation within 60 s (EOF, other answers and non-interactive runs without `--owner` discard), print the Owner_Fingerprint from the Seal `ownerFingerprint`, and write the credential only in the final success step with mode 0600.
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 16.8, 16.9, 16.10, 16.11, 16.12, 16.13, 16.14, 16.15, 23.1_

  - [x] 12.3 Implement the `ttt-agent` entry point
    - `agent-cli/index.ts` (`runAgentCli` dispatching `init`, `bind`, `status` and help text that calls the step "binding"), `bin/agent.ts` with real dependencies, and the message catalog (English, at most 120 characters excluding interpolations, no banned words).
    - _Requirements: 15.1, 16.1, 19.1, 19.2, 19.3, 19.5, 19.6_

  - [x] 12.4 Write property test for idempotent key creation
    - **Property 40: Agent key creation is idempotent and never overwrites**
    - **Validates: Requirements 15.5, 15.6, 15.10**

  - [x] 12.5 Write property test for binding storage
    - **Property 39: A binding is stored only when it is verified and the owner is pinned or confirmed**
    - This also covers Requirements 20.13 and 20.14 (all non-`y` answers, EOF and non-interactive runs store nothing).
    - **Validates: Requirements 16.5, 16.6, 16.7, 16.8, 16.9, 16.10, 16.11, 16.12, 16.13, 16.14, 20.13, 20.14**

  - [x] 12.6 Write Agent_CLI unit tests
    - `init`, `bind` and `status` outputs, 2-second poll cadence, 300-second timeout, win32 permission warning, atomic write failure leaves no file, QR text fallback, relay failure renders no QR.
    - _Requirements: 15.7, 15.9, 16.2, 16.3, 16.4, 16.15, 16.16, 16.17_

  - [x] 12.7 Write property test for Git work tree refusal
    - **Property 41: Keys are never written inside a Git work tree**
    - **Validates: Requirements 15.4**

- [x] 13. Hook configs, Agent_Spec and validators
  - [x] 13.1 Implement the pure config validators
    - `hooks-check/`: the `FORMATS` descriptor, `validateHookFile`, `validateCrewHooks(json, guardRoot)` (all violations returned with the format and hook id; exactly three hooks with matchers `execute_bash`, `fs_write`, `*trick-or-trust*`; required fields; `event` `PreToolUse`; `enabled` true; timeout exactly 300; the command regex of the design) and `validateAgentSpec` (every `allowedTools` entry in the Read_Only_Tool list, no `autoApprove` key on any `mcpServers` entry).
    - _Requirements: 14.6, 14.7, 14.12, 14.13, 14.19, 24.4_

  - [x] 13.2 Create the hook configs and the Agent_Spec
    - `hooks/ide.json` (v1, `PreToolUse`, `pnpm exec ttt-guard`, timeout 300, no flag), `hooks/cli-v3.json`, `hooks/cli-agent-snippet.json` (`timeout_ms` 300000, no flag), `hooks/crew-hooks.json` template with `{{GUARD_ROOT}}` and three hooks using `--assume-sensitive`, and `agents/trick-or-trust.json` with `allowedTools` `["fs_read", "grep", "glob"]` and an MCP server without `autoApprove`. Do not ship any `agent.kiro_hooks` or agent-spec hook for Crew.
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.10, 14.12, 14.13, 14.14, 14.20, 24.1, 24.2, 24.3_

  - [x] 13.3 Write config and Agent_Spec tests
    - `configs.test.ts`: parse each config, check the trigger, the command names the Guard `bin`, the timeout in the unit of the format, IDE and CLI commands carry no `--assume-sensitive`, the Crew file rendered with a sample root passes `validateCrewHooks`, and negative cases (bad JSON, other trigger, missing command, timeout 299, timeout 301, missing field, missing flag) fail with a message naming the format. Add the Crew shell deny-list test (no `& | ; < > ^ %`, backticks, `$(` or leading `NAME=value`). `agent-spec.test.ts` runs `validateAgentSpec` on the shipped file and the fixed negative cases (`web_fetch`, `web_search`, `send_message`, `@kirocrew-core`, `autoApprove`).
    - _Requirements: 14.6, 14.7, 14.10, 14.12, 14.13, 14.19, 14.20, 24.4_

  - [x] 13.4 Write property test for the Crew hook file validator
    - **Property 53: Crew hook file validation**
    - **Validates: Requirements 14.4, 14.6, 14.7, 14.10, 14.12, 14.13, 14.19**

  - [x] 13.5 Write property test for the Agent_Spec validator
    - **Property 54: Agent spec validation**
    - **Validates: Requirements 24.1, 24.2, 24.3, 24.4**

  - [x] 13.6 Write the Crew runtime smoke test
    - `crew-runtime.smoke.test.ts`: spawn the built `dist/bin/guard.js --assume-sensitive` from a temporary directory with only the Crew allow-listed variables plus `TTT_GUARD_ENV_FILE`, feed `{"tool_name":"Write File","tool_input":{}}`, use an env file without the Relay origin, and expect exit 2 with a stderr that names the variable and holds no env file value. Build the package first with `pnpm --filter @trick-or-trust/guard build`.
    - _Requirements: 9.13, 13.1, 13.2, 13.8, 13.12, 14.8, 14.15_

- [x] 14. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 15. Wallet changes (`apps/wallet`)
  - [x] 15.1 Implement `flows/relay.ts`
    - `fetchRelayChallenge(fetch, relayOrigin, id)` and `postRelayResponse(fetch, relayOrigin, id, response)` using only the injected host-guarded fetch, with a 10 s timeout, mapping failures to `host_not_allowed`, `unreachable`, `rejected` or `malformed`.
    - _Requirements: 17.1, 17.2, 17.7, 17.8_

  - [x] 15.2 Implement `flows/bind-agent.ts`
    - `prepareBindOffer(payload, hosts, ownerDid)` (payload length, parse, Agent_Did, host allow-list, Owner key present; no Relay contact and no unlock on failure) and `deliverBinding(...)` using the existing `issueOwnerBinding` with 30 days, then post the credential. Record delivery only after the Relay answers 202.
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5, 18.6, 18.7, 18.8, 18.9, 18.10_

  - [x] 15.3 Add the `approve` route and relay field on incoming challenges
    - Add `approve` to `ROUTES` in `ui/router.ts`. Add `relay?: { origin: string; id: string }` to `IncomingChallenge` in `ui/challenge-inbox.ts`.
    - _Requirements: 17.1_

  - [x] 15.4 Add Wallet messages
    - Extend `ui/messages.ts` with short English messages for `host_not_allowed`, `unreachable`, `rejected`, `expired`, `unlock_denied`, "approval not delivered", "binding delivered" and "QR code is not valid" (at most 120 characters, Halloween wording with explicit outcomes, no banned words).
    - _Requirements: 17.2, 17.4, 17.5, 17.7, 18.2, 18.4, 18.6, 18.8, 18.9, 18.10, 19.1, 19.2, 19.3, 19.6_

  - [x] 15.5 Implement the Approve screen
    - `ui/screens/Approve.tsx`: parse the hash with `parseApprovalLink` (a bad id leaves the screen unchanged and sends no request), fetch the Challenge, call `addIncomingChallenge` with the `relay` field, show purpose, audience and a whole-second countdown updated at least once per second.
    - _Requirements: 17.1, 17.2, 17.5, 17.9_

  - [x] 15.6 Post the signed response after approval
    - In `ui/screens/Challenges.tsx`: after `approveChallenge` returns `ok` and the item has `relay`, call `postRelayResponse` exactly once per approval. On failure show "approval not delivered", keep the card until expiry and resend the same signed response on retry without signing again. Decline, expiry and failed unlock never call the Relay.
    - _Requirements: 17.3, 17.4, 17.5, 17.6, 17.7_

  - [x] 15.7 Extend the Bind screen
    - In `ui/screens/Bind.tsx`: add the scan-or-paste input feeding `prepareBindOffer`, show the Agent_Did, the Wallet's own `ownerFingerprint` (from the Seal) and the 30-day lifetime, confirm with the passkey unlock, and show delivery success or failure.
    - _Requirements: 18.1, 18.5, 18.6, 18.7, 18.8, 18.9, 23.1_

  - [x] 15.8 Write property test for allow-listed hosts
    - **Property 43: The Wallet contacts only allow-listed hosts**
    - **Validates: Requirements 17.2, 18.4**

  - [x] 15.10 Write property test for expired challenges
    - **Property 44: The Wallet never signs or posts for an expired challenge**
    - **Validates: Requirements 17.5**

  - [x] 15.9 Write Wallet unit and component tests
    - `flows/relay.ts` and `flows/bind-agent.ts` with a fake fetch; Approve and Bind screen tests (countdown, decline, passkey cancel, Relay failure and retry, delivered record, no Owner key); extend `architecture.test.ts` so the new flows use only the injected fetch and the Wallet imports only `@trick-or-trust/guard/wire` from the Guard package.
    - _Requirements: 17.1, 17.3, 17.4, 17.5, 17.6, 17.7, 17.8, 17.9, 18.2, 18.3, 18.5, 18.6, 18.7, 18.8, 18.9, 18.10_

  - [x] 15.11 Block binding when the Wallet has no unexpired Person_Credential
    - Implement in `apps/wallet` `flows/bind-agent.ts` (return `no_person` before any unlock or signing) and in the Bind screen, reusing the existing `errors.binding.noPerson` message. A person credential counts only when `expiresAt > clock.now()` using the injected clock; an expired one gives the same `no_person` result as none.
    - Add unit tests in `Bind.test.tsx` and `bind-agent.test.ts`: "blocks the binding when there is no person credential" and "only an expired person credential -> no_person" (no unlock requested, nothing signed).
    - Run the wallet tests and typecheck.
    - _Requirements: 18.11_

- [x] 16. End-to-end test
  - [x] 16.1 Build the e2e harness
    - `packages/guard/src/testing/loopback-network.ts` (real `fetch` adapter that fails the test for any host other than `127.0.0.1`, `localhost` or `::1`), a Telegram double (local Hono app recording `sendMessage` bodies), and `testing/wallet-double.ts` (parse the link with `parseApprovalLink`, fetch the Challenge, sign with a chosen key through `signChallenge`, post the response, and issue bindings with `issueBinding`). The Relay under test is `createApp` from `@trick-or-trust/relay` on a loopback port and shares the virtual clock.
    - _Requirements: 21.1, 21.5, 21.8_

  - [x] 16.2 Write guard e2e scenarios
    - `e2e/guard.e2e.test.ts`: (1) approval with the bound owner key exits 0; (2) attacker key exits 2 with `signature_mismatch`; (3) no response before expiry exits 2 within 280 s on the virtual clock; (4) malicious Relay replays an earlier valid response and the Guard exits 2 with `response_wrong_challenge`; (5) the loopback guard trips on any outside request; (9) exhausted budget exits 2 within 290 s; (11) Crew-style call with `--assume-sensitive`, `tool_name` `Write File` and an `fs_read` call both create a Challenge. Assert stderr reasons, log entries, an unconsumed Nonce_Store on rejection, and under 5 s of real time.
    - _Requirements: 9.13, 20.15, 21.1, 21.2, 21.3, 21.4, 21.5, 21.8, 21.11_

  - [x] 16.3 Write binding e2e scenarios
    - `e2e/binding.e2e.test.ts`: (6) offer, delivery and confirmation with `y` stores the credential after `verifyBinding` and exits 0; (7) credential signed by another key or expired stores nothing and exits non-zero; (8) attacker binding with `--owner` pinned elsewhere, and with answer `n`, stores nothing; (12) poll through the real Relay with a wrong `X-Pairing-Code` gets 404, then the right one gets the credential once.
    - _Requirements: 6.9, 20.18, 21.6, 21.7, 21.9, 21.10_

  - [x] 16.4 Write the wire and Relay contract test
    - `e2e/contract.e2e.test.ts` (scenario 10): everything built by `wire` is accepted by the Relay validators and everything `wire` rejects is rejected by the Relay.
    - _Requirements: 1.2, 6.2, 22.3_

- [x] 17. Documentation and repository tests
  - [x] 17.1 Write `packages/guard/README.md`
    - Installation steps for the user's own Kiro, config destination paths, every environment variable with required or optional status, the Guard_Env_File, the timeout value and its reason (Crew kills at 300 s, Guard exits within 290 s), Crew facts (`cmd.exe`, gateway working directory, allow-listed environment), the title-versus-canonical-id rule, gate coverage (Telegram, WhatsApp, `/yolo`, fail closed), the approval-mode `auto` recommendation with its reason, instructions to run the Crew bot with the Agent_Spec, and relative links to the three Crew coverage headings in `docs/threat-model.md`. No `npx`.
    - _Requirements: 14.5, 14.11, 14.15, 14.16, 14.17, 14.18, 22.7, 22.9, 24.8_

  - [x] 17.2 Write the Crew section of `docs/threat-model.md`
    - Add "Kiro Crew coverage" with three headed statements: calls that reach the Crew_Permission_Gate are covered; Pre_Approved_Tools (`web_fetch`, `web_search`, `send_message`, MCP tools auto-approved while `mcp.honour_auto_approve` is on) are not covered; switching with `/agent` to a broader `allowedTools` bypasses the Guard and only an administrator Governance_Ceiling closes both gaps. Also document the accepted Relay risks (leaked id, one stolen delivery causes a denial only).
    - _Requirements: 24.5, 24.6, 24.7_

  - [x] 17.3 Update `docs/kiro-usage.md`
    - Add one entry each, with at least one sentence on how it was used, for specs (this combined spec), hooks (`PreToolUse` Guard and Crew Hooks-page hooks), steering (the three rule files), Crew (hook config, Agent_Spec and the bot) and property-based testing (the 54 properties).
    - _Requirements: 22.6_

  - [x] 17.4 Write `apps/relay/README.md`
    - Document the routes, environment variables with defaults and ranges, run and build commands (`pnpm --filter @trick-or-trust/relay ...`), and the untrusted-transport design. No `npx`.
    - _Requirements: 5.10, 22.1, 22.9_

  - [x] 17.5 Write documentation tests
    - Test that the Guard README mentions every variable of `loadGuardConfig`, every destination path, the timeout reason, the `cmd.exe` runtime and allow-listed environment, the title-versus-canonical-id rule, gate coverage, the `auto` recommendation with its reason and the Agent_Spec instruction, and that relative links resolve to existing headings. Test that `docs/threat-model.md` has the three Crew coverage statements and that `docs/kiro-usage.md` has the five entries.
    - _Requirements: 14.5, 14.11, 14.15, 14.16, 14.17, 14.18, 22.6, 22.7, 24.5, 24.6, 24.7, 24.8_

  - [x] 17.6 Write architecture and repository tests
    - `packages/guard`: `core/` and `policy/` import no `node:*` and do not read `Date`, `process` or `fetch`; no LLM client import; no function in `core/` above 50 lines (small AST script); no `npx` in scripts, README or docs added by this spec; `*.property.test.ts` naming; package names `@trick-or-trust/guard` and `@trick-or-trust/relay` with `test` and `typecheck` scripts; the Seal does not import the Guard or the Relay.
    - _Requirements: 20.10, 22.2, 22.3, 22.4, 22.5, 22.8, 22.9_

  - [x] 17.7 Write the message catalog test
    - Over every Guard, Agent_CLI and Wallet message template: at most 120 characters excluding interpolations, none of the banned words ("demon", "devil", "satan", "possession", "pact", "summon", "spell", "witchcraft", "ritual", "curse"), the binding step called "binding", and outcome words present on security messages.
    - _Requirements: 19.1, 19.2, 19.3, 19.4, 19.5, 19.6_

- [x] 18. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Every task is required. No task or sub-task is optional.
- Each task references specific requirements for traceability.
- Checkpoints ensure incremental validation.
- Property tests validate universal correctness properties from the design (Properties 1 to 54). Unit tests validate specific examples and edge cases.
- Tools run with `pnpm exec <tool>` or package scripts. `npx` is never used.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1"] },
    { "id": 1, "tasks": ["1.3", "2.2"] },
    { "id": 2, "tasks": ["3.1"] },
    { "id": 3, "tasks": ["3.2", "3.3", "3.4"] },
    { "id": 4, "tasks": ["4"] },
    { "id": 5, "tasks": ["5.1"] },
    { "id": 6, "tasks": ["5.2", "5.3", "5.4"] },
    { "id": 7, "tasks": ["5.5"] },
    { "id": 8, "tasks": ["5.6"] },
    { "id": 9, "tasks": ["5.7", "5.8", "5.9", "5.10", "5.11", "5.12", "5.13", "5.14", "5.15", "5.16", "5.17", "5.18", "5.19", "5.20"] },
    { "id": 10, "tasks": ["6"] },
    { "id": 11, "tasks": ["7.1", "7.2", "7.4", "7.6", "7.8", "7.19"] },
    { "id": 12, "tasks": ["7.3", "7.5", "7.7", "7.9", "7.10", "7.14"] },
    { "id": 13, "tasks": ["7.11", "7.12", "7.13", "7.15", "7.16", "7.17", "7.18", "7.20"] },
    { "id": 14, "tasks": ["8.1", "8.2", "8.3", "8.4", "8.5"] },
    { "id": 15, "tasks": ["8.6", "9.1"] },
    { "id": 16, "tasks": ["9.2", "9.3"] },
    { "id": 17, "tasks": ["10"] },
    { "id": 18, "tasks": ["11.1", "12.1", "12.2", "13.1", "13.2"] },
    { "id": 19, "tasks": ["11.2", "11.3", "11.4", "11.5", "11.6", "11.7", "11.8", "11.9", "11.10", "11.11", "11.12", "11.13", "11.14", "11.15", "11.16", "11.17", "11.18", "11.19", "11.20", "11.21", "12.3", "13.3", "13.4", "13.5"] },
    { "id": 20, "tasks": ["12.4", "12.5", "12.6", "12.7", "13.6"] },
    { "id": 21, "tasks": ["14"] },
    { "id": 22, "tasks": ["15.1", "15.2", "15.3", "15.4"] },
    { "id": 23, "tasks": ["15.5", "15.6", "15.7"] },
    { "id": 24, "tasks": ["15.8", "15.9", "15.10"] },
    { "id": 25, "tasks": ["15.11"] },
    { "id": 26, "tasks": ["16.1", "17.1", "17.2", "17.3", "17.4"] },
    { "id": 27, "tasks": ["16.2", "16.3", "16.4", "17.5", "17.6", "17.7"] },
    { "id": 28, "tasks": ["18"] }
  ]
}
```
