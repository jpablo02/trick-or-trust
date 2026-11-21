# Design Document: Guard

## Overview

The Guard is the "I am your owner" link of the Trick or Trust chain. A Kiro agent (IDE, CLI or Crew bot) runs a `PreToolUse` hook before each tool call. When the Policy classifies the call as sensitive, the hook asks the Owner to approve it with a signature made in the Wallet. It runs the tool only when the Seal verifies that signature.

This spec delivers four things:

1. `apps/relay` (`@trick-or-trust/relay`): a small Hono service that carries Challenges, Challenge_Responses and Binding_Credentials between the Guard, the Agent_CLI and the Wallet. It is an untrusted transport.
2. `packages/guard` (`@trick-or-trust/guard`): the hook command `ttt-guard`, the Policy engine, the Owner_Notifier (Telegram), ready-to-copy hook configs for the IDE, the CLI and Crew, and the Crew custom agent spec `trick-or-trust.json` (Requirement 24).
3. The Agent_CLI (`ttt-agent`, also in `packages/guard`): `init`, `bind` and `status`.
4. Wallet changes in `apps/wallet`: an `approve` route that fetches a Challenge from the Relay and posts the response, and a `bind-agent` flow that delivers a Binding_Credential.

It also adds one function to the Seal: `ownerFingerprint` (Requirement 23).

### Design decisions

| Decision | Rationale |
|---|---|
| The Relay never verifies anything. The Guard verifies every response with the Seal, using only values held in its own process (Challenge, Owner_Key, Nonce_Store). | Requirement 7. A malicious or broken Relay can only cause a denial. |
| The Guard is a one-shot process. Each invocation creates a fresh Challenge with a fresh nonce and an in-process `InMemoryNonceStore`. | A replayed response from an earlier Challenge fails with `nonce_mismatch`, so no persistent nonce store is needed. |
| All I/O goes through five injectable interfaces (`Network`, `Fs`, `Clock`, `Stdin`, `Process`). Decision logic is pure. | Requirement 22.4 and a deterministic e2e test with a virtual clock. |
| Wire formats (Approval_Link, QR payload, Relay JSON shapes) live in one browser-safe module, `@trick-or-trust/guard/wire`. The Wallet imports only this subpath. | One source of truth for the formats the Guard, Agent_CLI and Wallet must agree on. The Seal stays free of transport code. |
| The Relay does not import `@trick-or-trust/guard`. It has its own small validators. A contract test in the e2e suite proves the two agree. | Keeps the public service small and its dependency graph minimal. |
| Shell commands are `not_sensitive` only when they are one simple command from a small allow-list. Everything else is `sensitive`. | A deny-list of network commands is bypassable (`python -c`, `$(...)`). Requirement 9.10 says that when the Guard cannot decide, it classifies as sensitive. |
| The `bind` poll on the Relay requires the pairing code the Agent_CLI generated, sent in the `X-Pairing-Code` header (never in the URL). | The offer id is shown in a QR code. The pairing code stays on the agent's terminal, so a third party who sees the QR cannot collect the Binding_Credential. A missing, malformed or wrong code gets the same 404 as an unknown id (Requirement 6.9, 6.10). |
| On Crew, the Guard is a hook of the Crew Hooks page (`~/.kiro/crew/hooks.json`), never an `agent.kiro_hooks` or agent-spec hook. | A Hooks-page hook runs at the Crew_Permission_Gate on every turn that admits tools (including Telegram, WhatsApp and `/yolo`) and fails closed. Under the kiro-cli contract an agent-spec hook that crashes or times out only logs a warning and lets the tool run (fail open). Requirement 14.14, 14.17. |
| Crew hooks run the Guard with `--assume-sensitive`, one hook per canonical tool id. | Crew sends `tool_name` as a display title and does not put the canonical id on stdin, so the Policy cannot recognize a Read_Only_Tool by name. Crew's matcher does see the canonical id, so the hook list does the filtering (`execute_bash`, `fs_write`, `*trick-or-trust*`) and the Guard treats every call that reaches it as sensitive. Requirement 9.13, 14.4, 14.16. |
| IDE and CLI configs keep the Policy engine (no flag). | Kiro IDE and CLI send the canonical tool name, so the Policy can classify. Requirement 9.15, 14.20. |
| The session identifier is optional and never part of a decision. | No decision depends on it. Requirement 8.4 to 8.6, 20.16. |
| The Guard reads its settings from a Guard_Env_File outside any Git repository, with the process environment winning. | Crew runs hooks with an allow-listed environment, so the Telegram token and Relay URL cannot come from the Gateway environment. Requirement 13.1, 13.8 to 13.12. |
| Crew hook commands are one plain absolute `node "<abs>/packages/guard/dist/bin/guard.js" --assume-sensitive`. | The command must pass Crew's shell deny list (no operators, redirection or variable assignment) and cannot rely on `cwd` or `PATH` lookups of workspace-local binaries. Requirement 14.13. |
| The spec ships a custom Crew agent spec with read-only `allowedTools` and no MCP `autoApprove`. | A tool pre-approved in the running agent never reaches the Crew_Permission_Gate. A read-only spec keeps every state-changing call on the gated path. The remaining gap is stated in `docs/threat-model.md`. Requirement 24. |
| Every Deny_Reason is at most 160 characters. | Requirement 11.4 and 19.4 agree on 160. |

### Research findings that shape the design

Sources: [Kiro hooks](https://kiro.dev/docs/hooks/), [Kiro Crew hooks](https://kiro.dev/docs/crew/capabilities/hooks/) and a mirror of the Kiro CLI hook reference in [rendu.ai docs](https://github.com/dev-rb-hub/rendu.ai/blob/main/docs/reference/kiro-cli/hooks.md). Content was rephrased for compliance with licensing restrictions.

- **IDE and CLI v3** share one format: `.kiro/hooks/<id>.json` with `version: "v1"` and a `hooks` array. Each hook has `trigger` (PascalCase, `PreToolUse`), an optional `matcher`, `action: { type: "command", command }` and an optional `timeout` **in seconds** (default 60, `0` disables). Exit 0 allows, exit 2 denies and sends stderr to the model.
- **Legacy CLI agent config** (object form, `hooks.preToolUse[]`) uses `timeout_ms` **in milliseconds** (default 30,000). The CLI deliverable ships the v3 standalone file and a snippet for the legacy form.
- **Hook stdin** for the IDE and CLI carries `hook_event_name`, `cwd`, `session_id` (or `session_key`), `tool_name` and `tool_input`. The Guard accepts either session field and does not need one.
- **Crew hook file** (owner decision, from Crew `hooks.py`, class `ScriptHook`): `~/.kiro/crew/hooks.json` has the shape `{"hooks":[{"id","name","event":"PreToolUse","matcher","command","timeout":300,"enabled":true}]}`. `timeout` is in seconds with a maximum of 300 (`HOOK_TIMEOUT_MAX`). A hook of this file fails closed: any exit other than 0, a crash or a timeout blocks the tool.
- **Crew gate:** a Hooks-page `PreToolUse` hook runs at the Crew_Permission_Gate for every backend and every turn that admits tools, including Telegram and WhatsApp turns, before Crew's own approval and also under `/yolo`. It does not see Pre_Approved_Tools (listed in the running agent's `allowedTools`, or in an MCP server with `autoApprove` while `mcp.honour_auto_approve` is on). That gap is closed only by the Agent_Spec plus an administrator Governance_Ceiling.
- **Crew stdin:** `tool_name` is the display title of the call (for a shell call, the command text without the `Running: ` prefix). The canonical id (`execute_bash`, `fs_write`) is not on stdin, but the Crew matcher is compared with the title, the canonical id and the MCP server name. One hook per canonical id therefore filters the calls, and the Guard runs with `--assume-sensitive`.
- **Crew runtime:** hooks run through `cmd.exe` on Windows from the Gateway's working directory (for example `C:\Windows\system32`) with an allow-listed environment (`PATH`, `PATHEXT`, `COMSPEC`, `SYSTEMROOT`, `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP`, `KIROCREW_HOME`, locale, proxy and TLS variables). The Guard variables must come from the Guard_Env_File, and the workspace cannot come from `cwd`.
- **Crew approval mode:** the design recommends `auto` on the Owner's channel. Crew's own approval prompt goes to the chat a thief with a hijacked account controls, so a tap on that prompt proves nothing. The signature from the Owner's device is the real approval.

### Decisions on points that were open

| Point | Decision |
|---|---|
| Session key name | `session_key` and `session_id` are both accepted and neither is required. Both present: `session_key` wins. A present value that is not a string denies. No decision depends on it. |
| Crew timeout unit and file shape | The `ScriptHook` schema above. Seconds, at most 300. The `FORMATS` descriptor still isolates each format. |
| Crew messaging turns | Not a gap. Hooks-page hooks gate every permission request on every turn, including Telegram, WhatsApp and `/yolo`. |
| Hook mechanism for Crew | Hooks page only. `agent.kiro_hooks` and agent-spec hooks are not used because they fail open. |
| Deny_Reason length | 160 characters for every Deny_Reason. |
| Pairing code | Required in the `X-Pairing-Code` header on the Binding poll. |
| Crew approval mode | Recommend `auto` on the Owner's channel. |

### Open points

1. **Pre_Approved_Tool gap.** Calls pre-approved in the running agent never reach the Crew_Permission_Gate. The Agent_Spec lowers the exposure, but `/agent` can switch to a broader agent. Only an administrator Governance_Ceiling closes it. The design states the gap in `docs/threat-model.md` and cannot fix it in this package.
2. **Crew version drift.** The `ScriptHook` schema, the matcher rule (title, canonical id, MCP server name) and the `HOOK_TIMEOUT_MAX` of 300 come from Crew `hooks.py`. A Crew update could change them. The config test pins the shape, and the smoke test in the Testing Strategy catches a break on the installed version.

## Architecture

```mermaid
flowchart LR
  subgraph Laptop["Owner's machine / agent host"]
    K[Kiro IDE / CLI / Crew] -- "PreToolUse JSON on stdin" --> G[ttt-guard]
    G -- "exit 0 or 2" --> K
    A[ttt-agent init/bind/status]
    S[(Agent_Key_Store<br/>agent key + binding)]
    G --- S
    A --- S
  end
  subgraph Cloud["Relay (untrusted)"]
    R[apps/relay Hono, in-memory]
  end
  subgraph Phone["Owner's phone"]
    W[Wallet PWA]
  end
  T[Telegram Bot API]
  G -- "POST challenge, long-poll response" --> R
  G -- "sendMessage: purpose + Approval_Link" --> T
  T -- "message" --> W
  W -- "GET challenge, POST response" --> R
  A -- "POST offer, poll credential" --> R
  W -- "POST binding credential" --> R
```

### Approval sequence

```mermaid
sequenceDiagram
  participant K as Kiro
  participant G as Guard
  participant R as Relay
  participant T as Telegram
  participant W as Wallet
  K->>G: Hook_Input (stdin)
  G->>G: parse, classify (pure)
  alt not sensitive
    G-->>K: exit 0 (no network)
  else sensitive
    G->>G: load config, verifyBinding, get Owner_Key
    G->>G: createChallenge(audience=Agent_Did, lifetime=Time_Budget)
    G->>R: POST /v1/challenges
    R-->>G: 201 { id }
    G->>T: sendMessage(purpose + Approval_Link)
    T-->>W: Owner opens link
    W->>R: GET /v1/challenges/:id
    W->>W: Owner approves with passkey, signChallenge
    W->>R: POST /v1/challenges/:id/response
    loop until answer or deadline
      G->>R: GET /v1/challenges/:id/response (long-poll)
    end
    R-->>G: 200 { jws }
    G->>G: verifyChallengeResponse(own challenge, Owner_Key, own Nonce_Store)
    G-->>K: exit 0 (valid) or exit 2 (anything else)
  end
```

### Package layout

```
packages/guard/
  src/
    wire/              browser-safe: Approval_Link, QR payload, Relay JSON shapes, validators
    core/              pure: parseHookInput, classify, timeBudget, buildPurpose, decide, denyReason
    policy/            Policy schema, DEFAULT_POLICY, load + validate
    deps.ts            Network, Fs, Clock, Stdin, Process interfaces
    guard.ts           orchestration: runGuard(deps): Promise<ExitCode>
    relay-client.ts    postChallenge, pollResponse (uses Network)
    notifier.ts        Telegram Owner_Notifier (uses Network)
    keystore.ts        Agent_Key_Store read/write (uses Fs)
    agent-cli/         init, bind, status (uses all deps + Stdin/Tty)
    bin/guard.ts       real deps, calls runGuard, Process.exit
    bin/agent.ts       real deps, calls runAgentCli
    config/            parseGuardArgs, parseEnvFile, mergeConfigSources, resolveWorkspaceRoot (pure)
    hooks-check/       validateCrewHooks, validateHookFile, validateAgentSpec (pure, used by tests)
  hooks/               ide.json, cli-v3.json, cli-agent-snippet.json, crew-hooks.json (template), README.md
  agents/              trick-or-trust.json (Crew Agent_Spec, Requirement 24)
apps/relay/
  src/ app.ts (Hono routes), store.ts, limits.ts, config.ts, server.ts
```

`package.json` exports for the guard package: `"."` (library), `"./wire"` (browser-safe, no `node:` imports), and `bin` entries `ttt-guard` and `ttt-agent`. An architecture test asserts that `src/wire/**` imports nothing from `node:*` and nothing outside `@trick-or-trust/seal`.

Dependency direction: `packages/seal` imports nothing from the other packages. `packages/guard`, `apps/relay` and `apps/wallet` import the Seal. `apps/wallet` imports `@trick-or-trust/guard/wire` only.

## Components and Interfaces

### Injectable interfaces (Requirement 22.4)

All are defined in `packages/guard/src/deps.ts`. Tests supply in-memory fakes. Production wiring lives only in `bin/*.ts`.

```ts
/** Epoch milliseconds. `sleep` is cancellable. Tests use a virtual clock that advances on sleep. */
export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** A thin subset of fetch. The implementation applies the per-call timeout through the Clock. */
export interface Network {
  request(req: {
    method: 'GET' | 'POST';
    url: string;
    headers?: Readonly<Record<string, string>>;
    body?: string;
    timeoutMs: number;
  }): Promise<{ status: number; body: string; headers: Readonly<Record<string, string>> }>;
  // Rejects with NetworkError('timeout' | 'connect' | 'aborted') on transport failure.
}

export interface Fs {
  readFile(path: string, maxBytes: number): Promise<string>;
  writeFileAtomic(path: string, data: string, mode: number): Promise<void>; // temp file + rename
  appendFile(path: string, data: string, mode: number): Promise<void>;
  exists(path: string): Promise<boolean>;
  mkdirp(path: string, mode: number): Promise<void>;
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<{ size: number; mtimeMs: number; mode: number } | undefined>;
  cwd(): string;
  homedir(): string;               // os.homedir(): USERPROFILE on Windows, HOME on POSIX
  isDirectory(path: string): Promise<boolean>;
  platform(): 'posix' | 'win32';
}

export interface Stdin {
  chunks(): AsyncIterable<Uint8Array>;
}

/** Reads one line from the terminal. `isInteractive` is false when stdin is not a TTY. */
export interface Tty {
  isInteractive(): boolean;
  readLine(prompt: string, signal: AbortSignal): Promise<string | undefined>; // undefined = EOF
  write(text: string): void;
  writeError(text: string): void;
}

export interface Process {
  env(name: string): string | undefined;
  argv(): readonly string[];          // arguments after the script path
  /** Registers a handler for uncaughtException and one for unhandledRejection. The value is never read. */
  onFatal(handler: (error: unknown) => void): void;
  exit(code: 0 | 1 | 2): never;
  stderr(text: string): void;
  stdout(text: string): void; // the Guard never calls this in this spec
}

export interface GuardDeps {
  clock: Clock; net: Network; fs: Fs; stdin: Stdin; proc: Process;
  random: (bytes: number) => Uint8Array; // used for pairing codes only; the Seal makes nonces
}
```

`runGuard(deps)` returns the exit code and never calls `proc.exit` itself, except inside the fatal handlers. `bin/guard.ts` does `proc.exit(await runGuard(deps))`. This keeps the exit code observable in tests.

**Fatal handlers (Requirement 11.11, 11.12).** The first statement of `runGuard` is `installFatalHandlers(deps.proc)`, before the stdin read. It calls `proc.onFatal(() => { proc.stderr(denyReason('internal_error') + '\n'); proc.exit(2); })`. The handler never reads or prints its argument, so a non-Error value, a secret in an error message or a hostile object cannot reach stderr, and no code path in it returns 0. `bin/guard.ts` implements `onFatal` by registering the same function for `uncaughtException` and `unhandledRejection`.

### Guard core (pure functions, each at most 50 lines)

| Function | Signature | Purpose |
|---|---|---|
| `parseHookInput` | `(raw: string) => ParseResult<HookInput>` | Validates size, JSON, `tool_name`, `tool_input`, and the optional session key (Req 8). `session_key` wins over `session_id`. Pure. |
| `parseGuardArgs` | `(argv: readonly string[]) => Result<GuardArgs>` | Reads `--assume-sensitive` and `--policy <path>`. Any unknown argument is an error (deny `args_invalid`). |
| `parseEnvFile` | `(text: string) => Result<Record<string,string>>` | Accepts `NAME=value` lines, `#` comments and blank lines. Any other line is an error that carries no line content (Req 13.10). |
| `mergeConfigSources` | `(file: Record<string,string>, env: (n) => string \| undefined) => (n) => string \| undefined` | Process environment wins over the file (Req 13.1). |
| `resolveWorkspaceRoot` | `(value: string \| undefined, cwd: string, isDir: boolean, platform) => Result<string>` | Absolute existing directory, or `cwd` when unset (Req 13.13, 13.14). |
| `serializeHookInput` | `(h: HookInput) => string` | Canonical JSON for the round-trip property. |
| `extractTargets` | `(h: HookInput, p: Policy) => Targets` | Pulls path and command strings from `tool_input` using the Policy field names. |
| `classify` | `(h: HookInput, p: Policy, r: Resolved) => 'sensitive' \| 'not_sensitive'` | Req 9. `Resolved` holds canonical paths and the canonical workspace root. |
| `isInside` | `(root: string, path: string, platform) => boolean` | Canonical containment check. Handles drive letters and case on Windows. |
| `timeBudgetSeconds` | `(startedAt: number, now: number) => number` | Time_Budget (see below). |
| `buildPurpose` | `(toolName: string, target: string) => string` | 1 to 256 characters, full tool name first, control characters removed. |
| `pollDeadline` | `(startedAt, expiresAt) => number` | `min(expiresAt, startedAt + 280000)`. |
| `nextPollAction` | `(answer: PollAnswer, errorWindow: ErrorWindow, now: number) => PollAction` | Maps a Relay answer to `verify`, `again`, `pause`, or `deny(code)`. |
| `denyReason` | `(code: DenyCode) => string` | One plain sentence of at most 160 characters from a fixed catalog. |
| `redact` | `(text: string, secrets: readonly string[]) => string` | Removes secret values from any text before output. |
| `loadGuardConfig` | `(env: (n: string) => string \| undefined) => ConfigResult` | Validates every variable and reports all offenders (Req 13). |

### Guard orchestration (`guard.ts`)

`runGuard` is an ordinary async function that composes the pure functions with the edge interfaces. A race against a hard watchdog guarantees the 290-second limit.

```ts
export async function runGuard(deps: GuardDeps): Promise<0 | 2> {
  const startedAt = deps.clock.now();
  const hard = deps.clock.sleep(HARD_DEADLINE_MS).then(() => denyOutcome('internal_timeout'));
  const work = guardFlow(deps, startedAt).catch(() => denyOutcome('internal_error'));
  const outcome = await Promise.race([work, hard]);
  return finish(deps, outcome);   // append log (sensitive only), write stderr, return code
}
```

`HARD_DEADLINE_MS` is 288,000, so the process has about 2 seconds to flush and exit before the 290-second limit. `guardFlow` runs these steps in order, each returning a typed `Outcome` and stopping at the first denial:

0. `installFatalHandlers`, then `parseGuardArgs(proc.argv())`. A bad argument denies (`args_invalid`).
1. `readHookInput`: race `stdin.chunks()` against `clock.sleep(5000)`; stop reading above 1 MiB (Req 8.2, 8.3).
2. `parseHookInput` (Req 8.1, 8.4 to 8.6).
3. **If `--assume-sensitive` is set:** skip the Policy load, `resolvePaths` and `classify`, treat every call that passed parsing as `sensitive` (a Read_Only_Tool name or a Crew display title included) and go to step 6. The Policy file is never opened, so a missing or invalid file cannot cause a failure (Req 9.13, 9.14). **Otherwise** `loadPolicy`: CLI option `--policy` beats `TTT_GUARD_POLICY`; missing file means `DEFAULT_POLICY`; unreadable, oversize, malformed or invalid means deny (Req 9.1 to 9.3, 9.8).
4. `resolvePaths` (edge, Policy mode only): canonicalize each path target through `Fs.realpath`, falling back to the nearest existing ancestor plus the remaining segments. A failure marks the path `unresolved` (Req 9.9, 9.10). The workspace root is resolved here and only for tools that need it (file writes and shell commands). It comes from the Guard_Env_File or the environment, so an unreadable env file, an invalid `TTT_WORKSPACE_ROOT` or an env file inside a Git work tree marks the workspace `unresolved`. The affected call is then `sensitive` by Req 9.10, and step 6 reports the real cause. A Read_Only_Tool never needs the root, so it stays `not_sensitive` whatever the env file holds.
5. `classify`. `not_sensitive` returns exit 0 now. No config check, no network, no log entry (Req 9.11, 13.4).
6. `loadGuardConfig` (Req 13.1 to 13.3, 13.8 to 13.14, 10.10): resolve the Guard_Env_File path (`TTT_GUARD_ENV_FILE` from the process environment, else `<homedir>/.trick-or-trust/guard.env`); a path inside a Git work tree is refused without reading (`env_file_in_repo`); a missing file means the process environment alone; an unreadable file or a bad line denies (`env_file_invalid`); then `mergeConfigSources`, `resolveWorkspaceRoot` (`workspace_invalid`) and the variable validation.
7. `loadBinding`: read the key store, verify (see "Owner key from the binding"), get `ownerKey` (Req 12).
8. Time check: `budget = timeBudgetSeconds(startedAt, now)`; below 10 means deny (Req 10.11).
9. `createChallenge({ audience: agentDid, purpose, lifetimeSeconds: floor(budget) }, { clock: clock.now })`.
10. `relayClient.postChallenge` with a 5-second timeout (Req 10.4, 10.8).
11. `notifier.send` with a 5-second timeout (Req 10.5, 10.9).
12. `pollLoop`, then `verifyChallengeResponse` with a 5-second limit (Req 11).
13. Log, write the Deny_Reason if any, return the exit code (Req 13.6, 13.7).

### Time_Budget

With `elapsed = (now - startedAt) / 1000` seconds:

```
timeBudget = min(280, 290 - elapsed - 10)        // Safety_Margin = 10
lifetimeSeconds = floor(timeBudget)               // integer 1..280, what createChallenge takes
```

Because `290 - elapsed - 10 = 280 - elapsed`, the budget is at most 280 and falls one second per elapsed second. A Challenge created at elapsed `e` therefore expires at most at `startedAt + 280 s`. The poll loop stops at `pollDeadline = min(challenge.expiresAt, startedAt + 280 s)`, which is the same instant as "the Time_Budget computed when the message was sent has passed" (Req 11.1). A budget below 10 seconds (elapsed above 270 seconds) denies before creating a Challenge. The watchdog at 288 seconds covers every other case.

### Poll loop

```
errorSince = undefined
loop:
  if now >= pollDeadline: deny owner_no_answer
  answer = relay.poll(id, timeout 30 s)         // the Relay holds for at most 25 s
  200 + well-formed body -> verify -> exit 0 or deny        (stop polling either way)
  204                    -> errorSince = undefined; poll again immediately
  410                    -> deny owner_no_answer
  200 malformed, 404, any status outside {200,204,410,429,5xx} -> deny relay_bad_answer
  429, 5xx, transport error -> errorSince ??= now; if now - errorSince >= 10 s deny relay_unreachable;
                               else sleep(1 s), poll again
```

The first body that parses is verified once and is final: the Guard never polls again after a rejection (Req 11.8). `nextPollAction` is the pure mapping, so Requirement 7.4 and 11.6 are testable without a network.

### Owner key from the binding (Requirement 12)

`verifyBinding` returns `BindingClaims` (`iss` = Owner `did:jwk`, `sub` = agent DID, `cnf.jwk` = agent key). It takes no agent argument, so the Guard adds two checks the Seal does not make:

```ts
async function loadBinding(deps, store, agentDid): Promise<Outcome<{ ownerKey: PublicJwk; bindingId: string }>> {
  // 1. read agent key + binding.json from the Agent_Key_Store (Fs errors -> key_store_unreadable)
  // 2. revocations = optional list file via parseRevocationList (error -> revocation_unreadable)
  // 3. verifyBinding({ credential, revocations }, { clock: clock.now })  within 5 s
  //      !ok -> binding_invalid (missing/expired/revoked/malformed); timeout/throw -> binding_unverifiable
  // 4. claims.sub === agentDid AND jwkToDid(claims.cnf.jwk) === agentDid, else binding_invalid
  // 5. ownerKey = didToJwk(claims.iss)
}
```

The Guard derives the Agent_Did from the key file and keeps only the public part. It never signs anything.

### Challenge verification

```ts
const result = await verifyChallengeResponse(
  { response: { jws }, challenge: myChallenge, ownerKey },   // all three from this process
  { clock: deps.clock.now, nonceStore: myNonceStore },       // InMemoryNonceStore created in this process
);
```

`ok` means exit 0. Anything else maps the Seal `FailureReason` to a Deny_Reason (`invalid_signature` becomes "signature does not match the Owner key", `expired` becomes "approval expired", `nonce_reused` and `nonce_mismatch` become "response is not for this request", and so on). The Seal checks signature first, so a response signed by a different key reports `invalid_signature` (Req 12.8).

### Policy engine (Requirement 9)

Pure classification over a validated `Policy`. Edge code only resolves paths.

Default rules, in this order:

1. Tool is in `readOnlyTools`: `not_sensitive`, whatever `tool_input` holds (Req 9.5).
2. Tool is in `sensitiveTools` (messaging, installs by name): `sensitive`.
3. Tool is in `fileWriteTools`: every path found in the `pathFields` of `tool_input` must resolve inside the workspace, else `sensitive`. No path found, an unresolved path, or a wrong type is `sensitive` (Req 9.4, 9.9, 9.10).
4. Tool is in `shellTools`: `not_sensitive` only if the command is one simple command (no `; | & > < $ \` ( ) newline`, no `~/` or absolute path argument outside the workspace) and its first token plus subcommand is in `safeShellCommands`. Everything else, including every network and package-install command, is `sensitive`.
5. Any other tool name: `sensitive` (Req 9.6).

Rules 2, 3 and 4 only run for tools they name, so rule 5 is the fallback. `classify` is a pure function of `(HookInput, Policy, Resolved)` (Req 9.7).

Policy validation rejects a Policy where one tool name appears in two lists with different classes, so rule 1 cannot be undermined by a custom file.

The Policy engine runs only when `--assume-sensitive` is not set (the IDE and CLI configs). Under the flag, `classify` is not called at all.

Workspace root: `TTT_WORKSPACE_ROOT` (from the Guard_Env_File or the process environment), else `Fs.cwd()`, canonicalized. The `cwd` field in the hook payload is ignored because it is data supplied by the caller. Under Crew the process `cwd` is the Gateway's directory, which is why the variable exists, but Crew uses the flag and does not need a root.

### Owner_Notifier (Requirement 10)

```ts
sendApproval(net, { botToken, chatId, text }): Promise<'sent' | NotifyError>
// POST https://api.telegram.org/bot<token>/sendMessage
// JSON body { chat_id, text, disable_web_page_preview: true }   (no parse_mode, so no markup injection)
```

Message text, plain: `Trick or treat? Your agent wants to: <purpose>` then `Approve or decline in your Wallet: <Approval_Link>`. The purpose has control characters removed and is truncated at 256 characters with a trailing `…` when cut. The token appears only in the request URL. Every error path passes through `redact([token, chatId], ...)` and the notifier returns a coded error, never the raw exception, so the URL cannot reach stderr or the log.

### Relay (`apps/relay`)

Hono on Node 22 with `@hono/node-server`, same conventions as `apps/registry` (`deps.ts` with injected `clock`, `random`, `clientAddress`; `config.ts` with `loadConfig(env)` returning a result that names only the offending variable).

Routes (all JSON, all responses carry `Cache-Control: no-store`):

| Method and path | Caller | Success | Failures |
|---|---|---|---|
| `POST /v1/challenges` body `{ "challenge": Challenge }` | Guard | `201 { "id" }` | 400 malformed, too far, already expired. 413. 429. 503 store full. |
| `GET /v1/challenges/:id` | Wallet | `200 { "challenge" }` | 404 unknown, expired, answered or delivered (identical body). |
| `POST /v1/challenges/:id/response` body `{ "jws" }` | Wallet | `202` | 400 empty or malformed (challenge stays open). 404. 409 already answered. 413. |
| `GET /v1/challenges/:id/response` | Guard | `200 { "jws" }`, `204` after 25 s, then deleted on delivery | 410 expired. 404 unknown. 503 too many polls. |
| `POST /v1/bindings` body `{ "agentDid", "pairingCode" }` | Agent_CLI | `201 { "id" }` | 400. 413. 429. 503. |
| `POST /v1/bindings/:id/credential` body `{ "credential" }` | Wallet | `202` | 400. 404. 409. 413. |
| `GET /v1/bindings/:id/credential` header `X-Pairing-Code` | Agent_CLI | `200 { "credential" }` once, `204` while waiting | 404 unknown, expired, delivered, or `X-Pairing-Code` missing, malformed or wrong (one identical body, offer and credential left unchanged). |

Internals:

- **Store** (`store.ts`): two `Map`s keyed by id, `ChallengeEntry { challenge, createdAt, response? }` and `BindingEntry { agentDid, pairingCode, createdAt, credential? }`. Ids are `base64url(random(32))`, 43 characters, 256 bits. A single sweep function `purge(now)` removes every entry whose `expiresAt` has passed or whose age is 300 seconds or more. It runs at the start of every request, and a timer also runs it every 30 seconds. All lookups go through `get(id, now)`, which treats an expired entry as absent, so expiry never depends on the timer.
- **Long-poll** (`limits.ts` plus `app.ts`): a waiter registry `Map<id, Set<Waiter>>`. `POST response` stores the response and resolves every waiter for that id. A waiter also has a timer for `min(25 s, expiresAt - now)` and listens to the request `AbortSignal`, so a disconnect removes it without touching the stored response (Req 4.7). The decision of what a poll returns is a pure function `pollOutcome(entry | undefined, now)` returning `delivered`, `wait`, `expired` or `unknown`.
- **Limits**: body cap through `bodyLimit` from `hono/body-limit` set to 8,192 bytes (413 before any parse); a fixed-window per-address counter (`limit` 1 to 10,000 per 60 s, `Retry-After` header); max stored Challenges (1 to 100,000); max concurrent polls (1 to 10,000). Rate-limit counters expire with their window.
- **Pairing code check** (Req 6.4, 6.5, 6.9, 6.10): `checkPairing(offer, headerValue)` is pure. The header must match `^[A-Za-z0-9_-]{43}$`, then it is compared with the stored code in constant time (`timingSafeEqual` on equal-length buffers). Any other case returns the same `not_found` answer as an unknown id before the credential is looked at. The route reads only the header, so a code in the path or query string is ignored. No response body contains the code.
- **Errors**: a top-level `app.onError` returns `500 { "error": "internal_error" }` and nothing else (Req 5.7). Unknown-or-expired-or-delivered lookups share one body, `404 { "error": "not_found" }`.
- **CORS**: `hono/cors` with `origin: (o) => allowList.has(o) ? o : null`. An empty list never emits an allow header.
- **Config** (env): `PORT`, `RELAY_ALLOWED_ORIGINS` (comma-separated origins, may be empty), `RELAY_RATE_LIMIT_PER_MINUTE` (default 120), `RELAY_MAX_CHALLENGES` (default 1000), `RELAY_MAX_POLLS` (default 200). An invalid value exits non-zero with `Invalid configuration: <VARIABLE>` and never prints the value (Req 5.10, 5.11).

The Relay never holds a secret: Challenges are not secret (nonce, audience, purpose, expiry), responses are signed JWS values, and Binding_Credentials are public SD-JWT VCs without disclosures of private data. A leaked id lets a third party read or answer one Challenge. Answering needs the Owner key. Reading the response lets a thief steal the one delivery, which causes a denial and nothing more. The accepted risk is documented in `docs/threat-model.md`.

### Agent_CLI (`ttt-agent`)

| Command | Behavior |
|---|---|
| `init` | Load or create the key. Refuses a store path inside a Git work tree (walk up looking for `.git` with `Fs.exists`). Generates the key with `jose` `generateKeyPair('ES256', { extractable: true })` and `exportJWK`. Derives the DID with the Seal `jwkToDid`. Writes with `writeFileAtomic(mode 0o600)` and the directory with `mkdirp(mode 0o700)`. An existing valid key is left untouched. An existing invalid key is never overwritten. On `win32` it prints a permissions warning and continues. |
| `bind [--owner <did:jwk>]` | See "Binding hijack defenses". |
| `status` | Prints the Agent_Did, the expiry date and `valid` or `not valid` from `verifyBinding` at the current time. |

The default store is `~/.trick-or-trust/agent/` with `agent-key.json` (private JWK, mode 0600) and `binding.json` (`{ credential, storedAt }`, mode 0600). `TTT_AGENT_STORE` overrides the path.

### Binding hijack defenses (Requirement 16)

Threat: an attacker who sees or guesses the offer id posts their own Binding_Credential to the Relay so the agent becomes theirs. The Relay cannot tell the difference, so the Agent_CLI decides.

```mermaid
flowchart TD
  A[Credential received from Relay] --> B{verifyBinding at now}
  B -- fail or throws --> X[discard, exit 1]
  B -- ok --> C{claims.sub is my Agent_Did<br/>and cnf matches my key}
  C -- no --> X
  C -- yes --> D{--owner given?}
  D -- yes --> E{claims.iss equals pinned owner}
  E -- no --> F[print both fingerprints, discard, exit 1]
  E -- yes --> S[print fingerprint, store, exit 0]
  D -- no --> G{terminal interactive?}
  G -- no --> H[tell user to rerun with --owner, discard, exit 1]
  G -- yes --> I[print fingerprint, ask y within 60 s]
  I -- y or Y --> S
  I -- other, EOF or timeout --> J[not confirmed, discard, exit 1]
```

- **Fingerprint**: `ownerFingerprint(did)` is a new Seal export: SHA-256 of the DID string through the existing `sha256` adapter (WebCrypto), first 8 bytes as 16 upper-case hex characters, grouped `XXXX-XXXX-XXXX-XXXX`. It returns `Promise<Result<string>>` and fails with `invalid_did` for input that does not decode with `didToJwk`. The Wallet shows its own Owner fingerprint on the bind screen. The Owner compares the two.
- **Pin**: `--owner` is validated with `didToJwk` before any network call (Req 16.14). A pinned run needs no prompt.
- **Confirmation**: one line read from `Tty` with a 60-second `AbortSignal`. Only `y` or `Y` after trimming stores the credential.
- **Order**: the credential is held in memory until every check passes. The only write to the key store happens in the final success step.
- **Pairing header**: every poll sends `X-Pairing-Code: <pairing code>` (43-character base64url from `deps.random(32)`, kept only in memory and never printed or put in the QR).
- **Timeouts**: the poll runs every 2 seconds and stops 300 seconds after the offer was posted (Req 16.4, 16.15).

### QR payload

A URI, built and parsed by `wire/bind-payload.ts`:

```
trickortrust://bind?v=1&did=<Agent_Did>&relay=<Relay_Origin>&id=<Binding_Offer id>
```

All values are percent-encoded. Maximum length 4,096. `decodeBindPayload` returns a typed error (`too_long`, `unparsable`, `missing_field`, `bad_did`, `bad_relay`, `bad_id`) and never throws. The CLI renders the URI with the `qrcode` package (`toString(uri, { type: 'terminal', small: true })`, the same package `apps/registry` already uses) and prints the three values as text.

### Wallet changes (Requirements 17 and 18)

The Wallet already has `parseChallenge`, `approveChallenge` (unlock, `signChallenge`, outcome record) and an incoming-challenge inbox. The change adds a transport on top and does not touch signing.

**Approval_Link**: `<walletBase>/#/approve?relay=<encodeURIComponent(Relay_Origin)>&id=<Challenge_Id>`. The data sits in the URL fragment, so the browser never sends the id to the Wallet's web server. `Challenge_Id` must match `^[A-Za-z0-9_-]{43}$`. `parseApprovalLink(hash)` lives in `wire/approval-link.ts`.

**New and changed modules**

| Module | Change |
|---|---|
| `ui/router.ts` | Add route `approve` to `ROUTES`. |
| `flows/relay.ts` (new) | `fetchRelayChallenge(fetch, relayOrigin, id)` and `postRelayResponse(fetch, relayOrigin, id, response)`. Both call only the injected host-guarded `fetch` from `app-context` and map failures to `{ code: 'host_not_allowed' \| 'unreachable' \| 'rejected' \| 'malformed' }`. A `HostNotAllowedError` is thrown by the wrapper before any request leaves the browser (Req 17.2). |
| `ui/screens/Approve.tsx` (new) | Parses the hash. A bad id leaves the screen unchanged (Req 17.9). Fetches the Challenge, passes it to `addIncomingChallenge` together with `relay: { origin, id }`, and shows purpose, audience and a whole-second countdown (the existing `TICK_MS` 250 ms tick). |
| `ui/challenge-inbox.ts` | `IncomingChallenge` gets an optional `relay?: { origin: string; id: string }`. |
| `ui/screens/Challenges.tsx` | After `approveChallenge` returns `ok`, if the item has `relay`, call `postRelayResponse` once. On failure show "approval not delivered" and keep the card for retry until expiry. Decline and expiry never call the Relay. |
| `flows/bind-agent.ts` (new) | `prepareBindOffer(payload, hosts, ownerDid)` validates the QR payload (Req 18.1 to 18.4, 18.10). A stored Person_Credential counts only when its `expiresAt` is later than `clock.now()` (injected clock). When none is stored or all stored ones are expired, `prepareBindOffer` and `deliverBinding` return a `no_person` error before any passkey unlock or signing (Req 18.11). `deliverBinding(...)` calls the existing `issueOwnerBinding` with 30 days, then `postBindingCredential`. It records delivery only after the Relay returns 202 (Req 18.7 to 18.9). |
| `ui/screens/Bind.tsx` | Add "scan or paste the agent code" input that feeds `prepareBindOffer`, and show the Owner's own `ownerFingerprint`. A person credential counts only when `expiresAt > clock.now()`; an expired one gives the same `no_person` result as none. On a `no_person` error it shows the existing `errors.binding.noPerson` message and requests no unlock (Req 18.11). |

The Relay origin must be in the Owner's host list (Settings). This is the existing allow-list; nothing new is added to it automatically.

## Data Models

### Hook_Input

```ts
interface HookInput {
  toolName: string;                 // non-empty
  toolInput: Record<string, unknown>;
  sessionKey?: string;              // from session_key, else session_id; absent when neither is present
}
```

Wire form (what Kiro writes): `{ "hook_event_name"?, "cwd"?, "session_id"? | "session_key"?, "tool_name", "tool_input" }`. Unknown members are ignored and dropped by `serializeHookInput`, which writes the session value back as `session_key`. `parseHookInput` rejects a `session_key` or a `session_id` that is present and not a string (naming the field). No function other than `parseHookInput` and `serializeHookInput` reads `sessionKey`, so no decision can depend on it.

Under Crew, `tool_name` is the display title (for example `Write File`, or the shell command text without `Running: `). The Guard treats it as opaque text: it feeds `buildPurpose` and the log, and the Policy never sees it because Crew runs with `--assume-sensitive`.

### Policy (JSON file, at most 1 MB)

```ts
interface Policy {
  version: 1;
  readOnlyTools: string[];
  sensitiveTools: string[];
  fileWriteTools: string[];
  pathFields: string[];              // keys searched in tool_input (also arrays of strings)
  shellTools: string[];
  commandFields: string[];
  safeShellCommands: string[];       // "ls", "pwd", "git status", "pnpm test", ...
}
```

`DEFAULT_POLICY.readOnlyTools` is exactly `readFile, readCode, grepSearch, fileSearch, listDirectory, getDiagnostics, fs_read, grep, glob`. The default `fileWriteTools` are `fsWrite, strReplace, fsAppend, deleteFile, fs_write, write`; `shellTools` are `executeBash, execute_bash, shell, bash`; `sensitiveTools` include `sendMessage, send_message, telegram, slack, email` and the install tools. `parsePolicy(json)` returns a typed error and `serializePolicy(p)` emits canonical JSON (sorted arrays, fixed key order).

### Challenge and wire shapes

The `Challenge` and `ChallengeResponse` types come from the Seal. The Relay stores the challenge exactly as received.

```ts
type PostChallengeBody = { challenge: Challenge };            // -> 201 { id: ChallengeId }
type PostResponseBody  = { jws: string };                      // compact JWS, at most 8 KiB body
type PostOfferBody     = { agentDid: string; pairingCode: string };   // code: 43-char base64url
type PostCredentialBody = { credential: string };             // SD-JWT VC
type ChallengeId = string;                                     // /^[A-Za-z0-9_-]{43}$/
```

Timestamps are epoch milliseconds, as in the Seal. The Relay rejects a Challenge whose `expiresAt - now` is above 300,000 ms or at most 0.

### Guard configuration (environment)

| Variable | Required | Meaning |
|---|---|---|
| `TTT_RELAY_ORIGIN` | when sensitive | Relay origin. `https`, or `http://localhost[:port]` when `TTT_GUARD_DEV=1`. |
| `TTT_WALLET_URL` | when sensitive | Wallet base URL for the Approval_Link. Absolute URL. |
| `TTT_TELEGRAM_BOT_TOKEN` | when sensitive | Bot token. Never printed. |
| `TTT_TELEGRAM_CHAT_ID` | when sensitive | Owner chat id (integer). |
| `TTT_AGENT_STORE` | optional | Key store path, at most 4,096 characters. Default `~/.trick-or-trust/agent`. |
| `TTT_GUARD_POLICY` | optional | Policy file path. The `--policy` option wins. |
| `TTT_GUARD_REVOCATIONS` | optional | Revocation list file for `verifyBinding`. |
| `TTT_GUARD_LOG` | optional | Log file. Default `<store>/guard.log`. |
| `TTT_WORKSPACE_ROOT` | optional | Workspace root: an absolute path to an existing directory. Default the process working directory. |
| `TTT_GUARD_ENV_FILE` | optional, process environment only | Path of the Guard_Env_File. Default `<homedir>/.trick-or-trust/guard.env` (`%USERPROFILE%\.trick-or-trust\guard.env` on Windows). |
| `TTT_GUARD_DEV` | optional | `1` allows `http://localhost` for the Relay. |

Every variable except `TTT_GUARD_ENV_FILE` can come from the Guard_Env_File or the process environment. When both set it, the process environment wins (Req 13.1). `TTT_GUARD_ENV_FILE` cannot come from the file it names.

**Guard_Env_File format.** UTF-8, at most 64 KiB, one `NAME=value` per line, `#` comments and blank lines allowed, CRLF accepted. `NAME` matches `^[A-Za-z_][A-Za-z0-9_]*$`. The value is the text after the first `=`, trimmed, with one pair of matching surrounding quotes removed. Any other line makes the whole file invalid. The error says only that the file is invalid, never which line or what it held (Req 13.10, 13.12). The Guard refuses to read the file when it, or any parent directory, has a `.git` entry (Req 13.11). Values parsed from the file join the `secrets` list passed to `redact`, so none can reach an output.

`loadGuardConfig` collects every missing or invalid variable and returns all names in one error (Req 13.2). The Guard validates the config only after a call is classified `sensitive` (Req 13.4).

### Log entry (JSON lines)

```json
{ "at": 1767225600000, "decision": "deny", "tool": "fs_write", "challengeId": "", "reason": "The Owner did not answer in time. Ask again and approve in your Wallet." }
```

Fields: `at`, `decision` (`allow` or `deny`), `tool`, `challengeId` (empty when none was created), `reason` (empty on allow). No secrets and no `tool_input`. Under Crew `tool` is the display title and can hold command text, so it is passed through `redact` and cut to 256 characters.

### Deny codes and reasons

`DenyCode` is a closed union: `args_invalid`, `input_invalid`, `input_timeout`, `policy_invalid`, `config_invalid`, `env_file_invalid`, `env_file_in_repo`, `workspace_invalid`, `relay_origin_not_https`, `binding_missing`, `binding_invalid`, `binding_unverifiable`, `key_store_unreadable`, `revocation_unreadable`, `too_little_time`, `relay_unavailable`, `relay_rejected`, `relay_bad_answer`, `notify_failed`, `owner_no_answer`, `signature_mismatch`, `response_expired`, `response_replayed`, `response_wrong_challenge`, `response_invalid`, `log_unavailable`, `internal_error`, `internal_timeout`. `denyReason` maps each to one fixed sentence of at most 160 characters (the single limit for every Deny_Reason, including the fatal handlers), naming the cause and the next step. Reasons for `config_invalid` append the variable names, which are not secrets.

### Agent_Key_Store files

```
agent-key.json   { "privateJwk": PrivateJwk, "did": Did }       mode 0600
binding.json     { "credential": string, "storedAt": number }   mode 0600
guard.log        JSON lines                                       mode 0600
```

## Hook configurations

All three configs run the same entry point (`bin/guard.ts`, built to `packages/guard/dist/bin/guard.js`, also exposed as `ttt-guard`). The Guard exits within 290 seconds and Crew kills a hook at 300 seconds, so every config sets 300 seconds in the unit of its format.

| Target | Destination | Timeout field | Value | Classification |
|---|---|---|---|---|
| Kiro IDE and Kiro CLI v3 | `.kiro/hooks/trick-or-trust-guard.json` | `hooks[].timeout`, seconds | `300` | Policy engine (no flag) |
| Kiro CLI legacy agent config | merge into `~/.kiro/agents/<agent>.json` | `hooks.preToolUse[].timeout_ms`, milliseconds | `300000` | Policy engine (no flag) |
| Kiro Crew | `~/.kiro/crew/hooks.json` (Crew Hooks page) | `hooks[].timeout`, seconds, at most 300 | `300` | `--assume-sensitive` |

### IDE and CLI (Requirements 14.2, 14.3, 14.20)

`hooks/ide.json`, also valid for the CLI v3 loader. The project working directory is the workspace, so `pnpm exec` works:

```json
{
  "version": "v1",
  "hooks": [{
    "name": "trick-or-trust-guard",
    "description": "Ask the Owner to approve sensitive tool calls with the Wallet",
    "trigger": "PreToolUse",
    "action": { "type": "command", "command": "pnpm exec ttt-guard" },
    "timeout": 300
  }]
}
```

Omitting `matcher` applies the hook to every tool. The CLI legacy snippet:

```json
{ "hooks": { "preToolUse": [{ "matcher": "*", "command": "pnpm exec ttt-guard", "timeout_ms": 300000 }] } }
```

### Crew (Requirements 14.4, 14.12 to 14.19)

`hooks/crew-hooks.json` follows the `ScriptHook` schema, one hook per canonical tool id. `{{GUARD_ROOT}}` is the absolute path of the repository checkout. The README tells the Owner to replace it (forward or back slashes are both accepted). The config test substitutes a sample absolute path before it validates, so the shipped template and the rendered file are held to the same rules.

```json
{
  "hooks": [
    {
      "id": "trick-or-trust-guard-shell",
      "name": "Trick or Trust Guard: shell",
      "event": "PreToolUse",
      "matcher": "execute_bash",
      "command": "node \"{{GUARD_ROOT}}/packages/guard/dist/bin/guard.js\" --assume-sensitive",
      "timeout": 300,
      "enabled": true
    },
    {
      "id": "trick-or-trust-guard-write",
      "name": "Trick or Trust Guard: file writes",
      "event": "PreToolUse",
      "matcher": "fs_write",
      "command": "node \"{{GUARD_ROOT}}/packages/guard/dist/bin/guard.js\" --assume-sensitive",
      "timeout": 300,
      "enabled": true
    },
    {
      "id": "trick-or-trust-guard-mcp",
      "name": "Trick or Trust Guard: Trick or Trust MCP tools",
      "event": "PreToolUse",
      "matcher": "*trick-or-trust*",
      "command": "node \"{{GUARD_ROOT}}/packages/guard/dist/bin/guard.js\" --assume-sensitive",
      "timeout": 300,
      "enabled": true
    }
  ]
}
```

Design points:

- **Why one hook per id.** Crew compares a matcher with the title, the canonical id and the MCP server name. The canonical id is not on stdin and `tool_name` is a title, so the Guard cannot filter by name. The hook list filters, and the flag makes the Guard treat every call it receives as sensitive, including a Read_Only_Tool name or a title it has never seen.
- **Command form.** A plain `node` call with a quoted absolute script path and one argument. It has no shell operator, redirection or `NAME=value` prefix, so it passes the Crew shell deny list. `cmd.exe` runs it from the Gateway's directory (for example `C:\Windows\system32`), so nothing in it depends on `cwd` or on `pnpm`.
- **Settings.** Crew's allow-listed environment carries none of the Guard variables, so the Guard reads `TTT_RELAY_ORIGIN`, `TTT_WALLET_URL`, the Telegram variables and the optional ones from the Guard_Env_File. `USERPROFILE` and `HOME` are in the allow-list, so the default path resolves with `Fs.homedir()`. `TTT_GUARD_ENV_FILE` can point elsewhere. Secrets are never written into `hooks.json`.
- **Coverage.** The hooks run at the Crew_Permission_Gate on every turn that admits tools, including Telegram and WhatsApp turns and `/yolo`, and any exit other than 0, a crash or a timeout blocks the call. No `agent.kiro_hooks` or agent-spec hook is shipped for Crew because those fail open.
- **Approval mode.** The README recommends Crew approval mode `auto` on the Owner's channel. Crew's own approval prompt goes to the chat that a thief with a hijacked account controls, and the Guard's signature from the Owner's device is the real approval.

### Crew Agent_Spec (Requirement 24)

`agents/trick-or-trust.json` is the agent the Owner runs the Crew bot with. It keeps every state-changing tool off the pre-approved list, so each one reaches the Crew_Permission_Gate and the Guard.

```json
{
  "name": "trick-or-trust",
  "description": "Kiro Crew agent whose only pre-approved tools are read-only. Everything else asks the Guard.",
  "prompt": "You act for your Owner. Sensitive actions need the Owner's approval in the Wallet.",
  "tools": ["*"],
  "allowedTools": ["fs_read", "grep", "glob"],
  "mcpServers": {
    "trick-or-trust": { "command": "node", "args": ["{{TTT_MCP_SERVER_PATH}}"] }
  }
}
```

The `trick-or-trust` MCP server entry has no `autoApprove`. Its command is a placeholder owned by the Crew spec, because this spec only fixes the approval boundary. `allowedTools` holds only Read_Only_Tools: it never lists `web_fetch`, `web_search`, `send_message` or any `@kirocrew-core` entry, which Crew's default agent `kirocrew.json` pre-approves.

### Residual gap and documentation (Requirements 14.15 to 14.18, 24.5 to 24.8)

`docs/threat-model.md` gets a section "Kiro Crew coverage" with three statements: (1) the Guard covers the calls that reach the Crew_Permission_Gate (shell commands, file writes and MCP tools without `autoApprove`); (2) a Pre_Approved_Tool never reaches the gate, which includes `web_fetch`, `web_search` and `send_message` in `kirocrew.json` and any MCP tool auto-approved while `mcp.honour_auto_approve` is on; (3) switching with `/agent` to an agent with a broader `allowedTools` bypasses the Guard, and only an administrator Governance_Ceiling closes the Pre_Approved_Tool gap and the `/agent` gap. Each statement has its own heading so the README can link to it. The README tells the Owner to run the Crew bot with the Agent_Spec, links to those three headings, and documents per config: destination path, every environment variable with required or optional status, the timeout value and its reason (Crew kills at 300 seconds, the Guard exits within 290), the `cmd.exe` runtime and allow-listed environment, the title-versus-canonical-id rule, the gate coverage and fail-closed behavior, and the approval-mode recommendation.

### Config validation

Each format has a pure validator, and a descriptor drives the shared checks. A corrected format changes one entry:

```ts
const FORMATS = {
  ide:      { file: 'hooks/ide.json',               unit: 's',  hooks: (j) => j.hooks,            trigger: (h) => h.trigger, command: (h) => h.action.command, timeout: (h) => h.timeout },
  cliAgent: { file: 'hooks/cli-agent-snippet.json', unit: 'ms', hooks: (j) => j.hooks.preToolUse, trigger: () => 'PreToolUse', command: (h) => h.command,        timeout: (h) => h.timeout_ms },
  crew:     { file: 'hooks/crew-hooks.json',        unit: 's',  hooks: (j) => j.hooks,            trigger: (h) => h.event,   command: (h) => h.command,        timeout: (h) => h.timeout },
};
```

`validateCrewHooks(json, guardRoot)` adds the Crew rules and returns every violation it finds: a hook is missing one of `id`, `name`, `event`, `matcher`, `command`, `timeout`, `enabled`; `event` is not `PreToolUse`; `enabled` is not `true`; `timeout` is not 300 (above 300 fails 14.19, below 300 fails 14.6); the command does not match `^node "(?:[A-Za-z]:[\\/]|/)[^"\r\n&|<>;%^`$]*[\\/]packages[\\/]guard[\\/]dist[\\/]bin[\\/]guard\.js" --assume-sensitive$`; or the matchers are not exactly `execute_bash`, `fs_write` and `*trick-or-trust*`, one hook each. `validateAgentSpec(json)` fails when `allowedTools` holds a name outside the Read_Only_Tool list, or any `mcpServers` entry has an `autoApprove` key. Both are pure, so the tests exercise them with generated mutations.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Properties 1 to 12 cover the Relay, 13 to 20 the Guard's security guarantees, 21 to 37 the Guard's parsing, policy, time and configuration logic, 38 to 41 the Agent_CLI, 42 to 44 the Wallet transport, 45 the Seal fingerprint, and 46 to 54 the Crew integration (assume-sensitive mode, session independence, fatal handlers, pairing header, env file, workspace root, hook and agent-spec validators). Requirements with no property (UI wording, timing wiring, architecture, documentation, e2e scenarios) are covered by unit, smoke and integration tests in the Testing Strategy.

### Property 1: Stored challenge round trip with unique ids

For any sequence of valid Challenges posted to the Relay, each post returns an id matching `^[A-Za-z0-9_-]{43}$`, all ids are distinct, and for any number of retrievals before expiry the Relay returns a Challenge deeply equal to the one posted.

**Validates: Requirements 1.1, 1.5, 2.1, 2.4**

### Property 2: Invalid challenges are rejected without side effects

For any request body that is a Challenge with a missing field, a wrongly typed field, an `expiresAt` more than 300,000 ms ahead, or an `expiresAt` at or before the Relay's current time, the Relay answers 400, returns no id, and leaves the set of stored entries unchanged.

**Validates: Requirements 1.2, 1.3, 1.4, 1.7**

### Property 3: Expired and aged entries are uniformly not found

For any stored Challenge and any later time that is at or after its `expiresAt` or at least 300,000 ms after its creation, a GET of the Challenge, a POST of a response and a poll of the response treat it as unknown. The GET body and status equal those for an id that never existed, and no entry or rate-limit counter older than 300 seconds remains in the store.

**Validates: Requirements 1.6, 2.2, 2.3, 5.6**

### Property 4: Challenge lifecycle matches a reference model

For any sequence of operations (post challenge, get, post response, poll, advance clock) applied to the Relay and to a simple reference model, the Relay and the model agree on every status code. In particular, for any `n` of at least 2 responses to one id, the first gets 202, the other `n - 1` get 409, the first stored response is the one delivered, a malformed response gets 400 and leaves the Challenge open for a later valid response, and after delivery or acceptance every GET, POST and poll for that id gets 404.

**Validates: Requirements 2.5, 3.1, 3.2, 3.3, 3.4, 3.6**

### Property 5: Poll outcome is a pure function of entry state and time

For any entry state (unknown, pending, answered) and any current time, `pollOutcome` returns `unknown` for an absent entry, `delivered` when a response is stored and the Challenge is unexpired, `expired` when the current time is at or after `expiresAt`, and `wait` otherwise.

**Validates: Requirements 4.1, 4.5, 4.6**

### Property 6: Body size limit boundary on every route

For any request to any Relay POST route and any body length `n`, the Relay answers 413 and stores nothing when `n` is greater than 8,192 bytes, and does not answer 413 when `n` is at most 8,192 bytes. For any body that is not valid JSON or does not match the route's shape, it answers 400 and stores nothing.

**Validates: Requirements 5.1, 5.2, 6.8**

### Property 7: Rate limit admits exactly the configured count per window

For any configured limit `L` from 1 to 10,000, any client address, and any number `N` of requests inside one 60-second window, exactly `min(N, L)` requests are processed, the others get 429 with a `Retry-After` value equal to the seconds left in the window, requests from other addresses are unaffected, and the counter resets when the window ends.

**Validates: Requirements 5.3**

### Property 8: A full store rejects new challenges without eviction

For any configured maximum `M` from 1 to 100,000 (generated up to a test-sized bound) and any filled store, the next valid Challenge post gets 503 and every previously stored entry remains retrievable and unchanged.

**Validates: Requirements 5.4**

### Property 9: CORS headers appear only for exact allow-list matches

For any allow-list (possibly empty) and any request `Origin`, the Relay emits CORS allow headers if and only if the `Origin` string equals an entry in the list.

**Validates: Requirements 5.8, 5.9**

### Property 10: Relay configuration validation

For any environment map, `loadConfig` either returns a configuration whose numeric values lie in their allowed ranges and whose origins parse, or returns an error naming exactly one offending variable. The error text never contains the offending value.

**Validates: Requirements 5.10, 5.11**

### Property 11: Binding offer lifecycle matches a reference model

For any sequence of operations (post offer, post credential, poll with the right or wrong pairing code, advance clock) applied to the Relay and to a reference model, they agree on every status. A malformed offer gets 400 and returns no id. A second credential for one offer gets 409 and the first stays. A poll before delivery gets 204 and keeps the offer. The first poll after delivery returns the credential with 200 and deletes both records. Unknown, expired, deleted or wrong-code lookups all get 404.

**Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7**

### Property 12: Every Relay response is `no-store`

For any request to any Relay route and any resulting status, the response carries `Cache-Control: no-store`.

**Validates: Requirements 2.6, 4.8, 6.8**

### Property 13: Guard allows only a valid owner response to its own challenge

For any Relay behavior (status codes 100 to 599, bodies of 0 to 16 KiB including malformed content and bodies that embed a different challenge or owner key, delays up to 120 seconds on a virtual clock, dropped connections) and any sensitive Hook_Input, the Guard exits 0 if and only if the Relay delivered a response that the Seal accepts for the Guard's own Challenge, the Owner_Key from the verified binding and the Guard's own Nonce_Store. In every other case the Guard exits 2 and the tool call does not proceed.

**Validates: Requirements 7.1, 7.4, 7.5, 7.6, 11.4, 11.5, 20.6, 20.7**

### Property 14: A signature from any key other than the Owner_Key is denied

For any response correctly formed for the Guard's Challenge but signed with a key other than the Owner_Key, the Guard exits 2 with the denial code `signature_mismatch`.

**Validates: Requirements 7.2, 12.2, 12.8, 20.1**

### Property 15: Forged responses are denied

For any response made of an arbitrary byte string of 0 to 4,096 bytes, a valid response with at least one altered payload byte, or a valid response with at least one altered signature byte, the Guard exits 2.

**Validates: Requirements 7.2, 20.2**

### Property 16: Each response is accepted at most once

For any valid response and any number of replays from 1 to 10 after the first accepted use, the first use exits 0 and every replay is denied, with the Nonce_Store recording the nonce exactly once.

**Validates: Requirements 7.2, 11.3, 11.9, 20.3**

### Property 17: Responses at or after expiry are denied

For any valid response and any arrival time from `expiresAt` to `expiresAt + 86,400 s`, including `expiresAt` itself, the Guard exits 2.

**Validates: Requirements 20.4**

### Property 18: Responses for another challenge are denied

For any valid response signed by the Owner_Key for a Challenge that differs from the Guard's in the nonce, the audience or the purpose (each alone and in combination), the Guard exits 2.

**Validates: Requirements 7.3, 20.5**

### Property 19: A rejected response is final and leaves the nonce store unchanged

For any sequence of Relay answers whose first deliverable response is invalid, the Guard exits 2 after at most one verification, polls no further, and the Nonce_Store is unchanged by the rejected response, even if a later answer in the sequence would have been valid.

**Validates: Requirements 7.2, 11.8**

### Property 20: A single injected fault always denies

For any single step (stdin read, config load, binding load, `verifyBinding`, Relay post, Telegram send, Relay poll, `verifyChallengeResponse`, log append) and any failure kind injected there (thrown error, timeout, error status, malformed output), the Guard exits 2, writes a Deny_Reason, and does not let the tool call proceed. A fault in the Relay post or in the configuration step sends no Telegram message.

**Validates: Requirements 7.7, 10.8, 10.9, 10.10, 11.7, 12.4, 12.5, 12.7, 13.7, 20.8**

### Property 21: Hook input parse round trip

For any valid Hook_Input, with `session_key`, with `session_id`, with both (then `session_key` wins), or with neither, `parse(serialize(parse(raw)))` equals `parse(raw)`, and the result is the same when the bytes arrive in any chunking.

**Validates: Requirements 8.1, 8.5, 8.6, 8.8**

### Property 22: Invalid hook input is denied before any I/O

For any stdin content that is empty, larger than 1 MiB, not valid JSON, lacks a non-empty string `tool_name`, or has a `tool_input`, a present `session_key` or a present `session_id` of the wrong type, the Guard exits 2, writes a Deny_Reason (naming the invalid field when the field is the cause), makes no network call, and writes nothing to standard output.

**Validates: Requirements 8.2, 8.4, 8.5**

### Property 23: Policy round trip

For any valid Policy, `parsePolicy(serializePolicy(p))` equals `p`.

**Validates: Requirements 9.12**

### Property 24: Read-only tools are never sensitive and unlisted tools always are

For any `tool_input` and any name in the Read_Only_Tool list, the default Policy returns `not_sensitive`. For any tool name that is in no default list, it returns `sensitive`. This holds with the Assume_Sensitive_Flag unset.

**Validates: Requirements 9.5, 9.6, 9.15, 20.12**

### Property 25: Classification is deterministic

For any Hook_Input and Policy, classifying twice, with the clock, the environment variables and earlier calls changed between runs, returns the same result.

**Validates: Requirements 9.7**

### Property 26: File writes are sensitive exactly when the canonical path leaves the workspace

For any workspace, any write path (containing `..` segments, symbolic links, other drives or roots) and any in-memory file system model, the default Policy classifies a file-write call as `not_sensitive` if and only if every target resolves to a canonical path inside the canonical workspace. A path that cannot be resolved, a missing path field, or a malformed `tool_input` is classified `sensitive`. Shell commands that are not a single allow-listed simple command are `sensitive`.

**Validates: Requirements 9.4, 9.9, 9.10**

### Property 27: Not-sensitive calls exit 0 with no I/O and no configuration check

For any `not_sensitive` Hook_Input under the Policy (flag unset) and any environment (including missing or invalid Guard variables, and an unreadable Guard_Env_File when the tool is a Read_Only_Tool), the Guard exits 0, makes no Relay or Telegram call, and writes no log entry.

**Validates: Requirements 9.11, 13.4**

### Property 28: An unusable policy file denies

For any policy file that is unreadable, larger than 1 MB, malformed JSON, or fails schema validation, the Guard exits 2 with a Deny_Reason naming the failure category, and classifies no call as `not_sensitive`.

**Validates: Requirements 9.8**

### Property 29: Purpose is bounded and starts with the tool name

For any tool name and any target description (including very long, multi-line and control-character content), `buildPurpose` returns a string of 1 to 256 characters that begins with the full tool name when the tool name is at most 256 characters, and contains no control characters.

**Validates: Requirements 10.1, 10.7**

### Property 30: Time_Budget bounds the challenge and the run

For any start time, any elapsed time from 0 to 290 seconds and any Relay behavior, `timeBudgetSeconds` equals `min(280, 280 - elapsed)`, the posted Challenge lifetime is `floor(budget)` and never above 280 seconds, no Challenge is created when the budget is under 10 seconds (the Guard exits 2), and the Guard exits no later than 290 seconds after it started.

**Validates: Requirements 10.3, 10.11, 11.10, 20.11**

### Property 31: Posted challenge carries the agent identity and a fresh nonce

For any sensitive call, the Challenge posted to the Relay has `audience` equal to the Agent_Did, a nonce different from every earlier Challenge's nonce, and `expiresAt` in the future by the computed lifetime.

**Validates: Requirements 10.2, 10.3**

### Property 32: Configuration validation names every offender

For any environment map, `loadGuardConfig` returns either a valid configuration or an error listing every missing, empty or invalid variable (non-absolute URLs, non-integer chat id, a store path over 4,096 characters, a Relay origin that is not `https` unless it is `http://localhost` with the development flag on), and each listed name appears once. The variables may come from the Guard_Env_File, the process environment or both.

**Validates: Requirements 10.10, 13.1, 13.2, 13.3, 14.8**

### Property 33: Secrets never reach any output

For any generated bot token, chat id, private key material and any other value read from the Guard_Env_File (including a malformed file whose lines hold secrets), no byte of standard output, standard error, the log file, or any body sent to the Relay contains a secret value, in the success path and in every failure path.

**Validates: Requirements 10.6, 13.5, 13.12, 15.8**

### Property 34: Deny reasons are short, plain sentences

For any deny code and any interpolated variable names, `denyReason` returns one sentence of at most 160 characters with no stack trace, no file path and no exception class name.

**Validates: Requirements 19.4**

### Property 35: Every sensitive decision is logged once, and a log failure denies

For any sensitive call and outcome, exactly one log entry is appended with the decision, tool name, Challenge_Id (empty if none) and Deny_Reason (empty on allow), and no secret. When appending fails, the Guard exits 2 even if a valid approval was received.

**Validates: Requirements 13.6, 13.7**

### Property 36: A bad binding denies before any challenge is created

For any Agent_Key_Store state in which the binding is missing, expired, revoked (by an id in the revocation list), malformed, or bound to a different agent key, the Guard creates no Challenge, contacts neither Relay nor Telegram, and exits 2 with a Deny_Reason that tells the Owner to bind again. For a valid binding the only key accepted is `didToJwk(claims.iss)`.

**Validates: Requirements 12.1, 12.2, 12.3, 12.6**

### Property 37: Decisions do not depend on which Kiro product calls the hook

For any tool call, environment and command-line flags, rendering the same Hook_Input through the three hook configurations (IDE, CLI, Crew) and running the Guard with the same flags gives the same allow or deny decision. The Crew config differs from the other two only by its flag, so the comparison fixes the flag and varies the config wrapper (command line and payload envelope).

**Validates: Requirements 14.9**

### Property 38: Bind payload round trip and total rejection of bad payloads

For any valid Agent_Did, Relay_Origin and offer id, `decodeBindPayload(encodeBindPayload(x))` equals `x`. For any string that is longer than 4,096 characters, unparsable, or missing a field, decoding returns a typed error and never throws.

**Validates: Requirements 16.18, 18.1, 18.2, 18.3**

### Property 39: A binding is stored only when it is verified and the owner is pinned or confirmed

For any Binding_Credential, Owner key, `--owner` value, terminal mode and confirmation answer, the Agent_CLI stores the credential and exits 0 if and only if `verifyBinding` succeeds at the current time, the credential's subject and key are the agent's, and either the owner equals the pinned value, or no pin was given, the terminal is interactive and the answer is `y` or `Y` within 60 seconds. In every other case, including any other answer, empty input, EOF, a non-interactive run without `--owner`, a pin mismatch, or a throwing verifier, nothing is stored and the exit code is non-zero. A malformed `--owner` value posts no offer and renders no QR code.

**Validates: Requirements 16.5, 16.6, 16.7, 16.8, 16.9, 16.10, 16.11, 16.12, 16.13, 16.14, 20.13, 20.14**

### Property 40: Agent key creation is idempotent and never overwrites

For any number of `init` runs from 1 to 5 against the same store, the Agent_Did is the same each time, the key file bytes and modification time are unchanged after the first run, and the Agent_Did equals `jwkToDid` of the stored public key. For any existing key file whose content is not a valid key, `init` leaves it unchanged and exits non-zero.

**Validates: Requirements 15.5, 15.6, 15.10**

### Property 41: Keys are never written inside a Git work tree

For any store path that has a `.git` entry in itself or any ancestor directory, `init` writes nothing, names the path in its message, and exits non-zero.

**Validates: Requirements 15.4**

### Property 42: Approval link round trip and strict id check

For any valid Relay_Origin and Challenge_Id, `parseApprovalLink(buildApprovalLink(x))` equals `x`. For any string whose id does not match `^[A-Za-z0-9_-]{43}$`, parsing returns an error, so the Wallet starts no flow and sends no request.

**Validates: Requirements 17.9**

### Property 43: The Wallet contacts only allow-listed hosts

For any host allow-list and any Approval_Link or bind payload whose Relay_Origin is not in the list, the Wallet makes zero fetch calls, requests no passkey unlock, signs nothing, and reports that the host is not allowed.

**Validates: Requirements 17.2, 18.4**

### Property 44: The Wallet never signs or posts for an expired challenge

For any Challenge and any current time at or after its `expiresAt`, whether at fetch time or approval time, the Wallet does not sign, posts no response, and reports a timeout.

**Validates: Requirements 17.5**

### Property 45: Owner fingerprint format, determinism and rejection

For any well-formed `did:jwk`, `ownerFingerprint` returns four groups of four upper-case hexadecimal characters joined by hyphens, and the same input always gives the same output. For any input that `didToJwk` rejects, it returns a failure and no fingerprint.

**Validates: Requirements 23.3, 23.4**

### Property 46: Assume-sensitive mode asks the Owner for every call

For any valid Hook_Input (including Read_Only_Tool names, Crew display titles, empty `tool_input` objects and tool names the Policy has never seen) and any state of the Policy file (missing, unreadable, oversize, malformed, schema-invalid or valid), running the Guard with the Assume_Sensitive_Flag classifies the call as sensitive, never opens the Policy file, and exits 0 if and only if a Challenge_Response verified against the Guard's own Challenge, the Owner_Key and its own Nonce_Store was received.

**Validates: Requirements 9.13, 9.14, 20.15**

### Property 47: The session identifier never changes the decision

For any valid Hook_Input and any Relay behavior, the exit code and the denial code are the same whether the input carries `session_key`, `session_id`, both, neither, or a different valid string value for either field.

**Validates: Requirements 8.5, 8.6, 20.16**

### Property 48: Fatal handlers always deny with a short reason

For any value thrown as an uncaught exception or rejected as an unhandled rejection (strings, numbers, `undefined`, `null`, plain objects, objects whose `toString` throws, `Error` instances whose message holds a secret), the registered handler writes a Deny_Reason of at most 160 characters that contains none of the generated text, exits with code 2 and never with 0. The handlers are registered before the Guard's first read of standard input.

**Validates: Requirements 11.7, 11.11, 11.12, 20.17**

### Property 49: A Binding poll without the right pairing code gets nothing

For any Binding_Offer (with or without a stored Binding_Credential, with the offer unexpired) and any poll whose `X-Pairing-Code` is missing, malformed (wrong length or characters, repeated header, empty) or a well-formed code that differs from the stored one, and any pairing code placed in the path or query string instead, the Relay answers 404 with the same body as for an unknown id, returns no credential, and leaves the offer and any stored credential unchanged, so a later poll with the right header still gets the credential once.

**Validates: Requirements 6.9, 6.10, 20.18**

### Property 50: Guard_Env_File parsing and precedence

For any set of valid `NAME=value` lines mixed with comments, blank lines and CRLF endings, `parseEnvFile` returns exactly those pairs. For any file that holds at least one line that is not a pair, a comment or blank, it returns an error whose text contains no line of the file. For any file map and process environment, `mergeConfigSources` returns the process value when both set a name, the file value when only the file does, and nothing otherwise.

**Validates: Requirements 13.1, 13.8, 13.9, 13.10, 13.12**

### Property 51: Env file path and Git work tree guard

For any in-memory file system and any `TTT_GUARD_ENV_FILE` value (set or unset), the Guard reads the file named by the variable, or the default `<homedir>/.trick-or-trust/guard.env` when it is unset. If that path or any ancestor has a `.git` entry, the Guard reads nothing, exits 2 and writes a Deny_Reason that says the file must be outside any Git repository. A missing file leaves the process environment as the only source.

**Validates: Requirements 13.8, 13.9, 13.11**

### Property 52: Workspace root resolution

For any `TTT_WORKSPACE_ROOT` value and any working directory, `resolveWorkspaceRoot` returns the value when it is an absolute path that names an existing directory, returns the working directory when the variable is unset, and returns an error (deny `workspace_invalid`) when it is set and is relative, empty, or names a missing path or a file.

**Validates: Requirements 13.13, 13.14**

### Property 53: Crew hook file validation

For any Crew_Hooks_File built from the three required hooks with a generated absolute guard root (Windows drive or POSIX, with spaces and non-ASCII characters in the path), `validateCrewHooks` reports no violation. For any such file with one hook mutated (a field removed, `event` other than `PreToolUse`, `enabled` other than `true`, `timeout` of any integer other than 300, a command without `--assume-sensitive`, a relative path, a shell operator, a redirection or a `NAME=value` prefix in the command, a matcher changed or removed) the validator reports a violation that names the Crew config and the hook id.

**Validates: Requirements 14.4, 14.6, 14.7, 14.10, 14.12, 14.13, 14.19**

### Property 54: Agent spec validation

For any agent spec, `validateAgentSpec` accepts it if and only if every `allowedTools` entry is in the Read_Only_Tool list and no `mcpServers` entry has an `autoApprove` key. For any spec whose `allowedTools` includes a name outside that list (including `web_fetch`, `web_search`, `send_message` or a `@kirocrew-core` entry) or whose MCP server has an `autoApprove` entry (empty or not), it reports a violation. The shipped `trick-or-trust.json` is accepted.

**Validates: Requirements 24.1, 24.2, 24.3, 24.4**

## Error Handling

The Guard fails closed. Every error path ends in exit 2 with a fixed Deny_Reason, a log entry when the call was sensitive, and no tool execution.

| Situation | Deny code | Behavior |
|---|---|---|
| Unknown command-line argument | `args_invalid` | Exit 2 before reading stdin. |
| stdin empty, over 1 MiB, bad JSON, missing `tool_name`, bad `tool_input`, non-string `session_key` or `session_id` | `input_invalid` | Exit 2 before any I/O. The reason names the field. A missing session key is not an error. |
| `uncaughtException` or `unhandledRejection` | `internal_error` | Handler writes the fixed reason and exits 2. The error value is never read. |
| Guard_Env_File unreadable or has a line that is not `NAME=value`, comment or blank | `env_file_invalid` | Exit 2 on a sensitive call. No line is printed. |
| Guard_Env_File path inside a Git work tree | `env_file_in_repo` | The file is not read. Exit 2 on a sensitive call. |
| `TTT_WORKSPACE_ROOT` relative or not an existing directory | `workspace_invalid` | Exit 2 on a sensitive call. In Policy mode a call that needs the root is `sensitive`. |
| stdin open after 5,000 ms | `input_timeout` | Exit 2. |
| Policy file unreadable, over 1 MB, malformed, schema-invalid (flag unset only) | `policy_invalid` | Exit 2. No call is classified `not_sensitive`. With `--assume-sensitive` the file is never read. |
| Path cannot be resolved, tool unknown, input malformed | none | Classified `sensitive`, then the normal flow runs. |
| Env variable missing or invalid (sensitive call only) | `config_invalid` | Reason lists every variable name. |
| Relay origin not https (non-dev) | `relay_origin_not_https` | Exit 2. |
| Binding missing, expired, revoked, malformed, wrong agent | `binding_missing`, `binding_invalid` | No Challenge. Reason says to bind again. |
| Key store or revocation list unreadable | `key_store_unreadable`, `revocation_unreadable` | No Challenge. |
| `verifyBinding` hangs 5 s or throws | `binding_unverifiable` | No Challenge. |
| Budget under 10 s | `too_little_time` | No Challenge, no Telegram. |
| Relay post rejected, unreachable, or slower than 5 s | `relay_rejected`, `relay_unavailable` | No Telegram message. |
| Telegram failure or slower than 5 s | `notify_failed` | The raw error is dropped. Token and chat id are redacted. |
| Poll answer with unexpected status or malformed body | `relay_bad_answer` | Exit 2 at once. |
| Poll errors for 10 s in a row | `relay_unavailable` | Exit 2. |
| 410, or deadline reached | `owner_no_answer` | Exit 2. |
| Seal returns any failure | `signature_mismatch`, `response_expired`, `response_replayed`, `response_wrong_challenge`, `response_invalid` | Mapped from `FailureReason`; unknown reasons map to `response_invalid`. |
| Log append fails | `log_unavailable` | Exit 2, even after a valid approval. |
| Any thrown error | `internal_error` | Generic reason. Nothing from the error object is printed. |
| Watchdog at 288 s | `internal_timeout` | Exit 2. |

Relay errors: every failure body is `{ "error": "<code>" }` with a fixed code. Lookups of unknown, expired, answered and delivered ids share one body. A store read failure answers 500 or 503 with no content. A store write failure leaves no partial entry.

Agent_CLI errors: exit 1 for every failure, with a one-line message that never contains key material. A failed write removes the temporary file, so no partial or empty key file stays.

Relay pairing errors: a Binding poll with a missing, malformed or wrong `X-Pairing-Code` answers 404 `not_found`, the same as an unknown id, and changes nothing.

Wallet errors: a typed code per failure (`host_not_allowed`, `unreachable`, `rejected`, `expired`, `unlock_denied`, `no_person`, returned when no person credential has `expiresAt > clock.now()`, whether absent or expired) mapped to a short message in `ui/messages.ts`. A failed delivery keeps the Challenge on screen until it expires and allows a retry. A response is signed once per approval; a retry resends the same signed response and never signs again.

## Testing Strategy

Every package uses Vitest and fast-check. Property tests live in `*.property.test.ts` and run at least 100 cases (`{ numRuns: 100 }` or higher). Each carries a tag comment in this form: `// Feature: guard, Property 13: Guard allows only a valid owner response to its own challenge`. Each property is one fast-check test. Commands: `pnpm --filter @trick-or-trust/guard test`, `... relay test`, `... seal test`, each with `typecheck`.

PBT applies because the core is pure, deterministic logic over large input spaces (parsers, classifiers, state machines, verification oracles). It does not apply to the UI, to the hook config files, to the Telegram and fetch wiring, or to deployment. Those use example, smoke and integration tests.

### Property test generators and helpers

- **Virtual clock** (`testing/virtual-clock.ts`): `now()` returns a counter; `sleep(ms)` advances the counter and resolves. A scripted Relay waits through `clock.sleep`, so a 280-second wait takes microseconds of real time.
- **In-memory Fs** with symbolic links, drives and modes, with a fault switch per method.
- **Scripted Network**: a function from request to response, with `drop`, `delay`, `status`, `body` actions. The Relay-chaos generator builds scripts from fast-check arbitraries.
- **Keys**: owner, attacker and agent keys from `jose` through `generateKeyPair`, cached per test file to keep 100 runs fast. Valid responses come from the real Seal `signChallenge`, so the tests use real cryptography and no mock verifier.
- **Oracle** for Properties 13 to 19: `expected = response was signed by ownerKey ∧ matches the posted Challenge ∧ arrives before expiresAt ∧ nonce unused`. The test asserts exit 0 if and only if `expected`.

### Unit and example tests

- Relay: held long-poll with fake timers (hold, release on response, 204 after 25 s, 410 at expiry, disconnect), poll capacity 503, store faults, generic 500 body, config exit codes.
- Guard: stdin timeout, 5-second timeouts on post, notify and verify, poll cadence (immediate re-poll after 204, 1-second pause otherwise), 10-second error window, `--policy` over env, missing policy means default, 1 MB boundary.
- Agent_CLI: `init`, `bind` and `status` outputs, 2-second poll cadence, 300-second timeout, win32 permission warning, atomic write failure leaves no file.
- Wallet: component tests for Approve and Bind screens (countdown, decline, passkey cancel, relay failure and retry, delivered record, and a unit test that the Bind screen blocks the binding with `errors.binding.noPerson` and no unlock when there is no Person_Credential, plus unit tests in `Bind.test.tsx` and `bind-agent.test.ts` for "only an expired person credential" giving `no_person`, using the injected clock), `flows/relay.ts` with a fake fetch, an extension of the existing architecture test so `flows/relay.ts` and `flows/bind-agent.ts` use only the injected fetch.
- Messages: a catalog test over every Guard, Agent_CLI and Wallet message template (length at most 120 characters excluding interpolations, no banned words, "binding" terminology, outcome words present).
- Hook configs (`configs.test.ts`): parse each file, then check the trigger is `PreToolUse`, the command names the Guard `bin`, and the timeout equals 300 in seconds or 300,000 in milliseconds per the `FORMATS` descriptor. The IDE and CLI commands carry no `--assume-sensitive`. The Crew file is rendered with a sample root, then checked against `validateCrewHooks` (shape, three matchers, command form, flag, `enabled`). Negative cases mutate a copy (bad JSON, other trigger, missing command, timeout 299, timeout 301, missing field, missing flag) and assert the failure message names the format. Property 53 covers the Crew mutations in bulk.
- Crew shell deny list: a test feeds the rendered Crew commands to a local copy of the deny-list patterns (operators `& | ; < > ^ %`, backticks, `$(`, and a leading `NAME=value`) and asserts no match.
- Agent_Spec (`agent-spec.test.ts`): parse `agents/trick-or-trust.json` and run `validateAgentSpec`. Fixed negative cases add `web_fetch`, `web_search`, `send_message` and `@kirocrew-core` to `allowedTools`, and an `autoApprove` array on the MCP server. Property 54 covers the generated variants.
- Fatal handlers: a spy `Process` records call order. `onFatal` is registered before the first `stdin.chunks()` call. Invoking the handler with sample values exits 2 and never 0.
- Env file and workspace: examples for CRLF, quoted values, a missing file (process environment alone), the default path on `win32` (`C:\Users\x\.trick-or-trust\guard.env`) and POSIX, `.git` in a parent directory, and `TTT_WORKSPACE_ROOT` unset, relative, missing and valid.
- Crew process smoke test (`crew-runtime.smoke.test.ts`): spawns the built `dist/bin/guard.js --assume-sensitive` with `child_process` from a temporary directory standing in for `C:\Windows\system32`, with only the Crew allow-listed variables plus `TTT_GUARD_ENV_FILE`, and feeds a Crew-style payload (`tool_name: "Write File"`) on stdin. With an env file that omits the Relay origin, it expects exit 2 and a stderr that names the variable and holds no env-file value. This proves the settings reach the Guard without the Gateway environment. It needs a prior `pnpm --filter @trick-or-trust/guard build` and is the check against Crew version drift on a machine with Crew installed.
- Docs: a test that the README mentions every variable of `loadGuardConfig`, every destination path, the timeout reason, the `cmd.exe` runtime and allow-listed environment, the title-versus-canonical-id rule, the gate coverage (including Telegram, WhatsApp and `/yolo`), the approval-mode `auto` recommendation with its reason, the instruction to run the Crew bot with the Agent_Spec, and that its relative links to `docs/threat-model.md` resolve to existing headings. A second test checks that `docs/threat-model.md` has the three Crew coverage statements (calls that reach the gate, Pre_Approved_Tools including `web_fetch`, `web_search`, `send_message` and `mcp.honour_auto_approve`, and `/agent` plus the Governance_Ceiling).
- Architecture tests: `packages/seal` and `src/wire` import nothing forbidden; `core/` and `policy/` import no `node:*` module and do not read `Date`, `process` or `fetch`; no LLM client import in `packages/guard`; no `npx` in scripts, README or docs added by this spec; the Wallet imports only `@trick-or-trust/guard/wire`; no function in `core/` exceeds 50 lines (checked with a small AST script).
- Seal: known-answer test for `ownerFingerprint` against a fixed SHA-256 value, plus Property 45.

### Requirement 20 coverage

| Requirement | Property |
|---|---|
| 20.1 | 14 |
| 20.2 | 15 |
| 20.3 | 16 |
| 20.4 | 17 |
| 20.5 | 18 |
| 20.6, 20.7 | 13 |
| 20.8 | 20 |
| 20.9 (a), (b), (c) | 4, 3, 6 |
| 20.10 | file naming and `pnpm --filter` scripts, checked by a repository test |
| 20.11 | 30 |
| 20.12 | 24 |
| 20.13, 20.14 | 39 |
| 20.15 | 46 |
| 20.16 | 47 |
| 20.17 | 48 |
| 20.18 | 49 |

Requirement 24 is covered by Property 54, the Agent_Spec example test and the threat-model docs test. Requirements 14.12, 14.13 and 14.19 are covered by Property 53 and the Crew deny-list test.

### End-to-end test (Requirement 21)

Location: `packages/guard/src/e2e/guard.e2e.test.ts`. It runs in one process and imports the real Relay app (`createApp(deps)` from `@trick-or-trust/relay`, served on a loopback port by `@hono/node-server`), the real `runGuard` and `runAgentCli`, and a Wallet test double built on the real Seal.

Harness:

- `Network` is a real `fetch`-backed adapter wrapped in a **loopback guard**: any request whose host is not `127.0.0.1`, `localhost` or `::1` fails the test. The Telegram API base is a second local Hono app, so `api.telegram.org` is never contacted. The Telegram double records the `sendMessage` body and the test extracts the Approval_Link from it, exactly as the Owner would.
- `Clock` is the virtual clock. The Relay under test gets the same clock, so Relay expiry and Guard deadlines agree and a 280-second wait takes under 5 seconds of real time. The test asserts the wall time.
- The Wallet double (`testing/wallet-double.ts`) parses the link with `parseApprovalLink`, fetches the Challenge from the Relay, signs it with `signChallenge` using a chosen key, and posts the response. It also issues bindings with `issueBinding`.
- Keys: Owner key, attacker key, agent key.

Scenarios:

| # | Scenario | Expected | Requirement |
|---|---|---|---|
| 1 | Approval: sensitive call, wallet double signs with the bound owner key | Guard exits 0 | 21.1 |
| 2 | Wallet double signs with the attacker key | Exit 2, reason `signature_mismatch`, tool not run | 21.2 |
| 3 | No response before expiry on the virtual clock | Exit 2 at or before 280 s after start | 21.3, 21.11 |
| 4 | Malicious Relay double returns a recorded valid response from an earlier Challenge | Exit 2, reason `response_wrong_challenge` | 21.4 |
| 5 | Loopback guard trips on any outside request | Test fails | 21.5 |
| 6 | Binding: Agent_CLI posts an offer, wallet double delivers a valid binding, Agent_CLI confirms with `y` | Stored, exit 0, verified through `verifyBinding` | 21.6, 21.10 |
| 7 | Binding signed by another key or expired | Nothing stored, exit non-zero | 21.7 |
| 8 | Attacker binding with `--owner` pinned to another owner, and with answer `n` | Nothing stored, exit non-zero | 21.9 |
| 9 | Budget exhausted on the virtual clock | Exit 2 no later than 290 s after start | 21.11 |
| 10 | Contract: the Relay's validators accept everything `wire` builds and reject what `wire` rejects | Agreement | design decision on Relay validators |
| 11 | Crew-style call: `--assume-sensitive`, `tool_name` `Write File`, no session key, and a second call named `fs_read` | Both create a Challenge. Owner key signs: exit 0. Attacker key: exit 2 | 9.13, 20.15 |
| 12 | Binding poll through the real Relay with a wrong `X-Pairing-Code`, then the right one | 404 then the credential once | 6.9, 20.18 |

Scenarios 1 to 4 and 9 assert the stderr Deny_Reason and the log entry. Scenario 2 and 4 also assert that the Nonce_Store was not consumed by the rejected response.

### Seal addition

`ownerFingerprint(did)` is added to `packages/seal/src/fingerprint.ts` and exported from `index.ts`. It is async because WebCrypto `digest` is async. Property 45 and a known-answer test live in `fingerprint.property.test.ts` and `fingerprint.test.ts`.

### Documentation deliverables

- `packages/guard/README.md`: install steps for the user's own Kiro, config destinations, environment variables, the Guard_Env_File, timeout reason, the Crew runtime facts (`cmd.exe`, working directory, allow-listed environment), the title-versus-canonical-id rule, gate coverage, the approval-mode `auto` recommendation, how to run the Crew bot with the Agent_Spec, and relative links to the Crew coverage headings in `docs/threat-model.md`.
- `docs/threat-model.md`: section "Kiro Crew coverage" with the three statements and the Governance_Ceiling note (Requirement 24.5 to 24.7).
- `docs/kiro-usage.md`: one entry each for specs (this combined spec), hooks (`PreToolUse` Guard, Crew Hooks-page hooks), steering (the three rule files), Crew (hook config, Agent_Spec and the bot), and property-based testing (the 54 properties).
