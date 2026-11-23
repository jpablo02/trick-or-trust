# Implementation Plan: doctor-command

## Overview

The implementation language is TypeScript (strict, Node.js 22, pnpm workspaces), as set in the design. The plan builds the `tools/doctor` package from the inside out: scaffolding, the pure core (safe output, report, runner, formats, scan), the ports, the Checks, the wiring, then the Guard H10 change, the Wallet H16 message, the docs and the release verification.

Every task and sub-task is required, including all unit tests and property tests. Use `pnpm` only and never `npx`. Run tests with `pnpm --filter <package> test` (Vitest runs once with `--run`).

Rules that apply to every task:

- No source, test or fixture file under `tools/doctor` may contain a Secret_Literal. Tests build secret-shaped values at run time through `src/testing/secrets.ts`.
- Each property test carries the comment `// Feature: doctor-command, Property <n>: <title>`, uses `fast-check` with at least 100 runs, and lives in a `*.property.test.ts` file next to the code. Each property file holds one property.
- Output text comes only from the catalogs in `src/safe.ts`. Task 2.1 creates the complete catalogs (`MESSAGES`, `FIXES`) for every Check in the design, so later tasks reuse entries instead of editing that file.
- I/O happens only in `real-ports.ts`, `main.ts` and `bin/doctor.mjs`. Checks use injected ports.
- No security check or decision in any existing package changes.

## Tasks

- [x] 1. Scaffold the Doctor package and root wiring
  - [x] 1.1 Add the workspace entry, the root script and the package skeleton
    - Add `'tools/*'` to `packages` in `pnpm-workspace.yaml`
    - Add the root script `"ttt-doctor": "node tools/doctor/bin/doctor.mjs"` to the root `package.json`; define no script named `doctor` and no alias
    - Create `tools/doctor/package.json` (`@trick-or-trust/doctor`, private, `type: module`, `engines.node >=22`, scripts `build` = `tsc --noEmitOnError`, `typecheck` = `tsc --noEmit`, `test` = `vitest --run`)
    - `dependencies` holds exactly `@trick-or-trust/seal` and `@trick-or-trust/guard`, both `workspace:*`; `devDependencies` holds `typescript`, `vitest`, `fast-check` and `@types/node` at the same pinned versions as `packages/guard`
    - Create `tools/doctor/tsconfig.json` (extends `../../tsconfig.base.json`, `rootDir` `src`, `outDir` `dist`, `types` `["node"]`) and `tools/doctor/vitest.config.ts` (include `src/**/*.test.ts`, `passWithNoTests`)
    - Run `pnpm install` to link the workspace
    - _Requirements: 1.1, 1.2, 15.1, 15.2_

  - [x] 1.2 Add the additive guard exports used by the Doctor
    - In `packages/guard/package.json` add the subpath export `./hooks-check` (types `./dist/hooks-check/index.d.ts`, default `./dist/hooks-check/index.js`)
    - In `packages/guard/src/hooks-check/index.ts` also export `CHECK_PATHS_FLAG` and `PROTECTED_TOOLS`
    - In `packages/guard/src/index.ts` add `export { STATUS_MESSAGES } from './agent-cli/init-messages.js';`
    - Touch no decision path; run `pnpm --filter @trick-or-trust/guard typecheck` and `pnpm --filter @trick-or-trust/guard build`
    - _Requirements: 8.1, 9.10, 16.4_

  - [x] 1.3 Create the launcher and its test
    - Create `tools/doctor/bin/doctor.mjs`: dynamic `import('../dist/main.js')` inside try/catch; when `dist` is missing or fails with `ERR_MODULE_NOT_FOUND`, print `Run "pnpm build" first.` to stderr and exit 1; no check logic
    - Write an example test that runs the launcher logic with an injected missing `dist` path and expects the fixed line and exit code 1
    - _Requirements: 1.1, 3.5_

- [x] 2. Build the safe-output core, report writer, runner and argument parser
  - [x] 2.1 Create `src/types.ts` and `src/safe.ts`
    - Define `Status`, `Severity`, `Check`, `CheckOutcome`, `CheckResult` and `CheckContext` types
    - Define branded `SafeDetail` and `FixLine`, the `detail` constructors (`ok`, `length`, `format`, `fixed`, `status`, `names`), `safeName` (charset `^[A-Za-z0-9_@./*-]{1,40}$`, not secret-shaped, else `<other>`) and `fix(id, vars)`
    - Create the complete `MESSAGES` and `FIXES` catalogs for every Check and error row in the design (including `unexpected`, `hidden`, `usage`, `timeout`, `unreachable`, `staleUnknown`, `staleOk`, `noGit`, `fixFileFirst`, `fixKeyFirst`, and the fix lines `build`, `runOnline`, `guardRoot` and the others named in the requirements)
    - _Requirements: 1.5, 1.6, 1.10, 1.12, 2.1, 2.5, 3.2, 3.5, 4.9, 5.5, 5.9, 7.10, 8.4, 8.6, 9.9, 9.12, 11.4_

  - [x] 2.2 Implement `src/report.ts`
    - Implement `formatResult` (one Status_Line per result, the Fix_Line directly under it, optional `items` sub-lines), the `Summary: N OK, N WARN, N FAIL` line, `SecretRegistry` (stores every 8-character window) and the output `gate` (replaces a whole detail with `MESSAGES.hidden` on a registered window or a secret-shaped match, keeps the status)
    - Implement `writeReport` over injected writers
    - _Requirements: 1.4, 1.5, 1.6, 1.11, 2.1, 2.2, 2.5, 2.6_

  - [x] 2.3 Implement `src/runner.ts`
    - Implement `runChecks` (sequential order; Online_Check without `--online` becomes `skip` with `FIXES.runOnline`; try/catch turns a throw into `fail` for a required Check or `warn` for a warning Check with `MESSAGES.unexpected` and continues; a status not allowed for the severity is normalized to `fail`)
    - Implement `exitCode` (0 if and only if no required result has status `fail`) and `summarize`
    - _Requirements: 1.7, 1.8, 1.9, 1.10, 1.12, 10.1_

  - [x] 2.4 Implement `src/args.ts`
    - `parseArgs(argv)` returns `{ online }` for no arguments or `--online`, and `{ usage: true }` for anything else; the unknown argument is never echoed
    - _Requirements: 1.13, 1.14_

  - [x] 2.5 Write property test for the report format
    - File `src/report.property.test.ts`
    - **Property 1: Report format**
    - **Validates: Requirements 1.4, 1.5, 1.6, 1.11**

  - [x] 2.6 Write property test for the exit code rule
    - File `src/runner.exit.property.test.ts`; generate results with all four statuses for required and warning severities
    - **Property 2: Exit code rule**
    - **Validates: Requirements 1.7, 1.8, 1.9, 15.4**

  - [x] 2.7 Write property test for Check isolation
    - File `src/runner.isolation.property.test.ts`
    - **Property 3: A throwing Check is isolated**
    - **Validates: Requirements 1.10**

  - [x] 2.8 Write property test for argument parsing
    - File `src/args.property.test.ts`
    - **Property 4: Unknown options are rejected and not echoed**
    - **Validates: Requirements 1.13**

- [x] 3. Build format validators, secret detection, ports and fakes
  - [x] 3.1 Implement `src/formats.ts`, `src/env-parse.ts` and the defaults
    - Validators: `isTelegramToken`, `isTelegramChatId`, `isGithubClientId`, `isGithubClientSecret`, `parseP256PrivateJwk` (returns the public part and the secret values), `parseOrigin`, `parseOriginList`, `isHttpUrl`, `isLocalHttpOrigin`; none echoes its input
    - Lenient `parseDotenv` (comments, `export` prefix, one pair of quotes, never throws, never returns the raw line)
    - Add `DEFAULTS` and `FILES` constants (origins, size limits, timeouts, file paths) from the design
    - _Requirements: 4.3, 4.5, 4.6, 4.7, 7.4, 7.5, 7.6, 7.7_

  - [x] 3.2 Create `src/testing/secrets.ts`
    - Runtime builders for secret-shaped values: `fakeTelegramToken(seed)`, `fakeGithubSecret(seed)`, `fakePrivateJwk(seed)` (real P-256 key through WebCrypto), plus `fast-check` arbitraries for each kind
    - Each builder concatenates parts that individually match no detector; the file contains no Secret_Literal
    - _Requirements: 6.9_

  - [x] 3.3 Create `src/ports.ts` and `src/testing/fakes.ts`
    - Define `FsPort`, `GitPort`, `NetPort`, `ProcessPort`, `ClockPort`, `EnvPort`, `AgentStatusPort` and `Ports` as in the design; `FsPort` has no write method
    - Create in-memory fakes that record file reads, git argument arrays, requested URLs and headers and process lists; the fake `NetPort` can return a response, a timeout, an error, or throw an error whose message contains a given secret
    - _Requirements: 15.8_

  - [x] 3.4 Implement `src/secret-patterns.ts` and `src/scan.ts`
    - `detectSecretKinds(text)` for `p256-private-jwk` (brace spans, unescape `\"`, `parseP256PrivateJwk`), `github-client-secret` (40-hex next to a `client_secret`-style name) and `telegram-bot-token`; returns kinds only, no text or positions
    - `isScannable(relPath, size)`: false for `*.test.[cm]?[jt]sx?` (covers `*.property.test.ts`), `node_modules` or `dist` segments, and size over 1 MiB
    - `scanFiles(ports, root, files)` returns `{ path, kind }[]` only and skips non-UTF-8 files; it renders findings as path and kind only
    - _Requirements: 6.3, 6.4, 6.5, 6.6, 6.8_

  - [x] 3.5 Write unit tests for formats and env parsing
    - Files `src/formats.test.ts` and `src/env-parse.test.ts`: fixed accept and reject examples for Registry, Wallet, Relay and Guard settings, including the example values in the three `.env.example` files and `guard.env.example` (read from disk, no secrets built from literals)
    - _Requirements: 4.3, 4.5, 4.6, 4.7, 5.7, 5.8, 6.1, 7.4, 7.5, 7.6, 7.7, 15.7_

  - [x] 3.6 Write property test for P-256 private JWK validation
    - File `src/formats.jwk.property.test.ts`
    - **Property 8: P-256 private JWK validation**
    - **Validates: Requirements 4.3**

  - [x] 3.7 Write property test for setting format validators
    - File `src/formats.settings.property.test.ts`
    - **Property 9: Setting format validators**
    - **Validates: Requirements 4.5, 4.6, 4.7, 7.4, 7.5, 7.6, 7.7**

  - [x] 3.8 Write property test for secret detection by kind
    - File `src/scan.detect.property.test.ts`
    - **Property 11: Secret detection by kind**
    - **Validates: Requirements 6.3, 6.4, 6.5**

  - [x] 3.9 Write property test for scan scope
    - File `src/scan.scope.property.test.ts`; write generated values to temporary files through the fake ports (`*.test.ts`, `*.property.test.ts` and other names including `.env.example`)
    - **Property 12: Scan scope**
    - **Validates: Requirements 6.4, 6.8, 6.11**

  - [x] 3.10 Write property test for oversize and non-text files
    - File `src/scan.skip.property.test.ts`
    - **Property 13: Oversize and non-text files are skipped**
    - **Validates: Requirements 6.6**

  - [x] 3.11 Write unit tests for the scan
    - File `src/scan.test.ts`: no git gives the fixed `WARN` message input, only path and kind are printed, an empty `REGISTRY_KEY=` in `.env.example` is not a finding, a bare 40-hex value is not a finding
    - _Requirements: 6.3, 6.4, 6.5, 6.7_

  - [x] 3.12 Write the Doctor-source secret guard test
    - File `src/secrets.guard.test.ts`: walk every file under `tools/doctor` (excluding `node_modules` and `dist`), including all test files and fixtures, with no exclusion, and fail when `detectSecretKinds` finds anything
    - Also run the detectors on a generated known-bad sample so an empty detector cannot pass vacuously
    - _Requirements: 6.9, 6.10, 15.11_

- [x] 4. Checkpoint - Ensure all tests pass
  - Run `pnpm --filter @trick-or-trust/doctor typecheck` and `pnpm --filter @trick-or-trust/doctor test`; ensure all tests pass, ask the user if questions arise.

- [x] 5. Add the real adapters and the check context
  - [x] 5.1 Implement `src/real-ports.ts`
    - `git` through `execFile('git', [...args])` with an argument array and no shell (`ls-files --cached --others --exclude-standard -z`, `check-ignore -q`, `rev-parse`)
    - `net.get` through global `fetch` with `AbortSignal.timeout`, returns `{kind:'error'}` for every thrown error without exposing the message, caps the body at 64 KiB, reads it only when requested, sends GET only
    - `fs` with read-only `node:fs/promises` functions (size check through `stat`, `open`+`read` for the tail, `access`, `stat`); import no write function
    - `process.isAlive` through `process.kill(pid, 0)` (success or `EPERM` alive, `ESRCH` not alive, otherwise `undefined`); `process.list` through a fixed PowerShell `Get-CimInstance Win32_Process` command array on Windows reading only `ExecutablePath` and `CreationDate`, `undefined` elsewhere or on failure
    - _Requirements: 1.3, 2.3, 6.3, 6.6, 6.7, 9.11, 9.14, 10.7, 10.8, 10.9_

  - [x] 5.2 Write smoke tests for the real adapters
    - File `src/real-ports.test.ts`: read adapters against a temporary directory, a local `http` server started by the test (no external network) for status, timeout and error mapping, GET-only behavior, and `isAlive` for the current process
    - _Requirements: 10.7, 10.8, 10.9, 15.8_

  - [x] 5.3 Implement the check context and shared reads
    - File `src/check-context.ts`: `CheckContext` construction with `root` derived from the launcher location (not `cwd`), memoized `SharedReads` for the Registry, Wallet and Relay env files, `guard.env` (parsed with the guard's `parseEnvFile`, path from `TTT_GUARD_ENV_FILE` else `~/.trick-or-trust/guard.env`) and `hooks.json`
    - Reads return a discriminated union (`missing`, `invalid`, `ok`), never throw, and register secret values in the `SecretRegistry` as soon as they are parsed (whole raw value, the JWK `d` member, and every other non-public value read from `guard.env`)
    - _Requirements: 2.1, 2.2, 7.1_

- [x] 6. Implement the configuration Checks
  - [x] 6.1 Implement `src/checks/tools.ts`
    - `node.version` (major 22 or higher, pure version compare), `pnpm.version` (`pnpm --version` through the process runner port), and the four build-file Checks with `FIXES.build`
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5_

  - [x] 6.2 Implement `src/checks/registry.ts`
    - `registry.env-exists`, `registry.env-ignored` (`git check-ignore`; `FAIL` when git cannot confirm), `registry.key`, `registry.github-id`, `registry.github-secret` (length only on success), `registry.base-url`, `registry.origins`, each failure with a Fix_Line naming the variable and the setting step
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9_

  - [x] 6.3 Implement `src/checks/wallet.ts`
    - `wallet.env-exists`, `wallet.env-ignored`, `wallet.did` (derive the Registry_Did with `jwkToDid` from the public part, compare, print only `OK` or `VITE_REGISTRY_DID does not match REGISTRY_KEY`; `Fix REGISTRY_KEY first.` when the key is unreadable), `wallet.registry-origin`, `wallet.demo-hosts`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.7, 5.8, 5.9_

  - [x] 6.4 Implement `src/checks/relay.ts`
    - `relay.origins` (`RELAY_ALLOWED_ORIGINS` contains the Wallet_Origin; missing file gives `FAIL` with `Copy apps/relay/.env.example to apps/relay/.env.`)
    - _Requirements: 6.1, 6.2_

  - [x] 6.5 Implement `src/checks/secrets.ts`
    - `secrets.scan` Warning_Check: list files through `git.listFiles`, apply `isScannable`, run `scanFiles`, print one sub-line per finding as path and kind only; `WARN` with the fixed message when git is unavailable
    - _Requirements: 6.3, 6.4, 6.5, 6.6, 6.7_

  - [x] 6.6 Implement `src/checks/guard-env.ts`
    - `guardenv.file` (exists and parses with `parseEnvFile`), `guardenv.outside-git`, `guardenv.relay-origin`, `guardenv.wallet-url`, `guardenv.telegram-token` (print only `OK` or a fixed format message), `guardenv.telegram-chat`, `guardenv.workspace-root` (existing directory and not the documentation placeholder, compared after slash and case normalization), `guardenv.dev-flag` (required only while `TTT_RELAY_ORIGIN` starts with `http://localhost` or `http://127.0.0.1`, otherwise `skip`)
    - Each failure carries a Fix_Line that names the variable and points to the Local_E2E_Guide section
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10_

  - [x] 6.7 Write unit tests for tools and build Checks
    - File `src/checks/tools.test.ts`: Node 21 fails and 22 passes, pnpm missing, each missing build file prints `Run "pnpm build".`
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5_

  - [x] 6.8 Write unit tests for the Registry, Wallet, Relay, secret-scan and Guard settings Checks
    - Files `src/checks/registry.test.ts`, `wallet.test.ts`, `relay.test.ts`, `secrets.test.ts` and `guard-env.test.ts` using the fake ports: missing file, ignored and not ignored, each format failure and its Fix_Line, DID mismatch message, Relay origin list, `guard.env` inside a git work tree, `TTT_GUARD_DEV` rule for local origins, placeholder workspace root, no git gives `WARN`
    - Assert the exact fixed texts required by the requirements
    - _Requirements: 4.1, 4.2, 4.4, 4.9, 5.1, 5.2, 5.5, 5.9, 6.1, 6.2, 6.7, 7.2, 7.3, 7.8, 7.9, 7.10, 15.7, 15.8_

  - [x] 6.9 Write property test for the Registry DID derivation and comparison
    - File `src/checks/wallet-did.property.test.ts`; real P-256 keys through WebCrypto, `jwkToDid` as the oracle, assert the output contains neither DID
    - **Property 10: Registry DID derivation and comparison**
    - **Validates: Requirements 5.3, 5.4, 5.5, 5.6, 15.5**

- [x] 7. Checkpoint - Ensure all tests pass
  - Run `pnpm --filter @trick-or-trust/doctor typecheck` and `pnpm --filter @trick-or-trust/doctor test`; ensure all tests pass, ask the user if questions arise.

- [x] 8. Implement the agent, hooks, Crew gateway and last-decision Checks
  - [x] 8.1 Implement `src/agent-status.ts` and `src/checks/agent.ts`
    - `parseStatusOutput(exit, lines)` with regular expressions derived from the guard's `STATUS_MESSAGES` templates; ignore the `Agent_Did` line; return only enumerations and the expiry date
    - `createAgentStatusPort` calls the guard's `runStatus` with a capturing `Tty` and the guard adapters; never print a captured line
    - Checks `agent.key` (`Run "ttt-agent init".`), `agent.protection` (Warning_Check, `Run "ttt-agent protect".` on `weak` or `mode-only`), `agent.binding` (prints the expiry; `Run "ttt-agent bind".` otherwise)
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8_

  - [x] 8.2 Implement `src/hooks.ts` and the hooks Checks in `src/checks/hooks.ts`
    - Pure `validateGuardHooks(json, { checkout, platform })` returning `HookFindings` (`fileValid`, `missing`, `duplicated`, `extra`, `disabled`, `badFlags`, `foreignPaths`, `guardPaths`), reusing `CREW_MATCHERS`, `CREW_COMMAND_REGEX`, `PROTECTED_TOOLS`, `ASSUME_SENSITIVE_FLAG` and `CHECK_PATHS_FLAG` from `@trick-or-trust/guard/hooks-check`; path comparison normalizes separators, trailing slash and drive-letter case on `win32`
    - Checks `hooks.file`, `hooks.set`, `hooks.extra`, `hooks.enabled`, `hooks.flags`, `hooks.path` (existence through `FsPort.exists`, `FIXES.guardRoot`); failure details list only canonical matcher names or `safeName()` output
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.9, 9.10_

  - [x] 8.3 Implement `src/crew-gateway.ts` (pure)
    - `parseGatewayLog(text, truncated)`: last `[PID n]` marker gives `pid`, first line with that PID gives `startTime`; ignore out-of-range times; drop a possibly cut first line and leave `startTime` undefined when the real start may lie outside the window; keep no message text
    - `resolveGatewayStart(time, logMtimeMs)` with the previous-day rollback; `matchCrewApp(procs)` matching only on `\Programs\KiroCrew\` in the executable path (case-insensitive, `/` turned into `\`), never on a name; `decideStale(input)` in the order given in the design
    - _Requirements: 9.11, 9.12, 9.13, 9.14, 9.15, 9.16, 9.17_

  - [x] 8.4 Add the `hooks.stale` Warning_Check to `src/checks/hooks.ts`
    - Read the `hooks.json` mtime, read the gateway log tail (1 MiB) and its mtime, ask `process.isAlive(pid)` only when a pid was found, call `process.list()` only when the primary signal is incomplete, then call `decideStale`
    - `warn` prints the catalog text `Crew may still use old hooks: quit it from the tray and start it again` with the Fix_Line `Quit Crew from the tray and start it again.`; every unknown case is `skip` with `MESSAGES.staleUnknown`; print no log text
    - _Requirements: 9.12, 9.13, 9.14, 9.15, 9.16, 9.17_

  - [x] 8.5 Implement `src/guard-log.ts` and `src/checks/decisions.ts`
    - `readLastDecisions(tail, 3)`: drop a possibly cut first line, ignore invalid JSON and wrong field types, read only `at`, `decision` and `tool`, cut the tool name to 40 characters through `safeName` (a longer name prints as `<other>`); never access `challengeId`, `reason` or `tool_input`
    - Check `log.last-decisions` (Warning_Check): path from the guard's `resolveLogPath`, read at most the last 64 KiB, print up to 3 sub-lines as local time, decision and tool name; `WARN` with `Run an action in Crew and check again.` when the file is missing or has no valid line
    - _Requirements: 2.7, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7_

  - [x] 8.6 Write property test for agent status parsing
    - File `src/agent-status.property.test.ts`; build lines from `STATUS_MESSAGES`
    - **Property 16: Agent status parsing**
    - **Validates: Requirements 8.3, 8.4, 8.5, 8.6, 8.8**

  - [x] 8.7 Write unit tests for the agent Checks
    - File `src/checks/agent.test.ts` and `src/agent-status.test.ts`: key unreadable, each protection level, binding valid, expired, revoked, missing and unreadable, expiry date printed, no private key or SD-JWT printed, templates match `STATUS_MESSAGES`
    - _Requirements: 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 15.8_

  - [x] 8.8 Write property test for the correct hook set
    - File `src/hooks.valid.property.test.ts`
    - **Property 14: Correct hook set passes**
    - **Validates: Requirements 9.2, 9.6, 9.7, 9.8, 9.18**

  - [x] 8.9 Write property test for broken hook sets
    - File `src/hooks.mutations.property.test.ts`
    - **Property 15: Broken hook sets are always reported**
    - **Validates: Requirements 9.3, 9.4, 9.5, 9.6, 9.7, 9.9, 9.18**

  - [x] 8.10 Write unit tests for the hooks validator and hooks Checks
    - File `src/hooks.test.ts`: the exact `hooks.json` shape used by the Crew smoke test in the guard package, duplicate matcher, missing matcher name in the output, extra Guard hook, disabled hook, wrong flag, `guard.js` of another checkout, missing `guard.js` file, `FIXES.guardRoot` text, invalid JSON
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.9, 15.6_

  - [x] 8.11 Write property test for gateway log parsing
    - File `src/crew-gateway.parse.property.test.ts`
    - **Property 18: Gateway log parsing**
    - **Validates: Requirements 9.11, 9.16, 9.17**

  - [x] 8.12 Write property test for gateway start date resolution
    - File `src/crew-gateway.start.property.test.ts`
    - **Property 19: Gateway start date resolution**
    - **Validates: Requirements 9.11**

  - [x] 8.13 Write property test for the stale-hooks decision
    - File `src/crew-gateway.stale.property.test.ts`
    - **Property 20: Stale-hooks decision**
    - **Validates: Requirements 9.12, 9.13, 9.14, 9.15, 9.16**

  - [x] 8.14 Write unit tests for Crew gateway parsing and the stale-hooks Check
    - File `src/crew-gateway.test.ts` with fixed gateway log examples that contain no real secret: several PIDs, midnight rollover (`23:59:58` resolves to the previous day), no marker, a cut window
    - One example per case of Requirements 9.12 to 9.16 through the Check with fake ports (`WARN`, `OK`, each `SKIP` reason, secondary signal); a process named `Kiro` under `%LOCALAPPDATA%\Programs\Kiro` does not match; the output contains no log text; the exit code is unchanged for `WARN` and `SKIP`
    - _Requirements: 9.11, 9.12, 9.13, 9.14, 9.15, 9.16, 9.17, 15.12_

  - [x] 8.15 Write property test for the last-decisions reader
    - File `src/guard-log.property.test.ts`
    - **Property 7: Last decisions reader**
    - **Validates: Requirements 2.7, 11.2, 11.3, 11.5, 11.6**

  - [x] 8.16 Write unit tests for the last-decisions Check
    - File `src/guard-log.test.ts`: missing file warns with the fixed Fix_Line, local time rendering with an injected time zone, tool name cut, no `challengeId`, `reason` or `tool_input` in the output, exit code unchanged
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.7, 15.7_

- [x] 9. Implement the online Checks
  - [x] 9.1 Implement `src/checks/online.ts`
    - `online.registry-reachable` (GET `<PUBLIC_BASE_URL>/registry-key`, default `http://localhost:8787` when unreadable), `online.registry-did` (JSON `did` equals `VITE_REGISTRY_DID`; fixed mismatch message; fixed `FAIL` when the Wallet DID is unreadable), `online.relay-cors` (GET with `Origin: <Wallet_Origin>`, `Access-Control-Allow-Origin` equals it), `online.wallet` (any HTTP answer on port 5173), `online.telegram` (GET `https://api.telegram.org/bot<token>/getMe` with the token read in memory and used only for this URL)
    - 5 second timeout each, `timeout` gives `FAIL` with the Fix_Line naming the service, an error status prints `HTTP <n>` only, the body of an error status is not read, GET only, no LLM client
    - _Requirements: 2.3, 2.4, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 10.10_

  - [x] 9.2 Write unit tests for the online Checks
    - File `src/checks/online.test.ts`: success, DID mismatch, CORS header missing, timeout, network error, error status prints only the code, only GET requests, timeout value 5000 passed to the port, no request when `--online` is absent, offline prerequisite failed still runs the Check
    - _Requirements: 1.12, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 10.10, 15.8_

- [x] 10. Wire the Doctor and add the cross-cutting tests
  - [x] 10.1 Implement `src/checks/index.ts` and `src/main.ts`
    - `checks/index.ts` lists all Checks in the order of the design table
    - `main.ts` parses arguments (usage on stderr and exit 2 for an unknown option), builds the real ports and the check context, runs the checks, writes the report through the output gate and exits with `exitCode`
    - Run `pnpm --filter @trick-or-trust/doctor build` and run `pnpm ttt-doctor` once to confirm it executes
    - _Requirements: 1.1, 1.3, 1.4, 1.7, 1.8, 1.9, 1.11, 1.12, 1.13, 1.14_

  - [x] 10.2 Write property test for the secret-leak guarantee
    - File `src/leak.secret.property.test.ts`; inject one secret of each kind through every input via the fake ports (env files, `.env.example`, tracked files, `hooks.json`, gateway log message text, agent store, guard log tool name, scripted network and parse error messages), run the whole Check list with `--online`, and assert on the full captured stdout and stderr
    - **Property 5: No secret reaches the output**
    - **Validates: Requirements 2.1, 2.2, 2.5, 2.6, 4.4, 5.3, 7.6, 8.7, 15.3**

  - [x] 10.3 Write property test that secrets stay out of command lines and URLs
    - File `src/leak.argv.property.test.ts`
    - **Property 6: Secrets stay out of command lines and URLs**
    - **Validates: Requirements 2.3, 2.4**

  - [x] 10.4 Write the repository self-scan test
    - File `src/secrets.repo.test.ts`: run `scanFiles` over the files git lists for This_Checkout and expect no finding; skip with a visible reason when git is unavailable
    - _Requirements: 6.8, 15.11_

  - [x] 10.5 Write the architecture and wiring test
    - File `src/architecture.test.ts`: `dependencies` of `tools/doctor/package.json` is exactly `@trick-or-trust/seal` and `@trick-or-trust/guard` with `workspace:*`; `vitest` and `fast-check` are in `devDependencies`; the root `package.json` defines `ttt-doctor` and no script named `doctor`; `pnpm-workspace.yaml` contains `tools/*`; no `npx`; `child_process`, `fetch` and `process.exit` only in the allowed edge files; no `node:fs` write import; no LLM client; every file that runs `fast-check` is named `*.property.test.ts`; no `pnpm doctor` wording in the Doctor sources and docs except the sentence that says it is a built-in pnpm command
    - _Requirements: 1.1, 1.2, 1.3, 10.9, 15.1, 15.2, 15.13_

- [x] 11. Checkpoint - Ensure all tests pass
  - Run `pnpm --filter @trick-or-trust/doctor typecheck`, `pnpm --filter @trick-or-trust/doctor build` and `pnpm --filter @trick-or-trust/doctor test`; ensure all tests pass, ask the user if questions arise.

- [x] 12. Guard approval confirmation (H10)
  - [x] 12.1 Add the approval line to `packages/guard/src/guard.ts`
    - Export `APPROVED_LINE = 'Approved in your Wallet. Go ahead.'` next to the other Guard messages
    - Add `approved: boolean` (initially `false`) to `State`; in `approve`, set it to `true` only after `verifyAnswer` returns an outcome with `exit === 0`
    - In `finish`, after `recordDecision` appended the log entry, when `final.exit === 0` and `flow.state.approved` write `${APPROVED_LINE}\n` to stderr inside `try { ... } catch { }` so a stderr failure cannot change the exit code
    - Change no verification, limit, nonce, expiry, revocation or deny code
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 16.4_

  - [x] 12.2 Extend the exit-code and stdout invariance property test
    - Extend `packages/guard/src/unchanged-decisions.property.test.ts`: stdout is always empty, exit code and stdout equal the pre-change baseline, and stderr is either the pre-change stderr or, for an approved sensitive allow with a successful log append, exactly the approval line plus a newline
    - **Property 17: Guard decisions and streams are unchanged except for the approval line**
    - **Validates: Requirements 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7**

  - [x] 12.3 Write unit tests for the approval line
    - Add tests in the guard flow test files: an approved sensitive call writes the line once and exits 0; the line is written after the log entry (the fake fs records append order versus the stderr write); a failing log append (`log_unavailable`) writes the deny text and not the approval line; declined, expired and mismatched answers write no approval line; a non-sensitive call and a `--check-paths` call write nothing to stdout or stderr; a throwing `proc.stderr` still exits 0
    - Add the approval line to the allowed set of the messages catalog test if that test enumerates messages
    - Run `pnpm --filter @trick-or-trust/guard test` and confirm all existing expectations are unchanged
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 15.9, 16.5_

- [x] 13. Wallet passkey message (H16)
  - [x] 13.1 Update the `webauthn` message in `apps/wallet/src/key-protection.ts`
    - Change only the `webauthn` entry of `MISSING_MESSAGES` to `This browser has no WebAuthn passkey support with a built-in (platform) authenticator. Try Microsoft Edge or Google Chrome.`
    - Leave `checkPlatform` and the other four messages unchanged
    - _Requirements: 13.1, 13.2, 13.3, 13.4_

  - [x] 13.2 Write the Wallet message tests
    - In `apps/wallet/src/key-protection.test.ts`: the `webauthn` message equals the old text followed by ` Try Microsoft Edge or Google Chrome.`; the other four messages equal their previous text as fixed expectations; `checkPlatform` still returns `webauthn` for `browserSupportsWebAuthn() === false`, for `platformAuthenticatorIsAvailable() === false` and for a throw
    - Run `pnpm --filter @trick-or-trust/wallet test`
    - _Requirements: 13.1, 13.2, 13.3, 15.10, 16.5_

- [x] 14. Documentation
  - [x] 14.1 Update `docs/local-e2e.md`
    - Start with the instruction to run `pnpm ttt-doctor` and repeat it after each numbered setup step
    - Add the table of the three DIDs (Owner DID, Agent DID, Registry issuer DID) with what each identifies, which command or screen shows it, and where to copy it
    - State the Microsoft Edge first-use flow (Microsoft Password Manager PIN, then a second passkey confirmation for PRF), tell the reader to send the Telegram bot a new message before reading the chat id, and replace the `PASTE_TOKEN` command with a PowerShell command that reads `TTT_TELEGRAM_BOT_TOKEN` from `guard.env` into a variable and calls `getUpdates` (no literal token)
    - State that Crew must be quit from the tray and started again after a `hooks.json` change; keep the `GUARD_ROOT` step the Doctor Fix_Line points to
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8_

  - [x] 14.2 Update the root `README.md`
    - Add a "Check your setup" section with `pnpm ttt-doctor` and `pnpm ttt-doctor --online`, one example of the output, and the note that `pnpm doctor` is a built-in pnpm command and is unrelated
    - _Requirements: 16.1_

  - [x] 14.3 Update `packages/guard/README.md` and `apps/wallet/README.md`
    - Guard README: describe the approval line on stderr and when it appears
    - Wallet README: describe the new passkey message and the browsers to try
    - _Requirements: 16.2_

  - [x] 14.4 Create `tools/doctor/README.md`
    - Document the Checks, the `--online` flag, exit codes, the privacy guarantee, how to add a Check, and a "Release check" section with the manual `pnpm ttt-doctor --online` pass-through verification (see task 15.1)
    - _Requirements: 1.15, 2.1, 16.1_

  - [x] 14.5 Update `docs/kiro-usage.md`
    - Add a section that describes how this feature used Kiro specs (requirements, design, tasks), property-based tests protecting the "no secret printed" and "fail closed" rules, and the Guard hook family that the Doctor verifies
    - _Requirements: 16.3_

  - [x] 14.6 Write the documentation test
    - File `tools/doctor/src/docs.test.ts`: `docs/local-e2e.md` starts with the Doctor step, repeats it after setup steps, contains the three-DID table headings, mentions Edge PIN and PRF, the new-message-before-chat-id rule and the Crew restart, and contains no line matching `detectSecretKinds`; the root README and `docs/kiro-usage.md` mention the Doctor and the root README states that `pnpm doctor` is a built-in pnpm command
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.7, 14.8, 16.1, 16.3_

- [x] 15. Release verification
  - [x] 15.1 Verify that `--online` passes through pnpm (manual or release check)
    - Run `pnpm build` from the repository root, start the Registry, Relay and Wallet dev server as described in `docs/local-e2e.md`, then run `pnpm ttt-doctor --online` and confirm that no Online_Check is printed as `SKIP` with the Fix_Line `Run "pnpm ttt-doctor --online" with the services started.`, which shows that pnpm passed `--online` unchanged to the script
    - Run `pnpm ttt-doctor` without the flag and confirm the Online_Checks print `SKIP` with that Fix_Line and that the exit code is not changed by those `SKIP` results
    - Run `pnpm ttt-doctor --unknown` and confirm the usage line, a non-zero exit code and that the option is not echoed
    - This check uses the network and the running services, so it is not part of the unit tests; record the result in the final report of the task
    - _Requirements: 1.1, 1.12, 1.13, 1.14, 1.15_

  - [x] 15.2 Run the workspace-wide verification
    - Run `pnpm -r typecheck`, `pnpm -r build` and `pnpm -r test`; confirm all existing suites pass with unchanged expectations except the added tests of this feature and the Wallet `webauthn` message text, and that `secrets.guard.test.ts` and `secrets.repo.test.ts` pass
    - Confirm `git status` shows no secret in any tracked or unignored file and that `.kiro/` is not ignored
    - _Requirements: 6.8, 6.10, 16.4, 16.5, 16.6_

- [x] 16. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Every task and sub-task is required; none is optional.
- Each task references specific requirements for traceability.
- Checkpoints ensure incremental validation.
- Property tests validate the universal correctness properties 1 to 20 of the design (one file per property); unit tests validate fixed examples and edge cases.
- Task 15.1 is a manual or release check; the unit tests never use the network.
- Use `pnpm` only; never use `npx`.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "2.1", "3.1", "3.2"] },
    { "id": 2, "tasks": ["1.3", "2.2", "2.3", "2.4", "3.3", "3.5", "3.6", "3.7"] },
    { "id": 3, "tasks": ["2.5", "2.6", "2.7", "2.8", "3.4"] },
    { "id": 4, "tasks": ["3.8", "3.9", "3.10", "3.11", "3.12"] },
    { "id": 5, "tasks": ["4"] },
    { "id": 6, "tasks": ["5.1", "5.3"] },
    { "id": 7, "tasks": ["5.2", "6.1", "6.2", "6.3", "6.4", "6.5", "6.6"] },
    { "id": 8, "tasks": ["6.7", "6.8", "6.9"] },
    { "id": 9, "tasks": ["7"] },
    { "id": 10, "tasks": ["8.1", "8.2", "8.3", "8.5", "9.1"] },
    { "id": 11, "tasks": ["8.4", "8.6", "8.7", "8.8", "8.9", "8.10", "8.11", "8.12", "8.15", "8.16", "9.2"] },
    { "id": 12, "tasks": ["8.13", "8.14"] },
    { "id": 13, "tasks": ["10.1"] },
    { "id": 14, "tasks": ["10.2", "10.3", "10.4", "10.5"] },
    { "id": 15, "tasks": ["11"] },
    { "id": 16, "tasks": ["12.1", "13.1"] },
    { "id": 17, "tasks": ["12.2", "12.3", "13.2"] },
    { "id": 18, "tasks": ["14.1", "14.2", "14.3", "14.4", "14.5"] },
    { "id": 19, "tasks": ["14.6"] },
    { "id": 20, "tasks": ["15.1"] },
    { "id": 21, "tasks": ["15.2"] },
    { "id": 22, "tasks": ["16"] }
  ]
}
```
