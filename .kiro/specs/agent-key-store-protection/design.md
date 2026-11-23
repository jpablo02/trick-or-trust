# Design Document

## Overview

The Agent_Key_Store (`%USERPROFILE%\.trick-or-trust\agent`) holds the agent private key as plaintext JSON. On Windows the folder inherits an ACL, and the Crew agent spec pre-approves `fs_read`, `grep` and `glob`, so a prompt-injected agent can read the key and leak it. This design closes the gap in four layers, all inside `packages/guard`:

1. **ACL (Windows).** `ttt-agent init` and `ttt-agent protect` restrict the store directory and its files to the current user and SYSTEM with `icacls`, then read the ACL back and verify it.
2. **DPAPI (Windows).** The private key is stored in a new `agent-key.json` format (V2) encrypted with DPAPI, scope CurrentUser. The DID and public JWK stay in clear. A new `ttt-agent protect` command migrates a V1 file in place and keeps the DID, so `binding.json` stays valid.
3. **Path check.** The agent spec no longer pre-approves `fs_read`, `grep` and `glob`. Three new Crew hooks run the Guard in a fast `--check-paths` mode that denies a read when a path resolves inside the store.
4. **Mention check.** For shell and write calls the Guard first checks whether any string in the tool input names the store path, and denies at once without bothering the Owner.

Nothing changes in `apps/relay`, `apps/wallet` or `packages/seal`. The Guard stays deterministic, calls no LLM and prints no secret. Decisions that cannot be completed deny the call (fail closed).

### Design decisions

| Decision | Choice | Reason |
|---|---|---|
| Process spawning | One injected `ProcessRunner` (`execFile`, argument arrays, no shell) used for `icacls`, `whoami` and `powershell.exe` | One seam for tests (Req 5.5, 17.1, 17.3). No Windows needed to run the suite. |
| Executable lookup | Absolute paths under `%SystemRoot%\System32` (`icacls.exe`, `whoami.exe`, `WindowsPowerShell\v1.0\powershell.exe`) | libuv searches the current directory first on Windows. The Guard runs in an agent-writable workspace, so a planted `powershell.exe` would run with the Owner's rights. If `SystemRoot` is unset the step fails closed. |
| DPAPI script | Fixed script passed with `-EncodedCommand`; data (base64) only on stdin; result base64 on stdout | No data in arguments, environment or files (Req 5.3, 5.4). `-EncodedCommand` avoids quoting problems. |
| ACL read-back | Parse `icacls <path>` text, compare principals by account name | `icacls` is the tool the requirements name. Names are resolved for the two permitted SIDs once per run (see ACL verification). |
| Tool identification in check mode | Hook command carries `--check-paths=<tool>`; the display name in `tool_name` is a second source | Live check showed matcher names and `tool_name` differ and the `glob` display name is unverified. A declared tool never depends on a guess. |
| Mention check position | After the hook input is read and before classification and config | A shell `cat <store>\agent-key.json` can be classified "not sensitive" when the store lies inside the workspace. The check must run first. |
| Fs seam | Add `Fs.realpathNative` | Node's JS `realpath` does not expand 8.3 short names; `realpath.native` does (Req 13.4). Existing `realpath` callers keep their behavior. |

### Clarifications of the requirements (for review)

- **Inherited entries (Req 3.1, 4.1).** A file created later inside the hardened directory (`guard.log`, `retry-denials.json`, atomic-write temp files) carries ACEs marked inherited from the directory. The verifier therefore requires "no inherited entry" on the directory itself and, for files, accepts inherited entries only for the two permitted principals. Any entry for another principal fails, inherited or not.
- **Tool names (Req 12.8).** `--check-paths` may be given bare (identify by display name only) or as `--check-paths=<fs_read|grep|glob>` (what the shipped hooks use). If both identify a tool and they differ, the call is denied.
- **Timeouts.** A path check or mention check that exceeds its 450 ms budget denies with the existing `internal_timeout` code.

## Architecture

### Components and layers

```mermaid
flowchart TD
  subgraph CLI[ttt-agent]
    init[init] --> prot[protect core]
    protectCmd[protect] --> prot
    statusCmd[status] --> level[protectionLevel]
  end
  subgraph Guard[ttt-guard]
    args[parseGuardArgs] --> input[readInput]
    input -->|--check-paths| pc[pathCheckFlow]
    input -->|shell or write| mc[mentionCheck]
    mc -->|names store| deny2[exit 2 key_store_off_limits]
    mc -->|else| cls[classify and approval flow unchanged]
    cls --> bind[loadBinding]
    bind --> ks[readAgentIdentity V1 or V2]
  end
  prot --> acl[acl.ts edge]
  prot --> dp[dpapi.ts edge]
  ks --> dp
  acl --> runner[ProcessRunner]
  dp --> runner
  runner --> real[adapters/runner.ts execFile]
  pc --> sg[store-guard.ts edge]
  mc --> sg
  sg --> sp[core/store-path.ts pure]
  acl --> ca[core/acl.ts pure]
  ks --> ck[core/key-file.ts pure]
```

The repository rule holds: pure functions in `core/` (no `node:*`, no `Date`, functions of 50 lines or fewer, enforced by `repo.architecture.test.ts`), side effects in edge modules reached through `deps.ts`. Production wiring is only in `bin/*.ts` and `adapters/`.

### Guard flow with the new steps

```mermaid
sequenceDiagram
  participant C as Crew gate
  participant G as ttt-guard
  participant F as Fs and env
  C->>G: PreToolUse JSON on stdin
  G->>G: parse args, read input
  alt --check-paths
    G->>G: grep with only query and explanation? exit 0
    G->>F: store dir, bases, realpathNative of candidates
    G-->>C: exit 2 key_store_off_limits or exit 0
  else shell or write tool
    G->>F: store dir and real path
    G->>G: normalized text contains store path?
    G-->>C: exit 2 key_store_off_limits (no Relay, no Telegram)
    G->>G: otherwise existing classify and approval flow
  end
```

Order inside `guardFlow` (`packages/guard/src/guard.ts`): `parseGuardArgs` → `readInput` → `pathCheckFlow` when `--check-paths` is set → `mentionCheck` for shell and write tools → `isSensitive` → `sensitiveFlow`. `isSensitive` is split so the loaded policy is reused by the mention step (the policy file is still never opened under `--assume-sensitive`).

### Research summary

- **DPAPI.** `ProtectedData.Protect/Unprotect` with `DataProtectionScope.CurrentUser` ties the blob to the Windows user profile. Without entropy, any process of the same user can unprotect it, which matches the stated residual risk. Windows PowerShell 5.1 loads it with `Add-Type -AssemblyName System.Security`. Source: [ProtectedData class](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.protecteddata).
- **icacls.** `/inheritance:r` removes inherited ACEs, `/reset` replaces the DACL with the default inherited one, `/grant:r` replaces existing grants for a principal, `*S-…` addresses a SID, and `(OI)(CI)` makes a directory ACE inherit to children. Source: [icacls](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/icacls).
- **Crew behavior.** All findings in the "Verified findings" section of `requirements.md` (live check of Kiro Crew 0.13.0 and the installed docs `agent-spec-fields.md`, `steering-and-hooks.md`, `tool-approvals.md`): hooks decide only where the gateway approves the call, so a pre-approved tool cannot be protected by a hook; `fs_read` hook input has an absolute backslash `path`; `grep` has no path field and searches only the Crew workspace; `deniedPaths` is not relied upon.
- Content from the Microsoft pages was paraphrased for licensing compliance.

## Components and Interfaces

### New and changed files in `packages/guard/src`

| File | Kind | Content |
|---|---|---|
| `deps.ts` | change | Add `ProcessRunner`, `RunResult`, `Dpapi`, `DpapiResult`; add `Fs.realpathNative`; add optional `runner?` to `GuardDeps` and `AgentCliDeps`. |
| `core/key-file.ts` | new, pure | `parseKeyFile`, `printKeyFileV2`, `printKeyFileV1`, types `KeyFile`, `KeyFileV1`, `KeyFileV2`. |
| `core/acl.ts` | new, pure | `parseWhoami`, `buildAclCalls`, `parseIcaclsAces`, `verifyAcl`, `protectionLevel`, `storeInWorkspace`. |
| `core/store-path.ts` | new, pure | `normalizePathText`, `expandHome`, `isUnder`, `splitGlob`, `globReaches`, `textNamesPath`, `extractPathTokens`. |
| `core/tool-id.ts` | new, pure | `identifyProtectedTool`, `stringsOf`, `PROTECTED_TOOLS`. |
| `core/deny.ts` | change | New code `key_store_off_limits` with catalog text. |
| `config/args.ts` | change | `checkPaths?: ProtectedTool \| 'any'` in `GuardArgs`. |
| `store-guard.ts` | new, edge | `loadStoreForms`, `resolveCandidate`, `pathCheck`, `mentionCheck`. |
| `dpapi.ts` | new, edge | `createDpapi(runner, systemRoot)`. |
| `acl.ts` | new, edge | `resolvePrincipals`, `hardenStore`, `verifyStore`. |
| `adapters/runner.ts` | new, edge | Real `ProcessRunner` over `node:child_process` `execFile`. |
| `adapters/fs.ts` | change | `realpathNative` via `fs.promises.realpath.native`. |
| `keystore.ts` | change | `readKeyFile`; `readAgentIdentity` accepts V1 and V2 and takes `dpapi`. |
| `agent-cli/init.ts`, `status.ts`, `index.ts` | change | Windows flow, `protect` command, `protection:` line. |
| `agent-cli/protect.ts`, `protect-messages.ts` | new | `runProtect` and messages. |
| `guard.ts` | change | `pathCheckFlow`, mention step, DPAPI wiring. |
| `hooks-check/validate.ts` | change | Six Crew hooks; protected tools not allowed in `allowedTools`. |
| `testing/fs.ts`, `testing/*` | change | `realpathNative`, fake runner, fake dpapi. |
| `hooks/crew-hooks.json`, `agents/trick-or-trust.json` | change | Three new hooks; `allowedTools` emptied of the file tools. |
| `bin/guard.ts`, `bin/agent.ts` | change | Wire the real runner. |

### `deps.ts` additions

```ts
export interface RunResult { code: number | null; stdout: string; timedOut: boolean }
export interface ProcessRunner {
  /** execFile semantics: no shell, `args` is an array. `input` goes to stdin. Never rejects. */
  run(file: string, args: readonly string[], opts: { input?: string; timeoutMs: number }): Promise<RunResult>;
}
export type DpapiErrorCode = 'dpapi_unsupported' | 'dpapi_failed' | 'dpapi_timeout' | 'dpapi_bad_output';
export type DpapiResult = { ok: true; value: string } | { ok: false; code: DpapiErrorCode };
export interface Dpapi {
  protect(plainBase64: string): Promise<DpapiResult>;   // returns blob base64
  unprotect(blobBase64: string): Promise<DpapiResult>;  // returns plain base64
}
// Fs: realpathNative(path): Promise<string>  (8.3 names expanded)
```

`GuardDeps.runner?` and `AgentCliDeps.runner?` are optional so existing tests compile. A missing runner on Windows behaves like a failed runner (fail closed).

### Key file (`core/key-file.ts`)

```ts
export type KeyFileV1 = { v: 1; privateJwk: PublicJwk & { d: string } };
export type KeyFileV2 = { v: 2; protection: 'dpapi'; did: Did; publicJwk: PublicJwk; blob: string };
export type KeyFile = KeyFileV1 | KeyFileV2;
export type ParseKey = { ok: true; value: KeyFile } | { ok: false; reason: 'malformed' };
parseKeyFile(text: string): ParseKey      // total, never throws; strips a BOM like keystore.ts does today
printKeyFileV1(k: KeyFileV1): string      // JSON.stringify + "\n", field order as today
printKeyFileV2(k: KeyFileV2): string      // fields v, protection, did, publicJwk, blob in this order
```

V2 parsing checks: `v === 2`, `protection === 'dpapi'`, all fields present with the right types, `publicJwk` passes `isPublicJwk` (P-256), `blob` is base64, and `jwkToDid(publicJwk) === did`. The parser reads text already limited by `MAX_STORE_FILE_BYTES` (64 KiB) in `Fs.readFile`.

`keystore.ts` gains `readKeyFile(fs, dir): StoreResult<KeyFile>`. `readAgentIdentity(fs, dir, dpapi?)` keeps its signature shape plus the optional third argument:

- V1: as today (public identity only).
- V2: on `win32` with a `Dpapi`, unprotect the blob, parse the recovered JWK, derive the DID from its public part, and require it equals `did` and the file's `publicJwk` coordinates. The recovered JWK is dropped at once. Any failure, a missing `Dpapi`, or a non-Windows platform returns `{ ok:false, reason:'unreadable' }`, which `loadBinding` already maps to `key_store_unreadable` (exit 2). No fallback source exists (Req 9.3).

### ACL (`core/acl.ts` and `acl.ts`)

Pure core:

```ts
parseWhoami(text: string): { sid: string } | undefined        // csv line, SID must match /^S-1-\d+(-\d+)+$/
buildAclCalls(path: string, kind: 'dir' | 'file', userSid: string): readonly (readonly string[])[]
parseIcaclsAces(text: string, path: string): Ace[]            // { principal, flags: Set<string> }
verifyAcl(input: { dir: Ace[]; files: Ace[][]; userName: string; systemName: string }): AclVerdict
protectionLevel(i: { platform; aclVerified; keyVersion: 1|2; inWorkspace }): 'strong'|'weak'|'mode-only'
storeInWorkspace(store: string, roots: readonly string[], platform): boolean
```

`buildAclCalls` returns three argument arrays per object, run in order (the first element is the path, never concatenated with other text):

1. `[path, '/reset']`
2. `[path, '/inheritance:r']`
3. `[path, '/grant:r', '*<userSid>:(OI)(CI)F', '/grant:r', '*S-1-5-18:(OI)(CI)F']` for a directory, and `...:F` for a file.

`/reset` removes explicit ACEs from earlier runs so that the result is exactly the two principals. Each call has a 15 s timeout; any non-zero exit or timeout is a failure of the ACL step.

Edge (`acl.ts`): `resolvePrincipals(runner)` runs `whoami.exe /user /fo csv /nh` for the SID (Req 2.3, 2.6), then one fixed PowerShell script (UTF-8 output) for the account names of the current user and of `S-1-5-18`. `hardenStore(deps, dir)` applies the calls to the directory and to each of `agent-key.json`, `binding.json`, `guard.log`, `retry-denials.json` that exists. `verifyStore(deps, dir)` runs `icacls.exe <path>` on the same objects and calls `verifyAcl`.

**Verification rule** (`verifyAcl`): the directory has no entry flagged `(I)`; every entry of the directory and the files names the current user or SYSTEM (case-insensitive), is an allow entry with `F`; both principals appear on the directory; no deny entry anywhere. Account names are compared after reducing both sides to ASCII characters, because `icacls` prints in the OEM code page. The check is therefore weaker for account names with non-ASCII letters; this limit is documented in `docs/threat-model.md`.

Why store files are not enumerated: only the four known file names matter, and temp files created by atomic writes inherit the directory ACL and exist for milliseconds.

### DPAPI runner (`dpapi.ts`)

`createDpapi(runner, systemRoot): Dpapi`. It runs `<SystemRoot>\System32\WindowsPowerShell\v1.0\powershell.exe` with `['-NoProfile','-NonInteractive','-EncodedCommand', <base64 UTF-16LE of fixed script>]`, `input` = base64 data, `timeoutMs` = 20000. The script reads stdin, calls `[System.Security.Cryptography.ProtectedData]::Protect|Unprotect(bytes, $null, 'CurrentUser')` and writes base64 to stdout. The script text holds no data. Result mapping: `timedOut` → `dpapi_timeout`; non-zero code → `dpapi_failed`; stdout not matching `^[A-Za-z0-9+/]+={0,2}$` or over 64 KiB → `dpapi_bad_output`. A failure value carries only the code. The private JWK is turned into UTF-8 JSON then base64 before `protect`, and decoded after `unprotect`.

### `ttt-agent` commands

`init` (Windows, new key): generate key → `fs.mkdirp` → `hardenStore` on the directory → `dpapi.protect` (failure: no file written, fixed message with code, exit 1) → `writeFileAtomic` V2 → `hardenStore` on the files → `verifyStore` → print result. ACL failure prints one warning and continues (Req 3.2). When the ACL is verified the old "Windows cannot limit these files" warning is not printed. An existing V1 is left unchanged with a hint to run `ttt-agent protect`.

`protect` (new, `runProtect`): on non-Windows prints that DPAPI does not apply and changes nothing. On Windows:

1. Read and parse the key file (missing or malformed → existing invalid-key message, exit 1).
2. `hardenStore` then `verifyStore` (failure → warning, continue).
3. V1 only: `dpapi.protect` → build V2 with the same DID → `dpapi.unprotect` of that blob in memory and compare the DID → atomic write → read the file back, parse, unprotect again and compare. If any step fails, rewrite the original V1 text (kept in memory) and exit 1. No backup or plaintext copy is written; the adapter already removes its temp file on error.
4. V2 only: change no key content, re-run steps 2 and the workspace check, exit 0.
5. Evaluate `storeInWorkspace`, print the warning and remedy when true (fixed text, no path).

`status`: on Windows also prints `protection: strong|weak` with one remedy line per failed condition; on other platforms `protection: mode-only`. It never prints keys, blobs, SIDs or `icacls` output.

`Store_In_Workspace` inputs: the store's resolved forms (configured and real path), the Crew workspace `<USERPROFILE>\.kiro\crew\workspace` (skipped with a one-line note when `USERPROFILE` is unset), and `TTT_WORKSPACE_ROOT` when set. True when the store equals or lies under a present root. The function is pure over the resolved strings; the edge resolves them through `Fs`.

### Path check and mention check

**Pure path logic (`core/store-path.ts`).**

- `normalizePathText(raw, platform, env)`: expand a leading `~`, `%USERPROFILE%`, `$HOME`, `$env:USERPROFILE`; strip `\\?\` and turn `\\?\UNC\` into `\\`; map `\` to `/`; collapse repeated separators; resolve `.` and `..` segments; lowercase on win32; drop the trailing separator.
- `isUnder(rootNorm, pathNorm)`: equal, or `pathNorm` starts with `rootNorm + '/'`. A sibling such as `agent-other` is not under `agent`.
- `splitGlob(pattern)`: expands `{a,b}` alternatives (at most 64 results; more means "inside"), then returns the literal prefix (whole segments before the first segment holding `*?[]{}`) and the remaining segments.
- `globReaches(prefixNorm, restSegments, storeNorm)`: true when the prefix is the store or under it, or is an ancestor of the store and the remaining pattern segments can be aligned with the path from the ancestor to the store (`**` matches zero or more segments, every other segment is converted to a regular expression and tested against the store path segment; a conversion that fails counts as a match). Segments after the store are unconstrained.
- `textNamesPath(text, storeForms, platform, env)`: normalizes the whole text with the same rules (text-wide separators, `..` collapsing, case) and checks that any normalized store form occurs and is followed by the end of the text, a separator, or a non-path character.
- `extractPathTokens(text)`: up to 32 absolute-looking tokens (drive letter, UNC, rooted, `~`, `%VAR%`) for the edge to resolve.

**Tool identification (`core/tool-id.ts`).** `identifyProtectedTool(declared, toolName)` maps the lower-cased `tool_name` with `_` and `-` read as spaces: `fs read` and `read file` → `fs_read`; `grep` and `grep search` → `grep`; `glob` or any name containing the word `glob` → `glob`. Unknown names return `undefined`. `stringsOf(value, skipKeys)` returns every string at any depth except values under the key `explanation` (and, for `grep`, under `query`).

**Edge (`store-guard.ts`).**

- `loadStoreForms(fs, storeDir)` returns the normalized configured path and the normalized `realpathNative` of the store (longest existing prefix). If the store does not exist and cannot be resolved, only the textual form is used.
- `resolveCandidate(fs, raw, bases)` produces, for each base (Workspace_Root when set, session `cwd`, and for `glob` every absolute string in the input), the textual normalized form and the real form: `realpathNative` on the longest existing prefix with the remaining segments appended. An error whose code is not `ENOENT` or `ENOTDIR` is reported as inside (Req 13.7).
- `pathCheck(ctx)`: `grep` with no string field other than `query` and `explanation` returns allow without any Fs call (Req 12.3). Otherwise all candidates (at most 64, more denies) are resolved concurrently inside a 450 ms `within` budget. A candidate is inside when its textual or real form is under a store form, or when it holds glob characters and `globReaches` is true for either form. Invalid input, an undetermined store, or an unknown tool denies.
- `mentionCheck(ctx)`: `textNamesPath` on every string at any depth, then `extractPathTokens` resolved through `realpathNative` and tested with `isUnder` against the real store form (catches 8.3 names and junctions). The pure text step always completes; a resolution error in a token or a timeout denies.

**Guard wiring (`guard.ts`).** A deny from either step uses code `key_store_off_limits`, sets `state.sensitive = true` so that `finish` writes the `guard.log` line (tool name, decision, fixed reason), and creates no challenge, no Relay call, no Telegram message and no retry-denial record (the code is not in `COOLDOWN_CODES`). An allow in check mode writes nothing. The store directory comes from the merged `TTT_AGENT_STORE` (env or Guard_Env_File) with the existing `resolveStoreDir`.

The new catalog entry (at most 160 characters with the shared retry hint):

```ts
key_store_off_limits: { plain: 'Denied: the agent key store is off limits to agent tools, and this call reaches it. ' + NO_RETRY }
```

`config/args.ts`: `--check-paths` and `--check-paths=<fs_read|grep|glob>`; combined with `--assume-sensitive` or `--policy`, or with an unknown tool, it is `args_invalid`.

### Hooks and agent spec

`packages/guard/agents/trick-or-trust.json`: `"allowedTools": []`. `hooks/crew-hooks.json` keeps its three hooks and adds three more with `event: PreToolUse`, `timeout: 300`, `enabled: true` and ids `trick-or-trust-guard-read`, `-grep`, `-glob`:

```json
{ "matcher": "fs_read", "command": "node \"{{GUARD_ROOT}}/packages/guard/dist/bin/guard.js\" --check-paths=fs_read" }
```

`hooks-check/validate.ts`: `CREW_MATCHERS` grows to six; `CREW_COMMAND_REGEX` accepts either `--assume-sensitive` or `--check-paths=(fs_read|grep|glob)` as the final flag; the flag must match the hook's matcher; the "exactly 3 hooks" rule becomes six; `validateAgentSpec` reports a violation for any of the three file tools in `allowedTools`. The shipped files keep `{{TTT_MCP_SERVER_PATH}}` and `{{GUARD_ROOT}}`. No `deniedPaths` entry is added.

## Data Models

```ts
// agent-key.json V1 (unchanged)
{ "v": 1, "privateJwk": { "kty": "EC", "crv": "P-256", "x": "...", "y": "...", "d": "..." } }
// agent-key.json V2
{ "v": 2, "protection": "dpapi", "did": "did:jwk:...", "publicJwk": { "kty": "EC", "crv": "P-256", "x": "...", "y": "..." }, "blob": "<base64 DPAPI blob of UTF-8 JSON of the private JWK>" }

type Ace = { principal: string; flags: ReadonlySet<string> };   // flags: F, I, OI, CI, DENY ...
type AclVerdict = { ok: true } | { ok: false; reason: 'extra_principal' | 'missing_principal' | 'not_full' | 'inherited_on_dir' | 'deny_entry' };
type ProtectionLevel = 'strong' | 'weak' | 'mode-only';
type ProtectedTool = 'fs_read' | 'grep' | 'glob';
```

Fixed messages (English, at most 120 characters excluding interpolations, no paths, keys, SIDs): ACL step failed with remedy "run `ttt-agent protect`"; DPAPI failed with its code; `protection: strong|weak|mode-only` and remedies; Store_In_Workspace warning with the `TTT_AGENT_STORE` remedy; DPAPI not applicable on this platform. The old `win32Warning` is printed only when the ACL is not verified.

`docs/threat-model.md` gains the Live_Verification_Record exactly as listed in Requirement 1 and a layer table. `packages/guard/README.md` documents `protect`, `protection:`, V1/V2, the two checks, the Store_In_Workspace warning and the measured DPAPI time per Guard run (one extra PowerShell start per Guard run that reads a V2 key). `docs/local-e2e.md` adds `ttt-agent protect` after `init`. `docs/kiro-usage.md` records the spec, hooks, PBT and the live check.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Reflection: properties on the same function were merged (key file parse, ACL command shape, path spellings, check-mode decisions). Requirements that depend on real Windows behavior (ACL effect, DPAPI effect, inheritance of later files, timing) are covered by the opt-in smoke test, not by properties.

### Property 1: Key file round trip

For any valid Key_File_V1 or Key_File_V2 value, parsing the printed text produces a value equal to the original.

**Validates: Requirements 6.1, 6.2, 6.3, 6.6**

### Property 2: Malformed key files are rejected

For any valid key file text mutated by changing `v`, changing `protection` in a V2 file, removing a field, replacing `publicJwk` with a non-P-256 key, or replacing `did` with a DID that does not derive from `publicJwk`, the parser returns `malformed`.

**Validates: Requirements 6.4, 6.5**

### Property 3: ACL commands use SIDs, argument arrays and inheritance removal

For any valid SID and any path string (spaces, quotes, non-ASCII), every argument array from `buildAclCalls` has the path as its own first element, contains `/inheritance:r`, grants Full control to `*<SID>` and `*S-1-5-18`, contains no account name and no shell option, and every grant for a directory carries `(OI)(CI)`.

**Validates: Requirements 2.3, 2.4, 2.5, 17.1**

### Property 4: Only a valid SID reaches icacls

For any text, `parseWhoami` returns a SID only when the text holds a valid SID, and when it does not, the hardening step runs no `icacls` call and reports the failure warning.

**Validates: Requirements 2.6, 3.2**

### Property 5: ACL verdict is exactly the two principals with Full control

For any generated set of ACEs (current user, SYSTEM, localized Administrators, other users, deny entries, inherited flags, missing principals), `verifyAcl` accepts if and only if every entry belongs to the current user or SYSTEM, both are present with Full control, there is no deny entry, and the directory has no inherited entry.

**Validates: Requirements 3.1**

### Property 6: Protection level follows the three conditions

For any platform, ACL result, key file version and Store_In_Workspace value, `protectionLevel` is `mode-only` off Windows, `strong` on Windows if and only if the ACL is verified, the key file is V2 and the store is not in a workspace, and `weak` otherwise.

**Validates: Requirements 3.4, 3.5, 19.3**

### Property 7: DPAPI data travels only on stdin

For any plaintext, `protect` and `unprotect` call the injected runner with fixed arguments that contain no part of the data, the absolute PowerShell path, `-NoProfile` and `-NonInteractive`, a 20000 ms timeout, and the data only in `input`.

**Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.6**

### Property 8: DPAPI failures carry only a fixed code

For any runner result (exit code, timeout flag, stdout text), the DPAPI wrapper returns success only for exit code 0 with valid base64 output, and every failure value contains one of the four fixed codes and no part of the child output.

**Validates: Requirements 5.7**

### Property 9: Protect preserves identity, leaves no plaintext and is idempotent

For any generated P-256 key stored as Key_File_V1 with a binding for its DID, running `protect` with a reversible fake DPAPI yields a Key_File_V2 whose DID equals the original, whose unprotected blob equals the original private JWK, whose store files contain no part of `d`, and whose bytes do not change when `protect` runs a second time. A failing verification leaves the original V1 content in place.

**Validates: Requirements 7.2, 8.1, 8.2, 8.3, 8.4, 8.5, 8.8, 16.6**

### Property 10: Unreadable V2 keys always deny without leaks

For any generated key and any failure (DPAPI failure, timeout, bad output, recovered key with another DID, no runner, or a non-Windows platform), the Guard exits 2 with `key_store_unreadable`, uses no other key source, and no output (stdout, stderr, `guard.log`, deny reason) contains the private key, the blob, the child output or a SID.

**Validates: Requirements 3.6, 9.1, 9.2, 9.3, 9.4, 9.5, 16.4**

### Property 11: Off Windows no platform tool runs

For any `ttt-agent` command (`init`, `status`, `protect`, `bind`) on a POSIX file system, the injected runner records zero calls, `init` writes Key_File_V1 with modes 0700 and 0600, and `protect` changes no file.

**Validates: Requirements 8.7, 10.1, 10.2**

### Property 12: Every spelling of a store path is inside

For any store file or the store directory itself, and any spelling made by case changes, extra `.` segments, `..` detours, doubled or mixed separators, a `\\?\` prefix, `~`, `%USERPROFILE%` or `$HOME` forms, a symlink or junction alias, or an 8.3-style alias provided by the file system fake, the path resolver reports the path as inside the store.

**Validates: Requirements 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.8, 13.9**

### Property 13: Paths outside the store stay outside

For any non-glob path that resolves outside the store (including siblings such as `agent-other` and the parent directory), the path resolver reports it as outside.

**Validates: Requirements 13.10**

### Property 14: Resolution errors fail closed

For any candidate path where `realpathNative` fails with an error code other than `ENOENT` or `ENOTDIR`, the path resolver reports the candidate as inside.

**Validates: Requirements 13.7, 16.8**

### Property 15: Glob reach is decided by the literal prefix and the segments

For any base directory that is an ancestor of the store, any glob generated by replacing parts of the relative path to a store file with wildcards, `**` segments or brace alternatives, `globReaches` is true. For any glob with a literal segment that cannot match the corresponding segment of the path from the ancestor to the store and no `**` before it, `globReaches` is false.

**Validates: Requirements 14.1, 14.2, 14.3, 14.4, 14.6**

### Property 16: Path check mode decision

For any hook input in check mode with any combination of tool name or declared tool: a protected tool whose string values (any depth, except `explanation`; for `grep` except `query`) resolve inside the store exits 2; one with no such value exits 0; `grep` with only `query` and `explanation` exits 0 with no file system call; invalid JSON, a missing `tool_input`, an unknown tool, an undetermined store, an unknown field name for `glob`, or a declared tool that conflicts with `tool_name` exits 2.

**Validates: Requirements 12.1, 12.2, 12.3, 12.4, 12.5, 12.7, 12.8, 12.9, 12.10, 14.5**

### Property 17: Denials by the two checks have no side effects and log no text

For any path text or command text, a denial by the path check or the mention check makes no Relay call, sends no Telegram message, creates no challenge, writes no retry-denial record, and appends one `guard.log` line that holds the tool name and the decision but not the path or command text.

**Validates: Requirements 12.6, 12.12, 15.4, 15.5**

### Property 18: A command that names the store is denied at once

For any shell or write tool input whose string values, at any depth, embed a store path in any spelling covered by Property 12 inside arbitrary surrounding text, the Guard exits 2 with `key_store_off_limits`.

**Validates: Requirements 15.1, 15.2, 15.3, 15.9**

### Property 19: Calls that do not name the store keep their decision

For any shell, write or sensitive call whose input does not name the store, the Guard's exit code, deny code and Relay calls equal those of the same call against a Key_File_V1 store and of the Guard before this feature, whether the key file is V1 or a migrated V2 with the same DID.

**Validates: Requirements 15.6, 16.1, 16.5, 16.6**

### Property 20: The hook checker enforces the new rules

For any agent spec with an `allowedTools` list and any Crew hooks file, the checker reports a violation if and only if the list holds `fs_read`, `grep` or `glob`, or the hooks file lacks a `--check-paths=<tool>` hook for a protected tool with a matching matcher.

**Validates: Requirements 11.4, 11.5, 17.9**

### Property 21: Store_In_Workspace is a pure containment test

For any generated store path, optional Crew workspace and optional Workspace_Root, `storeInWorkspace` is true if and only if the store equals or lies under a present root, and an absent root never makes it true.

**Validates: Requirements 19.1, 19.2, 19.4, 19.5, 19.7**

## Error Handling

| Failure | Behavior |
|---|---|
| `whoami`, `icacls` or name lookup fails or times out (15 s) | `init`/`protect` print one warning naming the step and the remedy, continue; `status` shows `protection: weak`. No Guard impact. |
| ACL verification fails (extra principal, inherited entry) | Same warning; status `weak`. |
| DPAPI fails in `init` | No key file written, fixed message with the code, exit 1. |
| DPAPI round trip fails in `protect` | V1 content restored from memory, exit 1, no plaintext backup. |
| V2 read fails in the Guard (DPAPI error, timeout, DID mismatch, non-Windows) | Exit 2, `key_store_unreadable`. Total Guard time stays within the 290 s budget because the DPAPI step is capped at 20 s. |
| Path check cannot determine or resolve the store | Exit 2 (except the `grep` case that needs no store). |
| Candidate resolution error other than `ENOENT`/`ENOTDIR` | Candidate counts as inside; denied. |
| More than 64 candidates, or 450 ms budget exceeded | Exit 2 (`key_store_off_limits` or `internal_timeout`). |
| Mention check cannot determine the store | Continue with the existing approval flow, which already fails closed. |
| `SystemRoot` unset or no runner on Windows | Treated as a failed runner. |
| Non-ASCII account names | The ACL verifier compares ASCII-reduced names; a different account whose name reduces to the same ASCII text would pass. Documented as a limit. |

Residual risk, stated in `docs/threat-model.md`: ACL and DPAPI do not stop malware that runs as the same Windows user; obfuscated or computed paths in `execute_bash` stay covered only by the Owner approval flow; `grep` has no path field, so a store inside the Crew workspace or the Workspace_Root stays reachable (hence the Store_In_Workspace warning); the bypass of a tool in `allowedTools` was not tested live, so the spec lists none of the three file tools.

## Testing Strategy

Property-based testing applies: the new logic is pure (key file format, ACL command and verdict, path normalization, glob reach, tool identification, protection level) or has an injected seam (runner, DPAPI, Fs). The real ACL, DPAPI and inheritance effects are integration concerns and are covered by the opt-in smoke test instead.

**Libraries and conventions.** Vitest and fast-check (already devDependencies); no new dependency, no `npx`. Tests sit next to the code; files that use fast-check are named `*.property.test.ts` (enforced by `repo.architecture.test.ts`). Run with `pnpm --filter @trick-or-trust/guard test --run` and `pnpm --filter @trick-or-trust/guard typecheck`.

**Property tests.** Each of Properties 1 to 21 is one fast-check test with at least 100 runs, tagged with a comment `Feature: agent-key-store-protection, Property N: <title>`. Suggested files: `core/key-file.property.test.ts` (1, 2), `core/acl.property.test.ts` (3 to 6, 21), `dpapi.property.test.ts` (7, 8), `agent-cli/protect.property.test.ts` (9, 11), `key-store.guard.property.test.ts` (10, 19), `core/store-path.property.test.ts` (12, 13, 15), `store-guard.property.test.ts` (12, 14), `path-check.property.test.ts` (16, 17), `mention-check.property.test.ts` (17, 18), `hooks-check/store-protection.property.test.ts` (20). Generators for Windows path spellings use the in-memory `createMemoryFs({ platform: 'win32' })` with symlinks and a fake `realpathNative`; the DPAPI fake is reversible and records calls.

**Unit tests.** Specific examples: icacls sample outputs with `BUILTIN\Administradores`, an inherited entry, an extra user and a missing SYSTEM; the live-observed `fs_read` input (`path`, `offset`, `limit`) for both `fs_read` and "Read File"; `grep` with `query` and `explanation` under "Grep Search"; init order (directory, ACL, key); ACL timeout; `protect` on a missing or garbage key; `init` leaving V1 untouched; shell call not naming the store reaching the existing flow; store inside Crew workspace, inside Workspace_Root, equal to each, and outside both; catalog entry length at most 160 characters (extend `messages.catalog.test.ts`); existing tests that assert three Crew hooks or the old `win32Warning` are updated.

**Smoke and documentation tests.** `TTT_WINDOWS_SMOKE=1` on Windows only (skipped otherwise): apply and read back the ACL on a temp folder, create each file kind and check the inherited ACL, protect and unprotect a test key with the real runner and measure both calls. `docs.test.ts` checks that the README, `threat-model.md` (Live_Verification_Record facts), `local-e2e.md` and `kiro-usage.md` contain the required statements. The architecture test confirms `core/` stays free of `node:*`, no dependency was added, and `apps/relay`, `apps/wallet` and `packages/seal` are untouched.

**Alternatives to PBT.** Hook and spec JSON files and the documentation are static content, so they use schema-style checks and example tests rather than properties; the live Crew behavior is recorded once in the Live_Verification_Record.
