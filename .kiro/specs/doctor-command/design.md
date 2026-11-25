# Design Document: doctor-command

## Overview

The Doctor is a read-only diagnostic command for a local Trick or Trust setup, started with `pnpm ttt-doctor` or `pnpm ttt-doctor --online`. It runs a fixed list of Checks, prints one Status_Line per Check (plus one Fix_Line when something is wrong), and exits non-zero when a Required_Check fails. It never prints a secret.

The feature has four parts:

1. **`tools/doctor`**, a new private workspace package `@trick-or-trust/doctor` (the Doctor_Package).
2. **Guard H10**: one stderr line, `Approved in your Wallet. Go ahead.`, when the Guard allows an Owner-approved action.
3. **Wallet H16**: an added sentence in the "no platform authenticator" message.
4. **Docs**: `docs/local-e2e.md`, the READMEs and `docs/kiro-usage.md`.

No security check or decision changes. The only edits to existing packages are additive (two exports in `packages/guard`, one stderr write in `finish`, one string in the Wallet).

### Design decisions

| # | Decision | Rationale |
|---|---|---|
| D1 | `tools/doctor` is TypeScript, strict, built with `tsc` like every other package. A 20-line launcher `tools/doctor/bin/doctor.mjs` (plain JS, no logic) imports `dist/main.js`. | The tech rule says TypeScript everywhere in strict mode. No new dependency is needed: `typescript`, `vitest`, `fast-check` and `@types/node` are already used by the other packages at the same pinned versions. Running `.ts` directly (Node type stripping) is not used: it is not enabled by default before Node 22.18, and the repo uses `.js` import suffixes with `isolatedModules`. |
| D2 | There is exactly one command name: the root script `ttt-doctor`, started as `pnpm ttt-doctor` or `pnpm ttt-doctor --online`. The root `package.json` has no script named `doctor` and no alias. | pnpm has a built-in `pnpm doctor` command that runs pnpm's own checks and wins over a script of the same name. A unique name avoids the clash and any "which command do I run" question. pnpm passes the trailing `--online` to the script unchanged; a verification step proves it (see Testing Strategy). |
| D3 | The Doctor reuses `@trick-or-trust/seal` (`jwkToDid`) and `@trick-or-trust/guard` (`runStatus`, `parseEnvFile`, `resolveLogPath`, `CREW_MATCHERS`, `CREW_COMMAND_REGEX`, `PROTECTED_TOOLS`, `ASSUME_SENSITIVE_FLAG`, `CHECK_PATHS_FLAG`, `STATUS_MESSAGES`). Both are listed under `dependencies` (`workspace:*`) because they are imported at run time; no other entry exists under `dependencies`. `vitest`, `fast-check`, `typescript` and `@types/node` are `devDependencies`. | Dependency direction stays `tools -> packages`. Packages never import the Doctor. There is no third-party runtime package; the workspace links resolve inside the monorepo and the Doctor is never published. |
| D4 | Every Check is a pure function `(CheckContext) => Promise<CheckOutcome>`. All I/O goes through injected ports (fs, git, net, processes, clock, env, agent status). | Satisfies Requirement 15.8 (no real home, Crew files or network in tests). |
| D5 | Output is closed-world. A Check can only return a `SafeDetail`, built by a small set of constructors over a fixed message catalog. One `ReportWriter` prints everything, and it runs a final output gate that hides any line that contains a registered secret (any 8-character window) or anything shaped like a secret. | A secret cannot reach stdout/stderr by construction, and the gate is a second layer if a Check is ever wrong. |
| D6 | The Telegram token is read in memory and used only inside `fetch('https://api.telegram.org/bot<token>/getMe')` in the Doctor process. It is never in a child-process argument, a URL printed anywhere, or an error message. | Requirement 2.3 and 2.4. Node's `fetch` needs no new package. |
| D7 | The secret scan excludes test files by file name (`*.test.ts`, `*.property.test.ts`, and the same for `.tsx`, `.js`, `.mjs`). The Doctor's own sources and tests are covered by a separate guard test that has **no** exclusion. | Requirement 6.8 to 6.11. |
| D8 | Exit code rule: the Doctor exits 0 if and only if no Required_Check result has status `FAIL`. Results with status `SKIP` or `WARN` never change the exit code in either direction (Requirement 1.9). | Skipped Online_Checks and the stale-hooks `SKIP` must not fail the run, and a `WARN` must not hide a `FAIL`. |
| D9 | Crew gateway detection uses the PID in `~/.kiro/crew/gateway.log`, never a process name. The secondary signal is a live process whose executable path contains `\Programs\KiroCrew\`. When neither signal is available the Check is `SKIP`. | Process names are ambiguous (the Kiro IDE process is also named `Kiro`). The log carries the gateway PID and its first line, so the start time is known without guessing. A warning Check that cannot decide must say so and stay out of the exit code. |

### Research findings that shaped the design

- **pnpm shadows `doctor`.** Running `pnpm doctor` in this checkout (pnpm 12.21.0) printed pnpm's own report ("All checks passed"). That is why decision D2 uses the unique name `ttt-doctor`.
- **Crew gateway log.** Each line of `~/.kiro/crew/gateway.log` has the form `HH:MM:SS LEVEL logger [PID n]: msg`, with a local time and no date. The date has to come from the file modification time, with a rollback of one day when the combined time would lie after that modification time (Requirement 9.11 and the Gateway_Start definition).
- **GitHub credential formats.** A GitHub OAuth app client id is 20 characters and the client secret is 40 hex characters ([Threat Dragon setup guide](https://threatdragon.github.io/setup-env/) describes both lengths; recent apps issue ids that start with `Ov23li`, as seen in [this GitHub issue](https://github.com/NousResearch/hermes-agent/issues/16551)). A GitHub App legacy id has the form `Iv1.` plus 16 hex characters. A bare 40-hex string is also what a git commit id looks like, so the secret **scan** only reports a 40-hex value when it sits next to a `client_secret`-style name (see Data Models). Content was rephrased for compliance with licensing restrictions.
- **Existing code to reuse.** `runStatus` prints through an injected `Tty` using the fixed templates in `STATUS_MESSAGES`; `CREW_MATCHERS`, `CREW_COMMAND_REGEX` and the flag constants live in `hooks-check/validate.ts` but `hooks-check` is not exported from the guard package today; `parseEnvFile` and `resolveLogPath` are already exported from the guard index.
- **Registry and Relay entry points.** Both services start from `dist/server.js` (`"start": "node dist/server.js"`). `GET /registry-key` returns `{ did, jwk }` with the public part only. The Relay's CORS middleware runs before routing for every path, so a `GET` of any path with an `Origin` header shows whether that origin is allowed.
- **Existing repo test.** `packages/guard/src/repo.architecture.test.ts` already scans non-test files for Telegram-shaped tokens and requires property-test naming; the Doctor follows the same conventions.

### Assumptions to confirm during implementation

- **Crew log shape.** The line format `HH:MM:SS LEVEL logger [PID n]: msg` and the Crew install path `\Programs\KiroCrew\` come from Requirement 9 and the Glossary. The parser is tolerant of the logger text; a line that does not match is ignored, and a log with no usable line gives `SKIP`.
- **PID reuse.** A PID can be reused by an unrelated process after the gateway exits. The effect is at most a false `WARN` (a Warning_Check never changes the exit code).
- **Other platforms.** The secondary signal needs a Windows executable path, so on other platforms the stale-hooks Check relies on the log signal only and reports `SKIP` when that is not enough.

## Architecture

```mermaid
flowchart TD
    CLI["pnpm ttt-doctor [--online]"] --> L["bin/doctor.mjs (launcher)"]
    L --> M["src/main.ts: parse args, build real ports"]
    M --> R["runner: run Checks in order, catch errors"]
    R --> C1["checks/tools"]
    R --> C2["checks/registry, wallet, relay"]
    R --> C3["checks/secrets (scan)"]
    R --> C4["checks/guard-env, agent, hooks"]
    R --> C5["checks/online (only with --online)"]
    R --> C6["checks/decisions"]
    C1 & C2 & C3 & C4 & C5 & C6 --> P["Ports (injected)"]
    P --> FS["fs"]
    P --> GIT["git"]
    P --> NET["net"]
    P --> PS["process alive + process list"]
    P --> CK["clock, env"]
    P --> AG["agent status"]
    AG -. "reuses" .-> GUARD["@trick-or-trust/guard: runStatus"]
    C2 -. "reuses" .-> SEAL["@trick-or-trust/seal: jwkToDid"]
    C4 -. "reuses" .-> GUARD2["@trick-or-trust/guard: parseEnvFile, CREW_MATCHERS, CREW_COMMAND_REGEX"]
    C1 & C2 & C3 & C4 & C5 & C6 --> O["CheckOutcome (SafeDetail only)"]
    O --> W["ReportWriter + output gate"]
    W --> OUT["stdout / stderr"]
    R --> X["exitCode(results)"]
```

Layers, from the inside out:

- **Pure core** (`safe`, `formats`, `secret-patterns`, `scan`, `hooks`, `crew-gateway`, `env-parse`, `guard-log`, `agent-status` parsing, `runner.exitCode`, `report` formatting): no I/O, no clock, deterministic, property-tested.
- **Checks** (`src/checks/*`): read through ports, call the pure core, return a `CheckOutcome`.
- **Edges** (`real-ports.ts`, `main.ts`, `bin/doctor.mjs`): the only code that touches the real file system, `git`, the network, the process list and `process.exit`.

### Dependency rules

- `tools/doctor` may import `@trick-or-trust/seal` and `@trick-or-trust/guard`. No package or app imports `tools/doctor`.
- `packages/seal` is unchanged. `packages/guard` gets two additive exports (see "Guard changes").
- A repo architecture test in `tools/doctor` asserts: `dependencies` has exactly `@trick-or-trust/seal` and `@trick-or-trust/guard`, both `workspace:*`, and nothing else; no `npx`, no `child_process` import outside `real-ports.ts`, no `fetch` or `process.exit` outside `real-ports.ts` and `main.ts`, and no import of `node:fs` write functions anywhere (read-only guarantee).

### Package layout

```
tools/doctor/
  package.json            name @trick-or-trust/doctor, private, type module, engines node >=22
  tsconfig.json           extends ../../tsconfig.base.json, rootDir src, outDir dist, types ["node"]
  vitest.config.ts        include src/**/*.test.ts, passWithNoTests
  bin/doctor.mjs          launcher: import ../dist/main.js; on missing build prints the fixed line and exits 1
  src/
    main.ts               wiring and exit
    args.ts               parseArgs
    types.ts              Check, CheckOutcome, Status, Severity
    safe.ts               SafeDetail constructors, MESSAGES, FIXES catalogs
    report.ts             ReportWriter, output gate
    runner.ts             runChecks, exitCode, summarize
    ports.ts              port interfaces
    real-ports.ts         production adapters (the only I/O)
    env-parse.ts          lenient dotenv parser for app env files
    formats.ts            validators for every setting
    secret-patterns.ts    detectors shared by scan and guard test
    scan.ts               scanFiles, isScannable
    hooks.ts              validateGuardHooks
    crew-gateway.ts       parseGatewayLog, resolveGatewayStart, matchCrewApp, decideStale (pure)
    agent-status.ts       parseStatusOutput, createAgentStatusPort
    guard-log.ts          readLastDecisions
    checks/               tools, registry, wallet, relay, secrets, guard-env, agent, hooks, online, decisions, index
    testing/              fake ports, runtime secret builders (no secret literals)
```

`package.json` scripts: `build` = `tsc --noEmitOnError`, `typecheck` = `tsc --noEmit`, `test` = `vitest --run`. `dependencies` holds exactly `@trick-or-trust/seal` and `@trick-or-trust/guard`, both `workspace:*`. `devDependencies` hold `typescript`, `vitest`, `fast-check` and `@types/node` at the same pinned versions as `packages/guard`.

Root changes:

- `pnpm-workspace.yaml`: add `'tools/*'` to `packages`.
- Root `package.json` scripts: one new script, `"ttt-doctor": "node tools/doctor/bin/doctor.mjs"`. There is no `doctor` script and no alias. pnpm passes `--online` after the script name unchanged to `bin/doctor.mjs`.
- `pnpm -r build` and `pnpm -r test` pick the package up automatically. Build order is topological, so `guard` builds before `doctor`.

### Launcher and the build chicken-and-egg

`bin/doctor.mjs` does `await import('../dist/main.js')` inside a try/catch. If `dist` is missing, or `dist` fails to load because the guard build is missing (`ERR_MODULE_NOT_FOUND`), it prints `Run "pnpm build" first.` to stderr and exits 1. It contains no check logic and no secret handling, so it needs no tests beyond one example test that spawns it with a missing `dist` (through the injected-path function, not the real tree).

## Components and Interfaces

### Core types (`types.ts`)

```ts
export type Status = 'ok' | 'fail' | 'warn' | 'skip';
export type Severity = 'required' | 'warning';

export interface Check {
  readonly id: string;               // stable, e.g. 'registry.key-format'
  readonly name: string;             // fixed text shown in the Status_Line
  readonly severity: Severity;
  readonly online: boolean;          // Online_Check
  run(ctx: CheckContext): Promise<CheckOutcome>;
}

export interface CheckOutcome {
  readonly status: Status;           // required: ok|fail|skip; warning: ok|warn|skip
  readonly detail: SafeDetail;
  readonly fix?: FixLine;            // present when status is fail or warn (or skip for online)
  readonly items?: readonly SafeDetail[]; // sub-lines (last decisions, scan findings)
}

export interface CheckResult extends CheckOutcome {
  readonly id: string;
  readonly name: string;
  readonly severity: Severity;
}
```

### Safe output (`safe.ts`)

`SafeDetail` and `FixLine` are branded strings that can be created only by the constructors in this module:

```ts
export type SafeDetail = string & { readonly __safe: 'detail' };
export type FixLine = string & { readonly __safe: 'fix' };

export const detail = {
  ok: (): SafeDetail;
  length: (n: number): SafeDetail;                 // "ok, 40 characters"
  format: (name: FormatName): SafeDetail;          // "format ok: P-256 private JWK"
  fixed: (id: MessageId): SafeDetail;              // from the MESSAGES catalog
  status: (code: number): SafeDetail;              // "HTTP 503"
  names: (names: readonly SafeName[]): SafeDetail; // matcher names, after safeName()
};
export function safeName(raw: string): SafeName;   // ^[A-Za-z0-9_@./*-]{1,40}$ and not secret-shaped, else "<other>"
export function fix(id: FixId, vars?: Readonly<Record<string, SafeName>>): FixLine;
```

`MESSAGES` and `FIXES` are `as const` objects with the English text (for example `FIXES.build = 'Run "pnpm build".'`). Free text from files, exceptions or network responses can never enter a `SafeDetail`. The catalogs are the only place output text is written, which also makes the "fixed message" requirements testable by enumeration.

### Report writer (`report.ts`)

```ts
export interface SecretRegistry { add(value: string): void; windows(): ReadonlySet<string>; }
export function formatResult(r: CheckResult): readonly string[];   // pure
export function gate(lines: readonly string[], secrets: SecretRegistry): readonly string[]; // pure
export function writeReport(results: readonly CheckResult[], secrets: SecretRegistry, out: Writer, err: Writer): void;
```

Output shape:

```
OK    node            Node.js 22 or newer
FAIL  wallet.did      VITE_REGISTRY_DID does not match REGISTRY_KEY
      fix: Copy the DID printed by gen-registry-key.mjs into apps/wallet/.env.local and restart the Wallet dev server.
SKIP  online.registry Not checked
      fix: Run "pnpm ttt-doctor --online" with the services started.
...
Summary: 21 OK, 2 WARN, 1 FAIL
```

The gate runs on every output line and on usage and fatal messages:

1. If the line contains any 8-character window of a registered secret, the whole detail is replaced by `MESSAGES.hidden` (the status is kept).
2. If the line matches any secret-shaped detector (bare P-256 private JWK, Telegram token, 40-hex GitHub secret), the same replacement happens.

Checks register every value they read from a secret-carrying source (`SecretRegistry.add`) the moment they read it: the whole raw value, and for `REGISTRY_KEY` also the `d` member. Short values (under 8 characters) are not registered because the 8-character window rule cannot apply; they are never printed either, since only catalog text is printable.

The usage text for an unknown option is also a catalog entry, and the unknown option itself is **not** echoed (it could be a pasted secret).

### Ports (`ports.ts`)

```ts
export interface FsPort {
  platform(): NodeJS.Platform;
  homedir(): string;
  readText(path: string, maxBytes: number): Promise<ReadResult>;   // ok | missing | too_large | not_utf8 | error
  readTail(path: string, maxBytes: number): Promise<ReadResult>;   // ok result carries { truncated: boolean }
  exists(path: string): Promise<boolean>;
  isDirectory(path: string): Promise<boolean>;
  mtimeMs(path: string): Promise<number | undefined>;
}
export interface GitPort {
  /** undefined when git is missing or the directory is not a work tree. */
  listFiles(root: string): Promise<readonly string[] | undefined>;      // git ls-files --cached --others --exclude-standard -z
  isIgnored(root: string, relPath: string): Promise<boolean | undefined>; // git check-ignore -q
}
export interface NetPort {
  get(url: string, opts: { timeoutMs: number; headers?: Record<string, string>; readBody: boolean }):
    Promise<{ kind: 'response'; status: number; headers: Headers; body?: string } | { kind: 'timeout' } | { kind: 'error' }>;
}
export interface ProcessPort {
  /** Process-alive adapter: true or false for a PID, undefined when it cannot be determined. */
  isAlive(pid: number): Promise<boolean | undefined>;
  /** Live processes with their executable path and start time; undefined when the list is unavailable. Never printed. */
  list(): Promise<readonly { exePath: string; startedAtMs: number }[] | undefined>;
}
export interface ClockPort { now(): number; }
export interface EnvPort { get(name: string): string | undefined; }
export interface AgentStatusPort {
  /** Runs the guard's runStatus with a capturing Tty and parses the fixed lines. */
  read(): Promise<AgentStatus>;
}
```

Real adapters (`real-ports.ts`):

- `git` uses `execFile('git', [...args])` with an argument array, never a shell, and never passes a secret (only paths).
- `net.get` uses global `fetch` with `AbortSignal.timeout(timeoutMs)`; it returns `{kind:'error'}` for every thrown error and never exposes `error.message`. It reads the body only when `readBody` is true and caps it at 64 KiB.
- `fs` uses read-only functions of `node:fs/promises` (`readFile` with a size check through `stat`, `open`+`read` for the tail, `access`, `stat`). No write function is imported.
- `process.isAlive(pid)` uses `process.kill(pid, 0)`: success or `EPERM` means alive, `ESRCH` means not alive, anything else returns `undefined`. Signal 0 sends no signal.
- `process.list()` runs a fixed command array on Windows (PowerShell `Get-CimInstance Win32_Process`, selecting `ExecutablePath` and `CreationDate`, no shell string built from input). On other platforms it returns `undefined`, because the Crew_App_Path is a Windows path. Failure returns `undefined`. Nothing from the list is printed; process names are not read at all.
- `agent.read` builds the guard adapters (`createFs`, `createProcess`, `createProcessRunner`, `createClock`) and a capturing `Tty`, calls `runStatus`, and parses the captured lines (see `agent-status.ts`).

### Check context

```ts
export interface CheckContext {
  readonly root: string;                 // This_Checkout: from the launcher's own location, never from cwd
  readonly online: boolean;
  readonly ports: Ports;
  readonly secrets: SecretRegistry;
  readonly shared: SharedReads;          // memoized reads: registry env, wallet env, relay env, guard env, hooks file
}
```

`SharedReads` memoizes each env file read, so the Registry key is read once and the DID is derived once. A read returns a discriminated union (`missing`, `invalid`, `ok` with parsed values), never throws, and registers secret values in `ctx.secrets` as soon as it parses them.

### Check list and mapping to requirements

| Module | Check ids (Status_Lines) | Severity | Requirement |
|---|---|---|---|
| tools | `node.version`, `pnpm.version`, `build.guard-guard`, `build.guard-agent`, `build.registry`, `build.relay` | required | 3 |
| registry | `registry.env-exists`, `registry.env-ignored`, `registry.key`, `registry.github-id`, `registry.github-secret`, `registry.base-url`, `registry.origins` | required | 4 |
| wallet | `wallet.env-exists`, `wallet.env-ignored`, `wallet.did`, `wallet.registry-origin`, `wallet.demo-hosts` | required | 5 |
| relay | `relay.origins` | required | 6.1, 6.2 |
| secrets | `secrets.scan` | warning | 6.3 to 6.8 |
| guard-env | `guardenv.file`, `guardenv.outside-git`, `guardenv.relay-origin`, `guardenv.wallet-url`, `guardenv.telegram-token`, `guardenv.telegram-chat`, `guardenv.workspace-root`, `guardenv.dev-flag` | required | 7 |
| agent | `agent.key` (required), `agent.protection` (warning), `agent.binding` (required), `agent.binding.expiry` (warning) | mixed | 8 |
| hooks | `hooks.file`, `hooks.set`, `hooks.extra`, `hooks.enabled`, `hooks.flags`, `hooks.path` (required); `hooks.stale` (warning) | mixed | 9 |
| online | `online.registry-reachable`, `online.registry-did`, `online.relay-cors`, `online.wallet`, `online.telegram` | required, `online: true` | 10 |
| decisions | `log.last-decisions` | warning | 11 |

`guardenv.dev-flag` is a Check that exists only while `TTT_RELAY_ORIGIN` starts with `http://localhost` or `http://127.0.0.1`; otherwise it returns `skip`.

The checks run in the order of the table. The runner awaits them one after another, so output order is stable. Online checks run sequentially with a 5 s timeout each.

### Runner (`runner.ts`)

```ts
export async function runChecks(checks: readonly Check[], ctx: CheckContext): Promise<CheckResult[]>;
export function exitCode(results: readonly CheckResult[]): 0 | 1;
export function summarize(results: readonly CheckResult[]): { ok: number; warn: number; fail: number };
```

- An Online_Check without `--online` is not run. Its result is `skip` with `FIXES.runOnline` (`Run "pnpm ttt-doctor --online" with the services started.`, Requirement 1.12).
- Every `run` is wrapped in `try/catch`. A throw becomes `{ status: 'fail', detail: MESSAGES.unexpected }` for a required Check, or `warn` for a warning Check, with no exception text, and the loop continues (Requirement 1.10).
- A Check that returns a status not allowed for its severity (for example `warn` from a required Check) is normalized to `fail` by the runner (fail closed).
- `exitCode` returns 0 iff no result has `severity === 'required' && status === 'fail'`.

### Argument parsing (`args.ts`)

`parseArgs(argv)` returns `{ online: boolean } | { usage: true }`. Only `--online` is accepted. Anything else returns `usage`; `main` prints the catalog usage line to stderr (without echoing the argument) and exits 2. (Exit 2 is non-zero as Requirement 1.13 asks, and separates a usage error from a failed Check.)

### Format validators (`formats.ts`)

All pure, all return a boolean or a small discriminated result, none echo the value.

| Validator | Rule |
|---|---|
| `isTelegramToken(v)` | `/^\d{8,10}:[A-Za-z0-9_-]{35}$/` on the whole value |
| `isTelegramChatId(v)` | `/^-?\d{1,20}$/` |
| `isGithubClientId(v)` | `/^(?:Iv1\.[0-9a-f]{16}\|[A-Za-z0-9]{20})$/` |
| `isGithubClientSecret(v)` | `/^[0-9a-f]{40}$/` |
| `parseP256PrivateJwk(text)` | `JSON.parse`, plain object, `kty === 'EC'`, `crv === 'P-256'`, and `x`, `y`, `d` are strings matching `/^[A-Za-z0-9_-]{42}[AQgw]$/` (43 base64url characters that decode to exactly 32 bytes). Extra members (`kid`, `alg`) are allowed. Returns `{ ok: true, publicPart: {kty,crv,x,y}, secrets: [d, raw] }` or `{ ok: false }` |
| `parseOrigin(v)` | `new URL(v)`, protocol `http:` or `https:`, no credentials, and `url.origin === v` (so no path, no trailing slash) |
| `parseOriginList(v)` | split on `,`, trim, each entry passes `parseOrigin`; same rule as `apps/registry/src/config.ts` |
| `isHttpUrl(v)` | `new URL(v)` with protocol `http:` or `https:` |
| `isLocalHttpOrigin(v)` | starts with `http://localhost` or `http://127.0.0.1` |

`jwkToDid` from the seal derives the Registry_Did from `publicPart`. A DID is public data, but it is still never printed (Requirement 5.3).

### Env parsing (`env-parse.ts`)

The app env files (`apps/registry/.env`, `apps/wallet/.env.local`, `apps/relay/.env`) are read by `node --env-file` and by Vite, whose syntax is looser than the Guard's. `parseDotenv(text)` is a small lenient parser: it skips blank lines and `#` comments, accepts an optional `export ` prefix, splits on the first `=`, and removes one pair of matching single or double quotes. It never throws and never returns the raw line. `guard.env` is parsed with the guard's own `parseEnvFile`, so the Doctor accepts and rejects exactly what the Guard does.

### Secret scan (`secret-patterns.ts`, `scan.ts`)

Three detectors, shared by the scan and by the Doctor-source guard test:

| Kind | Detector (applied to text) |
|---|---|
| `p256-private-jwk` | Find each `{...}` span with no nested braces and at most 1000 characters (also with `\"` escaped quotes unescaped first), `JSON.parse` it, and apply `parseP256PrivateJwk`. |
| `github-client-secret` | `/client[_-]?secret["']?\s*[:=]\s*["']?[0-9a-f]{40}(?![0-9a-f])/i` |
| `telegram-bot-token` | `/(?<![A-Za-z0-9_-])\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/` |

Context is required for the GitHub secret because a bare 40-hex value is also a git commit id. Pure functions:

```ts
export type SecretKind = 'p256-private-jwk' | 'github-client-secret' | 'telegram-bot-token';
export function detectSecretKinds(text: string): readonly SecretKind[];   // no positions, no matched text
export function isScannable(relPath: string, sizeBytes: number): boolean;
```

`isScannable` is false when the path has a test-file suffix (`/\.test\.[cm]?[jt]sx?$/`, which covers `*.property.test.ts`), when a path segment is `node_modules` or `dist`, or when the size exceeds 1 MiB. The scan never receives paths that git lists as ignored, because it starts from `git ls-files --cached --others --exclude-standard`.

`scanFiles(ports, root, files)` reads each scannable file, skips files that are not valid UTF-8 (`ReadResult.not_utf8`), and returns `{ path, kind }[]` only. A finding prints as `<path>: <kind>` with the path passed through the output gate; the matched text and line number are never kept in memory beyond the detector call.

`.env.example` files are scanned like any other file (Requirement 6.4); an empty `REGISTRY_KEY=` there is not a finding.

### Hooks validator (`hooks.ts`)

```ts
export interface HookFindings {
  readonly fileValid: boolean;                 // JSON object with a hooks array
  readonly missing: readonly string[];         // canonical matchers with count 0
  readonly duplicated: readonly string[];      // canonical matchers with count > 1
  readonly extra: readonly string[];           // safeName()d matchers of Guard-targeting hooks outside the set
  readonly disabled: readonly string[];        // canonical matchers whose hook has enabled !== true
  readonly badFlags: readonly string[];        // canonical matchers whose command lacks the right flag or fails CREW_COMMAND_REGEX
  readonly foreignPaths: readonly string[];    // canonical matchers whose guard.js path is not this checkout's
  readonly guardPaths: readonly { matcher: string; path: string }[]; // for the existence check
}
export function validateGuardHooks(json: unknown, input: { checkout: string; platform: NodeJS.Platform }): HookFindings;
```

Rules:

- The hooks list comes from `FORMATS.crew.hooks(json)`, so the Doctor and `validateCrewHooks` read the same shape.
- The canonical set is `CREW_MATCHERS` from the guard (`execute_bash`, `fs_write`, `*trick-or-trust*`, `fs_read`, `grep`, `glob`). The expected flag for a matcher in `PROTECTED_TOOLS` is `--check-paths=<matcher>`, for the others `--assume-sensitive` (the same rule as `validateCrewHooks`).
- A hook "targets the Guard" if its command contains `guard.js` or `ttt-guard` (same pattern as the guard's `GUARD_BIN`). A Guard-targeting hook whose matcher is not canonical goes to `extra`.
- A command passes the flag rule when it satisfies `CREW_COMMAND_REGEX` **and** ends with the expected flag.
- The path rule extracts the quoted path with `/^node "([^"]*)" /`, normalizes `\` to `/`, strips trailing `/`, lowercases on `win32`, and compares it with `<checkout>/packages/guard/dist/bin/guard.js` normalized the same way.
- The function is pure: it does not check that the file exists. `checks/hooks.ts` does that through `FsPort.exists` for each entry of `guardPaths`.

Check mapping: `hooks.file` (valid JSON and shape), `hooks.set` (`missing` and `duplicated` empty), `hooks.extra`, `hooks.enabled`, `hooks.flags`, `hooks.path` (no `foreignPaths` and every path exists). The failing detail lists only canonical matcher names (a fixed set) or `safeName()` output. Each failure of `hooks.path` carries `FIXES.guardRoot`, which points to the `GUARD_ROOT` step of the Local_E2E_Guide.

`hooks.stale` (warning) is described in the next section.

### Crew stale-hooks detection (`crew-gateway.ts`, `checks/hooks.ts`)

The Doctor never matches a process by name. It follows Requirements 9.11 to 9.17.

**Pure functions** (all deterministic; time zone and "now" are inputs):

```ts
export interface GatewayLog { readonly pid?: number; readonly startTime?: { h: number; m: number; s: number }; }
export function parseGatewayLog(text: string, truncated: boolean): GatewayLog;
export function resolveGatewayStart(t: { h: number; m: number; s: number }, logMtimeMs: number): number; // epoch ms, local time zone
export function matchCrewApp(procs: readonly { exePath: string; startedAtMs: number }[]): readonly number[]; // start times
export type StaleResult = 'ok' | 'warn' | 'skip';
export function decideStale(i: {
  hooksMtimeMs: number | undefined;
  log: { pid?: number; startMs?: number };
  pidAlive: boolean | undefined;
  crewAppStarts: readonly number[] | undefined;
}): StaleResult;
```

- **`parseGatewayLog`**: reads the text line by line with `/^(\d{2}):(\d{2}):(\d{2})\s+\S+\s+.*?\[PID (\d+)\]:/`. `pid` is the number of the **last** matching line. `startTime` is the time of the **first** matching line whose PID equals that `pid`. A line whose time is out of range (hour over 23, minute or second over 59) does not count as a start line. When `truncated` is true (the file was larger than the read window) the first line of the window is dropped because it may be cut, and if the earliest matching line for `pid` is also the first complete line of the window, the real start may lie outside the window, so `startTime` is left `undefined`. Only the numbers `pid`, `h`, `m`, `s` leave the function; no message text is kept.
- **`resolveGatewayStart`**: builds the local date-time with the date of the log modification time and the given time of day. If that value is later than the modification time, it is moved back one calendar day (midnight rollover, Requirement 9.11).
- **`matchCrewApp`**: keeps a process only when its `exePath`, with `/` turned into `\` and compared case-insensitively, contains `\Programs\KiroCrew\`. The process name is never read. A Kiro IDE process under `%LOCALAPPDATA%\Programs\Kiro\` does not contain that fragment and does not match (Requirement 9.15), including when its name is `Kiro`.
- **`decideStale`**, in this order:
  1. `hooksMtimeMs` is `undefined`: `skip`.
  2. `log.pid` and `log.startMs` are both known (primary signal): `pidAlive === true` gives `warn` when `hooksMtimeMs > startMs` and `ok` otherwise; `pidAlive === false` or `undefined` gives `skip` (Requirement 9.12, 9.13, 9.16).
  3. Otherwise (pid or start unknown), use the secondary signal: `crewAppStarts` undefined or empty gives `skip`; else `warn` when `hooksMtimeMs` is later than the earliest of those start times, and `ok` otherwise (Requirement 9.14, 9.16). The earliest start is used because the oldest live Crew process is the one most likely to hold old hooks in memory.

**The Check** reads `hooks.json` mtime through `fs.mtimeMs`, reads the log through `fs.readTail(gatewayLog, 1 MiB)` plus `fs.mtimeMs(gatewayLog)`, asks `process.isAlive(pid)` only when a pid was found, and calls `process.list()` only when the primary signal is incomplete. A missing log, a log with no marker, an unparseable start, a missing mtime or an unavailable process list all lead to `skip` with `MESSAGES.staleUnknown`. `warn` prints `Crew may still use old hooks: quit it from the tray and start it again` (a catalog entry) with the Fix_Line `Quit Crew from the tray and start it again.`; `ok` prints `MESSAGES.staleOk`.

**Privacy.** The PID, the times and the process list stay in memory and are never printed. The log text is not registered or echoed; the output gate (Requirement 2) still runs over the final lines, so even a secret that appeared in a log message cannot appear in the output. The Check is a Warning_Check, so `skip` and `warn` never change the exit code.

### Agent status (`agent-status.ts`)

`createAgentStatusPort(guardDeps)` calls `runStatus(deps)` from the guard with a capturing `Tty` (`write` and `writeError` push to arrays) and returns:

```ts
export interface AgentStatus {
  readonly keyReadable: boolean;                       // runStatus returned 0
  readonly protection?: 'strong' | 'weak' | 'mode-only';
  readonly binding: 'valid' | 'not-valid' | 'none' | 'unreadable' | 'unknown';
  readonly expires?: string;                           // ISO date, display only
}
export function parseStatusOutput(exit: 0 | 1, lines: readonly string[]): AgentStatus;  // pure
```

`parseStatusOutput` matches lines against regular expressions **derived from the guard's own `STATUS_MESSAGES` templates** (`STATUS_MESSAGES.protection`, `.valid`, `.notValid`, `.noBinding`, `.bindingUnreadable`, `.expires`), so a wording change in the guard breaks the unit test instead of silently making the Doctor wrong. The `Agent_Did` line is ignored. The Doctor never prints a captured line; it prints only the parsed enumerations and the expiry date. Binding logic and ACL logic are not duplicated.

Mapping: `agent.key` fails when `keyReadable` is false (`Run "ttt-agent init".`); `agent.protection` warns on `weak` or `mode-only` (`Run "ttt-agent protect".`); `agent.binding` passes only for `valid` and prints the expiry, else fails with `Run "ttt-agent bind".`; `agent.binding.expiry` (warning) warns with `Run "ttt-agent bind" again.` when a valid binding has 7 days or fewer left, is `SKIP` without a valid binding. On non-Windows platforms `runStatus` already reports the platform's level, so no special case exists in the Doctor.

### Last decisions (`guard-log.ts`)

```ts
export interface Decision { readonly at: number; readonly decision: 'allow' | 'deny'; readonly tool: SafeName | '<other>'; }
export function readLastDecisions(tail: string, count: 3): readonly Decision[];  // pure
```

Takes the last 64 KiB of the file, drops the first (possibly cut) line when the file was larger, parses each line as JSON, keeps only lines with a finite numeric `at`, `decision` equal to `allow` or `deny`, and a string `tool`. Only those three fields are read: `challengeId`, `reason` and any `tool_input` are never accessed. `tool` goes through `safeName()` and is cut to 40 characters **before** the charset test only when the original length is at most 40; a longer name prints as `<other>`. The path comes from the guard's `resolveLogPath({ logPath: env TTT_GUARD_LOG, agentStore: env TTT_AGENT_STORE }, fs)`.

The Check `log.last-decisions` is a warning Check: `ok` with up to 3 `items` (`HH:MM:SS allow execute_bash`, local time), or `warn` with `Run an action in Crew and check again.` when the file is missing or has no valid line.

### Online checks (`checks/online.ts`)

All use `GET` only, with `timeoutMs: 5000`. Status codes print as `HTTP <n>`; response bodies are never printed.

| Check | Request | Pass rule |
|---|---|---|
| `online.registry-reachable` | `GET <PUBLIC_BASE_URL>/registry-key` (falls back to `http://localhost:8787` when the Registry env is unreadable) | 2xx |
| `online.registry-did` | same response, body read | JSON `did` equals `VITE_REGISTRY_DID`; prints `OK` or the fixed mismatch message. If the Wallet DID is unreadable, `FAIL` with a fixed message |
| `online.relay-cors` | `GET <Relay_Origin>/v1/challenges/doctor-probe` with `Origin: <Wallet_Origin>` | `Access-Control-Allow-Origin` equals the Wallet origin; the status code is ignored (the CORS middleware runs for every path) |
| `online.wallet` | `GET <Wallet_Origin>/` | any HTTP response (the dev server is up) |
| `online.telegram` | `GET https://api.telegram.org/bot<token>/getMe` | 2xx; the token comes from the parsed Guard_Env_File in memory and is used only to build this URL |

A `timeout` result is `FAIL` with `MESSAGES.timeout` and a Fix_Line naming the service (`Start the Registry: ...`). A network `error` result is `FAIL` with `MESSAGES.unreachable`. If an offline prerequisite failed, the online Check still runs when it can (Requirement 10.10) and reports the unreachable prerequisite with a fixed message. The Doctor sends no body, creates no challenge, binding or credential, and imports no LLM client.

## Data Models

### Configuration constants

```ts
export const DEFAULTS = {
  walletOrigin: 'http://localhost:5173',
  relayOrigin: 'http://localhost:8788',
  registryOrigin: 'http://localhost:8787',
  scanMaxBytes: 1_048_576,        // 1 MiB
  envMaxBytes: 65_536,
  logTailBytes: 65_536,           // 64 KiB
  gatewayLogTailBytes: 1_048_576, // 1 MiB window of the Crew_Gateway_Log
  lastDecisions: 3,
  toolNameMax: 40,
  onlineTimeoutMs: 5000,
  responseBodyMaxBytes: 65_536,
} as const;
export const FILES = {
  registryEnv: 'apps/registry/.env',
  walletEnv: 'apps/wallet/.env.local',
  relayEnv: 'apps/relay/.env',
  crewHooks: '.kiro/crew/hooks.json',      // relative to the home directory
  crewGatewayLog: '.kiro/crew/gateway.log', // relative to the home directory
  guardBin: 'packages/guard/dist/bin/guard.js',
  agentBin: 'packages/guard/dist/bin/agent.js',
  registryEntry: 'apps/registry/dist/server.js',
  relayEntry: 'apps/relay/dist/server.js',
} as const;
```

Paths resolve against `ctx.root`, the checkout that contains the Doctor script, so the Doctor behaves the same from any working directory.

### Settings read by each group

| Source | Variables | Secret handling |
|---|---|---|
| `apps/registry/.env` | `REGISTRY_KEY` (secret), `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` (secret), `PUBLIC_BASE_URL`, `REGISTRY_ALLOWED_ORIGINS` | secrets registered on read; printed only as `OK`, a format name, or a length |
| `apps/wallet/.env.local` | `VITE_REGISTRY_ORIGIN`, `VITE_REGISTRY_DID`, `VITE_DEMO_HOSTS` | the DID is registered in the registry as a value never printed |
| `apps/relay/.env` | `RELAY_ALLOWED_ORIGINS` | none |
| `guard.env` | `TTT_RELAY_ORIGIN`, `TTT_WALLET_URL`, `TTT_TELEGRAM_BOT_TOKEN` (secret), `TTT_TELEGRAM_CHAT_ID`, `TTT_WORKSPACE_ROOT`, `TTT_GUARD_DEV`, plus `TTT_AGENT_STORE`, `TTT_GUARD_LOG` | token registered; every other value from this file that is not one of the validated public values is registered too |

`guard.env` path: `TTT_GUARD_ENV_FILE` from the environment, else `<homedir>/.trick-or-trust/guard.env` (same rule as `loadEnvSources`). `TTT_WORKSPACE_ROOT` must be an existing directory and must differ from the documentation placeholder `C:\path\to\trick-or-trust` (compared after slash and case normalization).

### Check result record

```ts
interface CheckResult {
  id: string; name: string; severity: 'required' | 'warning';
  status: 'ok' | 'fail' | 'warn' | 'skip';
  detail: SafeDetail; fix?: FixLine; items?: readonly SafeDetail[];
}
```

### Hook entry (as read, untrusted)

```ts
// Parsed from ~/.kiro/crew/hooks.json; every field is `unknown` until validated.
{ id, name, event: 'PreToolUse', matcher: string, command: string, timeout: 300, enabled: true }
```

### Crew gateway log line (as read, untrusted)

```
HH:MM:SS LEVEL logger [PID n]: msg      // local time, no date
```

The Doctor reads only the time of day and `n`. `msg` is never kept.

### Guard log line (as read, untrusted)

```ts
{ at: number, decision: 'allow' | 'deny', tool: string, challengeId: string, reason: string }
// The Doctor reads at, decision and tool only.
```

## Guard changes (H10)

### Placement

`packages/guard/src/guard.ts`, function `finish`. Today:

```ts
async function finish(flow: Flow, outcome: Outcome): Promise<0 | 2> {
  await recordIfDenied(flow, outcome).catch(() => undefined);
  const final = flow.state.sensitive ? await recordDecision(flow, outcome) : outcome;
  if (final.exit === 0) return 0;
  flow.deps.proc.stderr(...);
  return 2;
}
```

Change:

1. Add `approved: boolean` (initially `false`) to `State`.
2. In `approve`, after `verifyAnswer` returns, set `flow.state.approved = true` only when the outcome has `exit === 0`. This is the single place where an Owner answer is verified successfully, so only an Owner-approved action can set it. A decline, a timeout, a path check and a non-sensitive allow never reach it.
3. In `finish`, after `recordDecision` has appended the log entry and returned `final`:

```ts
if (final.exit === 0) {
  if (flow.state.approved) flow.deps.proc.stderr(`${APPROVED_LINE}\n`);
  return 0;
}
```

`APPROVED_LINE = 'Approved in your Wallet. Go ahead.'` is an exported constant next to the other Guard messages.

Why this satisfies the requirements:

- The write happens after `appendDecisionLog`, so when the log write fails `recordDecision` returns `deny('log_unavailable')`, `final.exit` is 2, and the approval line is not written (12.5).
- A denied action takes the existing deny path with its own message and never sees `approved` used (12.4).
- A non-sensitive allow and a `--check-paths` allow return `ALLOW` with `approved === false`, so nothing is written (12.3).
- The exit code and stdout are untouched: the Guard never writes to stdout, and the exit code is still `0` (12.2, 12.6).
- The approval line contains no variable text, so it needs no `redact`.

`unchanged-decisions.property.test.ts` already asserts exit-code and stdout invariance; it gets an added assertion that stderr is either empty or exactly the approval line (allowed and sensitive) for allows.

### Additive exports for the Doctor

In `packages/guard/package.json`, add the subpath export `"./hooks-check": { "types": "./dist/hooks-check/index.d.ts", "default": "./dist/hooks-check/index.js" }`. In `packages/guard/src/hooks-check/index.ts`, also export `CHECK_PATHS_FLAG` and `PROTECTED_TOOLS` (already exported from `validate.ts`). In `packages/guard/src/index.ts`, add `export { STATUS_MESSAGES } from './agent-cli/init-messages.js';`. None of these touches a decision path.

## Wallet changes (H16)

In `apps/wallet/src/key-protection.ts`, change only the `webauthn` entry of `MISSING_MESSAGES`:

```ts
webauthn:
  'This browser has no WebAuthn passkey support with a built-in (platform) authenticator. Try Microsoft Edge or Google Chrome.',
```

`checkPlatform` is unchanged, so the same browsers are accepted and refused. The other four messages are unchanged. The existing `key-protection.test.ts` case for `webauthn` (`word: /WebAuthn/`) keeps passing; a new assertion checks that the message ends with `Try Microsoft Edge or Google Chrome.` and that the other four messages are equal to their previous text (copied as fixed expectations).

## Documentation plan

| File | Change |
|---|---|
| `README.md` (root) | New "Check your setup" section: `pnpm ttt-doctor` and `pnpm ttt-doctor --online`, one sample output block, and a note that `pnpm doctor` is a built-in pnpm command and is unrelated. |
| `docs/local-e2e.md` | Starts with "Run `pnpm ttt-doctor`" and repeats it after each numbered setup step. Adds a table of the three DIDs (Owner DID: the person, shown in the Wallet, copy nowhere; Agent DID: the agent key, shown by `ttt-agent status`/`init`, used by `ttt-agent bind` and appears in the binding; Registry issuer DID: the Registry key, printed by `gen-registry-key.mjs`, copy into `VITE_REGISTRY_DID`). Notes the Edge first-use flow (Microsoft Password Manager PIN, then a second passkey confirmation for PRF). Tells the reader to send the bot a new message before reading the chat id. Replaces the `PASTE_TOKEN` command with one that reads the token from `guard.env` in memory (a PowerShell variable assigned from the file's `TTT_TELEGRAM_BOT_TOKEN=` line, then `getUpdates` with `"…/bot$token/getUpdates"`), so no command line holds a literal token. Adds the sentence that Crew must be quit from the tray and started again after a `hooks.json` change (the troubleshooting row already says so). |
| `packages/guard/README.md` | Describes the approval line on stderr and when it appears. |
| `apps/wallet/README.md` | Describes the new passkey message and the browsers to try. |
| `tools/doctor/README.md` | Checks, flags, exit codes, the privacy guarantee, how to add a Check. |
| `docs/kiro-usage.md` | A new section: the spec (requirements, design, tasks), property-based tests protecting the "no secret printed" and "fail closed" rules, and the Guard hook family that the Doctor verifies. |

A docs test in `tools/doctor` (example-based) asserts that `docs/local-e2e.md` contains no line matching the Telegram token detector, that its first instruction is the Doctor, and that it contains the three-DID table headings.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Scope: the tests below cover the Doctor's pure core (formatters, validators, parsers, the scan, the hooks validator, the Crew gateway log parser and stale decision, the exit code rule) and to the Guard's decision flow. It does not apply to the real adapters (`git`, `fetch`, process listing), to documentation content, or to the build and workspace wiring; those use examples and smoke tests (see Testing Strategy).

**Reflection.** The prework produced about 24 candidate properties. These were merged; the four Crew gateway criteria 9.11 to 9.16 became three properties (log parsing, start-date resolution, stale decision), because the parse, the date arithmetic and the decision table fail in different ways: one-line-per-check, fix-line placement and the summary counts became one report-format property; the three "no secret printed" criteria (2.1, 2.2, 2.5, 2.6) became one leak property, with the command-line and URL rule (2.3, 2.4) kept apart because it observes the ports, not the output; the hooks "missing, extra, disabled, duplicated, bad flag, foreign path" criteria became one mutation property plus one "correct set passes" property; the Guard approval-line cases (12.1 to 12.5) were folded into the Guard invariance property.

### Property 1: Report format

*For any* list of Check results, the formatted report has exactly one Status_Line per result whose first word is its status; for every result with status `FAIL` or `WARN` that has a Fix_Line, the line directly after its Status_Line is that Fix_Line; and the final Summary line shows counts equal to the number of results with status `OK`, `WARN` and `FAIL`.

**Validates: Requirements 1.4, 1.5, 1.6, 1.11**

### Property 2: Exit code rule

*For any* list of Check results, `exitCode` returns 0 if and only if no result with severity `required` has status `FAIL`; results with severity `warning`, and results with status `WARN` or `SKIP`, never change the value.

**Validates: Requirements 1.7, 1.8, 1.9**

### Property 3: A throwing Check is isolated

*For any* list of Checks in which any subset throws an error with any message, the runner returns exactly one result per Check, every throwing Check has status `FAIL` (required) or `WARN` (warning) with the fixed message, the exception text appears in no result, and every non-throwing Check still returns its own result.

**Validates: Requirements 1.10**

### Property 4: Unknown options are rejected and not echoed

*For any* argument list that contains a string other than `--online`, `parseArgs` returns a usage result, the exit code is non-zero, and the printed usage text does not contain that string.

**Validates: Requirements 1.13**

### Property 5: No secret reaches the output

*For any* Secret_Value of any kind (P-256 private JWK, GitHub client secret, Telegram bot token, agent private key, credential) placed in any input the Doctor reads (Registry_Env, Wallet_Env, Relay_Env, Guard_Env_File, `.env.example`, a tracked file, `hooks.json`, the message text of a Crew_Gateway_Log line, the Agent_Store, the Guard_Log tool name), and for any network or parse error whose message contains that value, the complete output (stdout and stderr) of a full `--online` run contains no substring of the value that is 8 characters or longer.

**Validates: Requirements 2.1, 2.2, 2.5, 2.6, 4.4, 5.3, 7.6, 8.7**

### Property 6: Secrets stay out of command lines and URLs

*For any* Telegram bot token in the Guard_Env_File, every child-process argument array and every requested URL recorded by the fake ports contains the token only in the path of a URL whose host is `api.telegram.org`, never in a process argument, a query string, or a request to another host; and for any other Secret_Value, no recorded argument or URL contains it.

**Validates: Requirements 2.3, 2.4**

### Property 7: Last decisions reader

*For any* Guard_Log text made of well-formed lines, malformed lines (invalid JSON, wrong field types) and a possibly cut first line, `readLastDecisions` returns the last at most 3 well-formed entries in file order, ignores every malformed line, returns only `at`, `decision` and a tool name of at most 40 characters from the safe character set (otherwise `<other>`), and the rendered lines contain neither the `challengeId` nor the `reason` of any entry.

**Validates: Requirements 2.7, 11.2, 11.3, 11.5, 11.6**

### Property 8: P-256 private JWK validation

*For any* generated P-256 key pair exported as a JWK, `parseP256PrivateJwk` accepts the private JWK and returns a public part equal to `{kty, crv, x, y}`; and *for any* mutation that changes `kty` or `crv`, removes `x`, `y` or `d`, changes a coordinate length, inserts a character outside the base64url set, or is not valid JSON, it rejects the value.

**Validates: Requirements 4.3**

### Property 9: Setting format validators

*For any* generated string built from the documented format (Telegram token `\d{8,10}:[A-Za-z0-9_-]{35}`, signed numeric chat id, 40-hex GitHub client secret, 20-character GitHub client id, origin without path or trailing slash), the matching validator accepts it; and *for any* single-edit mutation that breaks the format (wrong length, an extra character, a trailing slash or path on an origin, a non-numeric chat id), it rejects it.

**Validates: Requirements 4.5, 4.6, 4.7, 7.4, 7.5, 7.6, 7.7**

### Property 10: Registry DID derivation and comparison

*For any* P-256 key pair, the DID the Doctor derives from the private JWK equals `jwkToDid` of its public part, the DID comparison Check is `OK` when `VITE_REGISTRY_DID` equals it, and it is `FAIL` with the fixed mismatch message when `VITE_REGISTRY_DID` differs in any one character; and the output contains neither DID.

**Validates: Requirements 5.3, 5.4, 5.5, 5.6**

### Property 11: Secret detection by kind

*For any* generated secret of kind P-256 private JWK, GitHub client secret (next to a `client_secret`-style name) or Telegram bot token, embedded in any surrounding text, `detectSecretKinds` reports that kind; *for any* 40-hex value without a `client_secret`-style name and *for any* public JWK, it reports nothing; and every scan finding is rendered as only the file path and the kind.

**Validates: Requirements 6.3, 6.4, 6.5**

### Property 12: Scan scope

*For any* generated secret-shaped value written to a file whose name ends in `.test.ts` or `.property.test.ts` (also `.tsx`, `.js`, `.mjs`), the secret scan reports no finding for that file; and *for any* such value written to a file with any other name, including `.env.example`, the scan reports exactly one finding for it.

**Validates: Requirements 6.4, 6.8, 6.11**

### Property 13: Oversize and non-text files are skipped

*For any* file larger than 1 MiB, and *for any* file whose bytes are not valid UTF-8, the secret scan skips it and reports no finding for it, even when it contains a secret-shaped value.

**Validates: Requirements 6.6**

### Property 14: Correct hook set passes

*For any* checkout path and platform, the Guard_Hook_Set with the correct commands for that checkout (any order, any extra non-Guard hooks, either path separator style, any drive-letter case on `win32`) produces no finding from `validateGuardHooks`.

**Validates: Requirements 9.2, 9.6, 9.7, 9.8, 9.18**

### Property 15: Broken hook sets are always reported

*For any* correct hook set mutated by removing a hook, duplicating a hook, adding a Guard-targeting hook with a matcher outside the set, setting `enabled` to a value other than `true`, changing the flag, or pointing the command at another checkout's `guard.js`, `validateGuardHooks` reports at least one finding, and the finding is in the category of the mutation (`missing`, `duplicated`, `extra`, `disabled`, `badFlags`, `foreignPaths`).

**Validates: Requirements 9.3, 9.4, 9.5, 9.6, 9.7, 9.9, 9.18**

### Property 16: Agent status parsing

*For any* combination of `runStatus` output lines built from the guard's `STATUS_MESSAGES` templates (any protection level, binding valid, not valid with any reason, none or unreadable, with or without an expiry line) and any exit code, `parseStatusOutput` returns the matching `protection`, `binding` and `expires` values, and `keyReadable` is true exactly when the exit code is 0.

**Validates: Requirements 8.3, 8.4, 8.5, 8.6, 8.8**

### Property 17: Guard decisions and streams are unchanged except for the approval line

*For any* generated tool call, Policy and Relay answer sequence, the Guard's exit code and stdout equal those of the Guard before this change; stdout is always empty; and stderr equals exactly `Approved in your Wallet. Go ahead.` plus a newline if and only if the call was sensitive, the Owner's answer verified, and the decision entry was appended to the Guard_Log, and is otherwise equal to the stderr of the Guard before this change.

**Validates: Requirements 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7**

### Property 18: Gateway log parsing

*For any* generated Crew_Gateway_Log made of lines of the form `HH:MM:SS LEVEL logger [PID n]: msg` (with any messages, several different PIDs in any order, and interleaved lines that carry no marker), `parseGatewayLog` returns as `pid` the number of the last line that carries a marker, and as `startTime` the time of the first line that carries that same PID; and *for any* log without a marker, or whose first line for that PID has an out-of-range time, it returns no `startTime` (or no `pid`) instead of a guess; and the result contains no message text.

**Validates: Requirements 9.11, 9.16, 9.17**

### Property 19: Gateway start date resolution

*For any* time of day and any log modification time, `resolveGatewayStart` returns a local date-time with that time of day that is not later than the modification time and is less than 24 hours before it (the modification-time date, or the previous day when the combined time would be later).

**Validates: Requirements 9.11**

### Property 20: Stale-hooks decision

*For any* combination of hooks-file modification time, Gateway_Pid, Gateway_Start, process-alive answer (true, false, unknown) and list of live processes with executable paths and start times: when the pid and start are known and the process is alive, the result is `warn` if and only if the hooks modification time is later than the Gateway_Start, and `ok` otherwise; when the pid is known but not alive or its liveness is unknown, the result is `skip`; when the pid or start is unknown, the result depends only on the processes whose executable path contains `\Programs\KiroCrew\` (no match gives `skip`, otherwise `warn` if and only if the hooks modification time is later than the earliest matching start); a process whose path does not contain that fragment never influences the result, whatever its name; and the result is never `fail`.

**Validates: Requirements 9.12, 9.13, 9.14, 9.15, 9.16**

## Error Handling

The Doctor fails closed: anything it cannot determine is reported as `FAIL` (required) or `WARN` (warning), never as `OK`. Every message is a catalog entry; no error path formats an exception, a response body or a file line.

| Situation | Result | Printed text |
|---|---|---|
| A Check throws | `FAIL` (required) or `WARN` (warning); the run continues | `MESSAGES.unexpected` (fixed) |
| A Check returns a status its severity does not allow | normalized to `FAIL` | the Check's own detail |
| Env file missing | `FAIL`, with the Fix_Line that copies the `.env.example` | `MESSAGES.missingFile` |
| Env file too large (over 64 KiB) or not UTF-8 | `FAIL` | `MESSAGES.unreadableFile` |
| `REGISTRY_KEY` not JSON or not a P-256 private JWK | `FAIL`; dependent DID and online checks report `Fix REGISTRY_KEY first.` | `MESSAGES.badKeyFormat` |
| `guard.env` has a line the parser rejects | `FAIL` for `guardenv.file`; later `guardenv.*` Checks are `FAIL` with `MESSAGES.fixFileFirst` | fixed |
| `git` missing or not a work tree | `secrets.scan` is `WARN`; `registry.env-ignored` and `wallet.env-ignored` are `FAIL` (cannot confirm the file is ignored) | `MESSAGES.noGit` |
| `pnpm --version` fails | `FAIL` | `MESSAGES.noPnpm` |
| `runStatus` returns 1 | `agent.key` `FAIL`; `agent.protection` and `agent.binding` `FAIL`/`WARN` with `MESSAGES.fixKeyFirst` | fixed |
| `hooks.json` missing or not JSON | `hooks.file` `FAIL`; the other `hooks.*` Checks are `FAIL` with `MESSAGES.fixFileFirst` | fixed |
| `gateway.log` missing, no `[PID n]` marker, start time unparseable or cut off by the read window | `hooks.stale` is `SKIP`; the secondary signal is tried | `MESSAGES.staleUnknown` |
| Gateway PID not alive, liveness unknown, or no live process under `\Programs\KiroCrew\` | `hooks.stale` is `SKIP`; exit code unchanged | `MESSAGES.staleUnknown` |
| Process list unavailable (command fails, non-Windows) | `hooks.stale` is `SKIP` | `MESSAGES.staleUnknown` |
| `hooks.json` modification time unavailable | `hooks.stale` is `SKIP` | `MESSAGES.staleUnknown` |
| Guard_Log missing or empty | `WARN` | fixed, with `Run an action in Crew and check again.` |
| Online request times out (5 s) | `FAIL` | `MESSAGES.timeout` and a Fix_Line naming the service |
| Online request fails at network level | `FAIL` | `MESSAGES.unreachable` |
| Service answers an error status | `FAIL` | `HTTP <status>` only; the body is not read for error statuses |
| Unknown command-line option | usage on stderr, exit 2 | `MESSAGES.usage`; the option is not echoed |
| A line fails the output gate | the detail is replaced, the status is kept | `MESSAGES.hidden` |
| `dist` missing when the launcher starts | exit 1 | `Run "pnpm build" first.` |

Guard H10 error handling: if `proc.stderr` throws while writing the approval line, the exception is not caught by new code but `finish` is already inside the `runGuard` catch path; to keep the exit code stable the write is wrapped in a `try { ... } catch { /* the decision is already logged */ }`, so a stderr failure cannot turn an approved action into a different exit code. Wallet H16 has no new error path.

Read-only guarantee: the real fs adapter imports only read functions, `git` is invoked only with `ls-files`, `check-ignore` and `rev-parse`, and every network request is `GET`.

## Testing Strategy

### Approach

Dual approach: example-based unit tests for concrete scenarios and integration points, and fast-check property tests for the 20 properties above. Everything runs with Vitest (`pnpm --filter @trick-or-trust/doctor test`, `pnpm --filter @trick-or-trust/guard test`, `pnpm --filter @trick-or-trust/wallet test`); no `npx`.

Property-based testing library: `fast-check` (same pinned version as `packages/guard`). No property-testing code is written from scratch.

Property test configuration:

- Each property is one `fc.assert(fc.property(...))` (or `asyncProperty`) with at least 100 runs (`numRuns: 100` or more).
- Each test carries a tag comment: `// Feature: doctor-command, Property <n>: <title>`.
- Property tests live in `*.property.test.ts` files next to the code; the repo rule "a file that runs fast-check is named `*.property.test.ts`" is asserted by an architecture test in the Doctor_Package, the same as in the guard.

### Secrets in tests (Requirement 6.9, 6.10)

- `src/testing/secrets.ts` exports builders that make secret-shaped values **at run time**: fast-check arbitraries (`fc.stringMatching`-style compositions of character pools and `fc.integer` lengths) and deterministic helpers such as `fakeTelegramToken(seed)`, `fakeGithubSecret(seed)` and `fakePrivateJwk(seed)` (the last uses `crypto.subtle.generateKey` for a real P-256 key, so it is valid by construction). Each builder concatenates parts that individually match no detector.
- No test, fixture or source file under `tools/doctor` contains a Secret_Literal.
- **Guard test** `secrets.guard.test.ts`: walks every file under `tools/doctor` (excluding `node_modules` and `dist`), **including all test files**, and fails when `detectSecretKinds(text)` finds anything. It also runs the detectors on its own known-bad generated sample to prove the detectors work (so an empty detector cannot pass vacuously).
- **Repo self-scan** `secrets.repo.test.ts`: runs `scanFiles` over the files that git lists for This_Checkout and expects no finding. It is skipped (with a visible reason) when `git` is unavailable. This protects Requirement 6.8 on the real repository, including the guard's tests that already contain token-shaped examples.

### Fakes

`src/testing/fakes.ts` provides in-memory implementations of every port. They record calls: file reads, git argument arrays, requested URLs and headers, process lists. The fake `FsPort` has no write method, so a Check that tried to write would not compile. A fake `NetPort` can be scripted per URL to return a response, a timeout, a network error, or to throw an error whose message contains a given secret.

### Test plan by requirement group

| Area | Test files | Kind |
|---|---|---|
| Args, report, exit code, runner isolation | `report.property.test.ts` (P1), `runner.property.test.ts` (P2, P3), `args.property.test.ts` (P4) | property |
| Output safety | `leak.property.test.ts` (P5, P6): generates one secret of each kind, injects it through every input via fake ports, runs the whole Check list with `--online` and scripted error messages, asserts on the full captured output and on recorded process arguments and URLs | property |
| Formats | `formats.property.test.ts` (P8, P9), `formats.test.ts` (fixed accept and reject examples for Registry, Wallet, Relay and Guard settings, including the example values in the three `.env.example` files and `guard.env.example`) | property + unit |
| DID comparison | `wallet-did.property.test.ts` (P10): real P-256 keys through WebCrypto, `jwkToDid` as the oracle | property |
| Scan | `scan.property.test.ts` (P11, P12, P13), `scan.test.ts` (no git gives `WARN`, only path and kind printed, `.env.example` empty value is not a finding), `secrets.guard.test.ts`, `secrets.repo.test.ts` | property + unit |
| Hooks | `hooks.property.test.ts` (P14, P15), `hooks.test.ts` (the exact `hooks.json` shape the Crew smoke test uses in the guard package, duplicate, missing file for a path) | property + unit |
| Crew stale hooks | `crew-gateway.property.test.ts` (P18, P19, P20), `crew-gateway.test.ts`: fixed `gateway.log` examples with no real secret (several PIDs, a midnight rollover where `23:59:58` resolves to the previous day, a log with no marker, a cut window); one example per case of Requirements 9.12 to 9.16 through the Check with fake ports (`WARN`, `OK`, `SKIP` for each reason, secondary signal); a process named `Kiro` under `%LOCALAPPDATA%\Programs\Kiro` does not match; the output has no log text; the exit code is unchanged for `WARN` and `SKIP` | property + unit |
| Agent | `agent-status.property.test.ts` (P16), `agent-status.test.ts` (one test calls the real `runStatus` with the guard's fakes if they are exported; otherwise it checks the templates against `STATUS_MESSAGES` text) | property + unit |
| Last decisions | `guard-log.property.test.ts` (P7), `guard-log.test.ts` (missing file warns, local time rendering with an injected time zone) | property + unit |
| Online | `online.test.ts`: success, DID mismatch, CORS missing, timeout, error status prints only the code, `GET` only, 5 s timeout passed, no request when `--online` is absent | unit |
| Tools and build | `tools.test.ts`: Node 21 fails and 22 passes (pure version compare), `pnpm` missing, each build file missing prints `Run "pnpm build".` | unit |
| Architecture | `architecture.test.ts`: `dependencies` is exactly `@trick-or-trust/seal` and `@trick-or-trust/guard` with `workspace:*` and nothing else, `vitest` and `fast-check` are in `devDependencies`, the root `package.json` defines the script `ttt-doctor` and no script named `doctor`, no `pnpm run doctor` or `pnpm doctor` wording in the Doctor sources and docs except the sentence that says `pnpm doctor` is a built-in pnpm command, `tools/*` in `pnpm-workspace.yaml`, no `npx`, I/O imports only in `real-ports.ts` and `main.ts`, no LLM client, no fs write import | unit |
| Docs | `docs.test.ts`: `docs/local-e2e.md` starts with the Doctor step, has the DID table, mentions Edge PIN and PRF, the new-message-before-chat-id rule and the Crew restart, contains no token literal (runs the detector), README and `docs/kiro-usage.md` mention the Doctor | unit |

### Guard tests (packages/guard)

- Extend `unchanged-decisions.property.test.ts` for P17: for generated tool calls and Relay answers, `exit` and `stdout` equal the pre-change baseline, and stderr is either the pre-change stderr or, for an approved sensitive allow with a successful log append, exactly the approval line.
- Example tests in `guard.flows.test.ts` style: approved sensitive call writes the line once and exits 0; the line appears after the log entry (the fake fs records append order versus the stderr write); a failing log append (`log_unavailable`) writes the deny text and not the approval line; a declined, expired and mismatched answer write no approval line; a non-sensitive call and a `--check-paths` call write nothing to stdout or stderr; a throwing `proc.stderr` still exits 0.
- `messages.catalog.test.ts` is checked: if it enumerates messages, the approval line is added to the allowed set.

### Wallet tests (apps/wallet)

- `key-protection.test.ts`: the `webauthn` message equals the old text followed by ` Try Microsoft Edge or Google Chrome.`; the other four messages equal their old text; `checkPlatform` still returns `webauthn` for `browserSupportsWebAuthn() === false`, for `platformAuthenticatorIsAvailable() === false` and for a throw (platform logic unchanged). Snapshot-style example tests, not property tests, because this is a fixed string.

### What is not property-tested, and why

- `real-ports.ts` (real `git`, `fetch`, `fs`, process listing) and `main.ts`: thin edges. They get one smoke test each against a temporary directory or a local `http` server started by the test (no external network), plus the architecture test above.
- Documentation content: example tests.
- The launcher `bin/doctor.mjs`: one example test with a missing `dist`.
- Docs, `pnpm-workspace.yaml` and root script wiring: smoke tests in `architecture.test.ts`.

### Verification before completion

The implementation is done when these pass: `pnpm -r typecheck`, `pnpm -r build`, `pnpm -r test` (all existing suites with unchanged expectations except the Wallet message text), the secret guard test and repo self-scan, and a manual verification step (Requirement 1.15, not part of the unit tests, which never use the network): run `pnpm ttt-doctor --online` from the repository root with the services started, and confirm that no Online_Check is printed as `SKIP` with the `--online` Fix_Line. That shows `--online` passed through pnpm to the script. Run `pnpm ttt-doctor` once as well and confirm the Online_Checks are `SKIP` with that Fix_Line.
