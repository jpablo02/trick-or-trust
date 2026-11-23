# Requirements Document

## Introduction

A developer or judge who sets up Trick or Trust locally must be able to check the whole system without guessing and without any secret being printed. Real end-to-end runs showed several setup mistakes that took long to find: a Wallet `VITE_REGISTRY_DID` that did not match the Registry key, a Relay origin missing from the Wallet's allowed hosts, a `guard.env` with a stale chat id, Kiro Crew rewriting `hooks.json` from memory on exit, and a Brave browser with no platform passkeys.

This feature adds:

1. A root command `pnpm ttt-doctor`, implemented in the new private workspace package `tools/doctor`, that checks tools, build output, the Registry, Wallet and Relay settings, `guard.env`, the agent key store, the Kiro Crew hooks, optionally the running services, and shows the last Guard decisions.
2. A one-line confirmation on stderr when the Guard allows an action the Owner approved (H10).
3. A clearer Wallet message on browsers without platform passkeys (H16).
4. Updates to `docs/local-e2e.md`, the READMEs and `docs/kiro-usage.md`.

This feature changes no security check and no security decision. The Doctor only reads. It adds no cryptographic code and no third-party runtime package; the Doctor_Package depends at run time only on the workspace packages `@trick-or-trust/seal` and `@trick-or-trust/guard`. Existing code is reused where it already exists: the `ttt-agent status` logic in `packages/guard/src/agent-cli/status.ts`, the Crew hooks validator in `packages/guard/src/hooks-check/validate.ts` (`CREW_MATCHERS`, `CREW_COMMAND_REGEX`), the Guard environment file parser in `packages/guard/src/config/env-file.ts`, and the log path resolution in `packages/guard/src/log.ts`.

## Glossary

- **Doctor**: The root command `pnpm ttt-doctor`, implemented in the Doctor_Package, run from the repository root. The name `ttt-doctor` is used everywhere because `pnpm doctor` is a built-in pnpm command.
- **Doctor_Package**: The private pnpm workspace package `tools/doctor`. It is plain Node code. It lists `@trick-or-trust/seal` and `@trick-or-trust/guard` (both `workspace:*`) under `dependencies` because it imports them at run time, uses no third-party runtime package, and has Vitest and `fast-check` as dev dependencies, like the other packages.
- **Telegram_Token_Format**: The format of a Telegram bot token: the regular expression `\d{8,10}:[A-Za-z0-9_-]{35}` matched against the whole value.
- **Secret_Literal**: A string literal in a source file that matches the format of a P-256 private JWK, a GitHub client secret or a Telegram bot token.
- **Check**: One diagnostic performed by the Doctor. Each Check has an identifier, a severity, a status and a Fix_Line.
- **Required_Check**: A Check whose failure makes the Doctor exit with a non-zero code.
- **Warning_Check**: A Check whose failure is reported as `WARN` and does not change the exit code.
- **Online_Check**: A Check that contacts a running service. Online_Checks run only with `pnpm ttt-doctor --online`.
- **Status_Line**: The single output line of a Check: a status (`OK`, `FAIL`, `WARN` or `SKIP`), the Check name and a short detail.
- **Fix_Line**: A single line, printed under a failed Check, that tells the user what to do next.
- **Secret_Value**: Any of: the Registry private key (`REGISTRY_KEY`), `GITHUB_CLIENT_SECRET`, `TTT_TELEGRAM_BOT_TOKEN`, the agent private key, a credential or SD-JWT, and any value that a Check read from an env file and that is not a public origin, a public DID or a numeric id.
- **Safe_Detail**: The only kind of detail the Doctor may print about a Secret_Value: the word `OK`, a length, a format name, or a fixed message.
- **Registry_Env**: The file `apps/registry/.env`.
- **Wallet_Env**: The file `apps/wallet/.env.local`.
- **Relay_Env**: The file `apps/relay/.env`.
- **Guard_Env_File**: The `guard.env` file that holds the Guard settings, read by `packages/guard/src/config/sources.ts`. Default location: `~/.trick-or-trust/guard.env`.
- **Registry_Did**: The `did:jwk` derived from the public part of `REGISTRY_KEY`.
- **Wallet_Origin**: The origin of the Wallet dev server, `http://localhost:5173` by default.
- **Relay_Origin**: The origin of the Relay, `http://localhost:8788` by default.
- **Agent_Store**: The agent key store directory (`TTT_AGENT_STORE`, default `~/.trick-or-trust/agent`).
- **Protection_Level**: One of `strong`, `weak` or `mode-only`, as reported by `ttt-agent status` through `protectionLevel` in `packages/guard/src/core/acl.ts`.
- **Crew_Hooks_File**: The file `~/.kiro/crew/hooks.json`.
- **Guard_Hook_Set**: The six Guard hooks in the Crew_Hooks_File: matchers `execute_bash`, `fs_write` and `*trick-or-trust*`, each with `--assume-sensitive`; and matchers `fs_read`, `grep` and `glob`, each with `--check-paths=<matcher>`.
- **This_Checkout**: The repository directory that contains the Doctor script being run.
- **Guard_Log**: The `guard.log` file resolved by `resolveLogPath` (`TTT_GUARD_LOG`, else `<Agent_Store>/guard.log`).
- **Guard**: The `ttt-guard` hook program in `packages/guard`.
- **Wallet**: The PWA in `apps/wallet`.
- **Owner**: The human who approves actions in the Wallet.
- **Local_E2E_Guide**: The file `docs/local-e2e.md`.
- **Crew_Gateway_Log**: The file `~/.kiro/crew/gateway.log`. Each line starts with a local time of day without a date (`HH:MM:SS`), then a level, a logger name and the text `[PID <n>]:` followed by a message.
- **Gateway_Pid**: The number `n` of the last `[PID n]` marker found in the Crew_Gateway_Log.
- **Gateway_Start**: The local time of the first line in the Crew_Gateway_Log that carries the marker `[PID <Gateway_Pid>]`. Because the log lines carry no date, the Doctor places that time on the date of the Crew_Gateway_Log modification time, and on the previous day if that would be later than the modification time.
- **Crew_App_Path**: The directory path fragment `\Programs\KiroCrew\`, under which the Kiro Crew desktop app is installed on Windows. The Kiro IDE is installed under `%LOCALAPPDATA%\Programs\Kiro` and is not a Crew process.
- **Report_Writer**: The part of the Doctor that formats and prints Status_Lines and Fix_Lines.

## Requirements

### Requirement 1: Command, output and exit code

**User Story:** As a developer, I want one command that reports every setup problem with a fix, so that I can set up the system without guessing.

#### Acceptance Criteria

1. THE Doctor SHALL be runnable with `pnpm ttt-doctor` and `pnpm ttt-doctor --online` from the repository root through a `ttt-doctor` script in the root `package.json` that runs the Doctor_Package, and THE root `package.json` SHALL define no script named `doctor`, because `pnpm doctor` is a built-in pnpm command.
2. THE Doctor_Package SHALL be a private workspace package at `tools/doctor` that runs on Node.js 22, SHALL import `@trick-or-trust/seal` and `@trick-or-trust/guard` at run time, SHALL list those two packages under `dependencies` with the version `workspace:*`, SHALL declare no other entry under `dependencies`, and SHALL declare Vitest and `fast-check` under `devDependencies` in the same way as the other workspace packages.
3. THE Doctor SHALL be read-only: THE Doctor SHALL NOT create, modify or delete any file, and SHALL NOT change any environment, git or Crew state.
4. WHEN a Check finishes, THE Report_Writer SHALL print exactly one Status_Line for that Check.
5. WHEN a Required_Check fails, THE Report_Writer SHALL print one Fix_Line directly under its Status_Line.
6. WHEN a Warning_Check fails, THE Report_Writer SHALL print a `WARN` Status_Line followed by one Fix_Line.
7. WHEN no Required_Check has status `FAIL`, THE Doctor SHALL exit with code 0.
8. IF at least one Required_Check has status `FAIL`, THEN THE Doctor SHALL exit with a non-zero code.
9. THE Doctor SHALL exit with code 0 if and only if no Required_Check has status `FAIL`; results with status `SKIP` or `WARN` SHALL NOT change the exit code in either direction.
10. IF a Check throws an unexpected error, THEN THE Doctor SHALL report that Check as `FAIL` with a fixed message that contains no exception text, and SHALL continue with the remaining Checks.
11. THE Doctor SHALL print a final summary line with the number of `OK`, `WARN` and `FAIL` results.
12. WHEN the Doctor is run without `--online`, THE Doctor SHALL print each Online_Check as `SKIP` with the Fix_Line `Run "pnpm ttt-doctor --online" with the services started.`
13. IF the Doctor is given an unknown option, THEN THE Doctor SHALL print a usage line and exit with a non-zero code.
14. THE Doctor SHALL accept the option `--online` when it is started through `pnpm ttt-doctor --online`, so that pnpm passes `--online` unchanged to the Doctor_Package script.
15. WHEN the feature is verified, THE verification step SHALL run `pnpm ttt-doctor --online` from the repository root and SHALL confirm that no Online_Check is printed as `SKIP` with the `--online` Fix_Line, which shows that `--online` reached the script through pnpm. This verification step is a manual or release check and is not part of the unit tests, which never use the network.

### Requirement 2: No secret is ever printed

**User Story:** As a developer who shares screenshots and logs, I want the Doctor to never show a secret, so that running it is always safe.

#### Acceptance Criteria

1. THE Report_Writer SHALL print only Safe_Detail for every Secret_Value.
2. FOR ALL generated Secret_Values placed in any input the Doctor reads (Registry_Env, Wallet_Env, Relay_Env, Guard_Env_File, `.env.example`, tracked files, `hooks.json`, Agent_Store, Guard_Log), THE complete Doctor output (stdout and stderr) SHALL NOT contain the Secret_Value or any substring of it of 8 or more characters (secret-leak property).
3. THE Doctor SHALL NOT pass a Secret_Value on any command line, in any URL query, or in any child process argument.
4. WHEN an Online_Check needs `TTT_TELEGRAM_BOT_TOKEN`, THE Doctor SHALL read the token from the Guard_Env_File in memory and send it only inside the HTTPS request URL to the Telegram API host, and SHALL NOT include the token in any printed line, error message or exception text.
5. IF a network or parse error message contains a Secret_Value, THEN THE Report_Writer SHALL replace the whole detail with a fixed message.
6. WHEN the Doctor compares two values that include a Secret_Value or a key-derived value, THE Doctor SHALL print only `OK` or a fixed mismatch message, and SHALL NOT print either value.
7. WHEN the Doctor reports that a Guard_Log entry was read, THE Doctor SHALL print only the time, the decision and the short tool name, and SHALL NOT print `tool_input`, `challengeId` or `reason`.

### Requirement 3: Tools and build output

**User Story:** As a developer, I want to know first whether my tools and build are in place, so that later failures are not caused by a missing build.

#### Acceptance Criteria

1. THE Doctor SHALL run a Required_Check that passes WHEN the running Node.js major version is 22 or higher.
2. IF the Node.js major version is lower than 22, THEN THE Doctor SHALL print the Fix_Line `Install Node.js 22 LTS or newer.`
3. THE Doctor SHALL run a Required_Check that passes WHEN `pnpm --version` runs successfully.
4. THE Doctor SHALL run a Required_Check for each of these files and pass WHEN the file exists: `packages/guard/dist/bin/guard.js`, `packages/guard/dist/bin/agent.js`, a built entry file of `apps/registry`, and a built entry file of `apps/relay`.
5. IF a build output file is missing, THEN THE Doctor SHALL print the Fix_Line `Run "pnpm build".`

### Requirement 4: Registry settings (`apps/registry/.env`)

**User Story:** As a developer, I want the Registry settings validated, so that the Registry starts and the Wallet can talk to it.

#### Acceptance Criteria

1. THE Doctor SHALL run a Required_Check that passes WHEN the Registry_Env file exists.
2. THE Doctor SHALL run a Required_Check that passes WHEN git reports the Registry_Env file as ignored (`git check-ignore`).
3. THE Doctor SHALL run a Required_Check that passes WHEN `REGISTRY_KEY` parses as JSON and is a P-256 private JWK (`kty` `EC`, `crv` `P-256`, with `x`, `y` and `d` present).
4. WHEN the `REGISTRY_KEY` Check reports a result, THE Report_Writer SHALL print only `OK` or a fixed format message.
5. THE Doctor SHALL run a Required_Check that passes WHEN `GITHUB_CLIENT_ID` is present and has the format of a GitHub OAuth app client id.
6. THE Doctor SHALL run a Required_Check that passes WHEN `GITHUB_CLIENT_SECRET` is present and has the expected GitHub client secret format, and SHALL print only its length on success.
7. THE Doctor SHALL run a Required_Check that passes WHEN `PUBLIC_BASE_URL` is a valid `http` or `https` origin with no trailing slash and no path.
8. THE Doctor SHALL run a Required_Check that passes WHEN the list `REGISTRY_ALLOWED_ORIGINS` contains the Wallet_Origin.
9. IF a Registry Check fails, THEN THE Doctor SHALL print a Fix_Line that names the variable and the step that sets it, such as `Run "node scripts/gen-registry-key.mjs" and paste the key line into apps/registry/.env.`

### Requirement 5: Wallet settings (`apps/wallet/.env.local`)

**User Story:** As a developer, I want the Wallet settings compared with the Registry settings, so that a wrong issuer DID is found before the Wallet rejects a credential.

#### Acceptance Criteria

1. THE Doctor SHALL run a Required_Check that passes WHEN the Wallet_Env file exists.
2. THE Doctor SHALL run a Required_Check that passes WHEN git reports the Wallet_Env file as ignored.
3. THE Doctor SHALL derive the Registry_Did from the public part of `REGISTRY_KEY` using the same `did:jwk` encoding as `jwkToDid` in `@trick-or-trust/seal`, and SHALL NOT print the key, the DID or any part of either.
4. THE Doctor SHALL run a Required_Check that passes WHEN `VITE_REGISTRY_DID` equals the derived Registry_Did.
5. IF `VITE_REGISTRY_DID` differs from the derived Registry_Did, THEN THE Doctor SHALL print the fixed message `VITE_REGISTRY_DID does not match REGISTRY_KEY` and the Fix_Line `Copy the DID printed by gen-registry-key.mjs into apps/wallet/.env.local and restart the Wallet dev server.`
6. FOR ALL P-256 public keys, THE derived Registry_Did SHALL equal the `did:jwk` produced by `jwkToDid` for that key, and a `VITE_REGISTRY_DID` that differs in any one character SHALL produce a `FAIL` (DID comparison property).
7. THE Doctor SHALL run a Required_Check that passes WHEN `VITE_REGISTRY_ORIGIN` equals the origin of `PUBLIC_BASE_URL`.
8. THE Doctor SHALL run a Required_Check that passes WHEN the list `VITE_DEMO_HOSTS` contains the Relay_Origin.
9. IF the Registry key cannot be read, THEN THE Doctor SHALL report the DID comparison Check as `FAIL` with the Fix_Line `Fix REGISTRY_KEY first.`

### Requirement 6: Relay settings and secrets in unignored files

**User Story:** As a developer, I want the Relay origin list checked and a warning if a real secret sits in a file that git would publish, so that I do not leak it.

#### Acceptance Criteria

1. THE Doctor SHALL run a Required_Check that passes WHEN the list `RELAY_ALLOWED_ORIGINS` in the Relay_Env file contains the Wallet_Origin.
2. IF the Relay_Env file does not exist, THEN THE Doctor SHALL report that Check as `FAIL` with the Fix_Line `Copy apps/relay/.env.example to apps/relay/.env.`
3. THE Doctor SHALL list files with `git ls-files --cached --others --exclude-standard` and SHALL scan those files for strings that match the formats of a P-256 private JWK, a GitHub client secret and a Telegram bot token (Telegram_Token_Format).
4. THE Doctor SHALL run a Warning_Check that fails WHEN a scanned file contains such a string, including `.env.example` files.
5. WHEN the secret scan reports a finding, THE Report_Writer SHALL print only the file path and the secret kind, and SHALL NOT print the matched string or its line.
6. THE Doctor SHALL skip files larger than 1 MiB and files that are not valid UTF-8 text during the secret scan.
7. IF `git` is not available or the directory is not a git work tree, THEN THE Doctor SHALL report the secret scan as `WARN` with a fixed message.
8. WHEN the secret scan runs on the files of This_Checkout, THE Doctor SHALL report no finding for any `*.test.ts` file of the repository, including `*.property.test.ts` files.
9. THE tests of the Doctor_Package SHALL build every secret-shaped value they need at run time, and THE Doctor_Package source files (including its tests and fixtures) SHALL contain no Secret_Literal.
10. THE Doctor_Package SHALL include a guard test that scans every source file under `tools/doctor` and fails WHEN the file contains a Secret_Literal.
11. FOR ALL generated secret-shaped values built at run time and written to a temporary `*.test.ts` file by a test, THE secret scan SHALL report no finding for that file, and FOR ALL such values written to a file with any other name, THE secret scan SHALL report a finding for that file (scan-scope property).

### Requirement 7: Guard settings (`guard.env`)

**User Story:** As a developer, I want `guard.env` validated, so that the Guard can reach the Relay, the Wallet and Telegram.

#### Acceptance Criteria

1. THE Doctor SHALL resolve the Guard_Env_File path in the same way as `loadEnvSources` (`TTT_GUARD_ENV_FILE`, else `~/.trick-or-trust/guard.env`).
2. THE Doctor SHALL run a Required_Check that passes WHEN the Guard_Env_File exists and is parseable by the same rules as `parseEnvFile`.
3. THE Doctor SHALL run a Required_Check that passes WHEN the Guard_Env_File is located outside every git work tree.
4. THE Doctor SHALL run a Required_Check that passes WHEN `TTT_RELAY_ORIGIN` is a valid `http` or `https` origin.
5. THE Doctor SHALL run a Required_Check that passes WHEN `TTT_WALLET_URL` is a valid `http` or `https` URL.
6. THE Doctor SHALL run a Required_Check that passes WHEN `TTT_TELEGRAM_BOT_TOKEN` matches the Telegram_Token_Format (`\d{8,10}:[A-Za-z0-9_-]{35}`), and SHALL print only `OK` or a fixed format message.
7. THE Doctor SHALL run a Required_Check that passes WHEN `TTT_TELEGRAM_CHAT_ID` is a numeric id, optionally with a leading minus sign.
8. THE Doctor SHALL run a Required_Check that passes WHEN `TTT_WORKSPACE_ROOT` names an existing directory that differs from the example value in the documentation.
9. WHILE `TTT_RELAY_ORIGIN` starts with `http://localhost` or `http://127.0.0.1`, THE Doctor SHALL run a Required_Check that passes WHEN `TTT_GUARD_DEV` equals `1`.
10. IF a Guard_Env_File Check fails, THEN THE Doctor SHALL print a Fix_Line that names the variable and points to the Local_E2E_Guide section that sets it.

### Requirement 8: Agent key store

**User Story:** As a developer, I want the agent key protection and binding status in the same report, so that I do not need to run a second command.

#### Acceptance Criteria

1. THE Doctor SHALL obtain the Protection_Level and the binding status by reusing the logic of `runStatus` in `packages/guard/src/agent-cli/status.ts`, and SHALL NOT duplicate the binding verification or the ACL logic.
2. THE Doctor SHALL run a Required_Check that passes WHEN the agent key file in the Agent_Store can be read.
3. THE Doctor SHALL print the Protection_Level as `strong`, `weak` or `mode-only`.
4. WHERE the Protection_Level is `weak` or `mode-only`, THE Doctor SHALL report a Warning_Check with the Fix_Line `Run "ttt-agent protect".`
5. THE Doctor SHALL run a Required_Check that passes WHEN `ttt-agent status` logic reports the binding as valid, and SHALL print the binding expiry date.
6. IF the binding is missing, expired, revoked or unverifiable, THEN THE Doctor SHALL report the binding Check as `FAIL` with the Fix_Line `Run "ttt-agent bind".`
7. THE Doctor SHALL NOT print the agent private key, the binding credential or any SD-JWT.
8. IF the Doctor runs on a platform other than Windows, THEN THE Doctor SHALL report the Protection_Level the same way `ttt-agent status` does on that platform.

### Requirement 9: Kiro Crew hooks

**User Story:** As a developer, I want the Crew hooks verified against this checkout, so that the agent cannot run a sensitive tool without the Guard.

#### Acceptance Criteria

1. THE Doctor SHALL read the Crew_Hooks_File and SHALL run a Required_Check that passes WHEN the file exists and is valid JSON.
2. THE Doctor SHALL run a Required_Check that passes WHEN the Crew_Hooks_File contains exactly one hook for each of the six matchers in the Guard_Hook_Set.
3. IF a matcher in the Guard_Hook_Set has no hook, THEN THE Doctor SHALL report that matcher as `FAIL` with its name.
4. IF a matcher appears in more than one hook, THEN THE Doctor SHALL report the matcher as `FAIL` as a duplicate.
5. IF the Crew_Hooks_File contains a hook that targets the Guard (`guard.js` or `ttt-guard` in its command) for a matcher outside the Guard_Hook_Set, THEN THE Doctor SHALL report a `FAIL` that names the extra matcher.
6. THE Doctor SHALL run a Required_Check that passes WHEN each Guard hook has `enabled` set to true.
7. THE Doctor SHALL run a Required_Check that passes WHEN the commands of `execute_bash`, `fs_write` and `*trick-or-trust*` end with `--assume-sensitive`, and the commands of `fs_read`, `grep` and `glob` end with `--check-paths=` followed by the same matcher name.
8. THE Doctor SHALL run a Required_Check that passes WHEN each Guard hook command points to a `guard.js` file that exists and is the `packages/guard/dist/bin/guard.js` of This_Checkout.
9. IF a Guard hook points to a `guard.js` of another checkout or to a missing file, THEN THE Doctor SHALL report `FAIL` and print the Fix_Line that points to the `GUARD_ROOT` step in the Local_E2E_Guide.
10. THE Doctor SHALL implement the hooks validator as a pure function from the parsed JSON, This_Checkout path and platform to a list of findings, and SHALL reuse `CREW_MATCHERS` and `CREW_COMMAND_REGEX` from `packages/guard/src/hooks-check/validate.ts` where they apply.
11. THE Doctor SHALL detect the Crew gateway without matching any process name: THE Doctor SHALL read the Crew_Gateway_Log, take the Gateway_Pid from the last line that contains a `[PID <n>]` marker, and take the Gateway_Start from the first line that carries that same marker.
12. WHILE the process with the Gateway_Pid is alive and the Crew_Hooks_File modification time is later than the Gateway_Start, THE Doctor SHALL report a Warning_Check as `WARN` with the text `Crew may still use old hooks: quit it from the tray and start it again`.
13. WHILE the process with the Gateway_Pid is alive and the Crew_Hooks_File modification time is not later than the Gateway_Start, THE Doctor SHALL report the stale-hooks Warning_Check as `OK`.
14. WHERE the Gateway_Pid or the Gateway_Start cannot be determined, THE Doctor SHALL use a secondary signal: a live process whose executable path contains the Crew_App_Path, and in that case the Doctor SHALL compare the Crew_Hooks_File modification time with the start time of that process.
15. THE Doctor SHALL NOT treat a process as a Crew process because of its name; in particular a Kiro IDE process named `Kiro` whose executable path is under `%LOCALAPPDATA%\Programs\Kiro` and does not contain the Crew_App_Path SHALL NOT match.
16. IF the Crew_Gateway_Log does not exist, has no `[PID <n>]` marker, has a Gateway_Start that cannot be parsed, names a process that is not alive, or no live process matches the Crew_App_Path, THEN THE Doctor SHALL report the stale-hooks Warning_Check as `SKIP` with a fixed message, and SHALL NOT fail or change the exit code.
17. THE Doctor SHALL print no message text of the Crew_Gateway_Log, only the result of the stale-hooks Warning_Check, and SHALL NOT copy any other content of that file to its output.
18. FOR ALL hook sets generated with missing, extra, disabled or duplicated hooks, THE hooks validator SHALL report at least one `FAIL`, and FOR ALL hook sets that equal the Guard_Hook_Set with correct commands, THE hooks validator SHALL report no `FAIL`.

### Requirement 10: Running services (`--online`)

**User Story:** As a developer, I want to check that the running services agree with each other, so that I find a wrong DID or a CORS problem before the browser does.

#### Acceptance Criteria

1. WHERE the option `--online` is given, THE Doctor SHALL run the Online_Checks of this requirement.
2. WHERE `--online` is given, THE Doctor SHALL run a Required_Check that passes WHEN `GET /registry-key` on the Registry origin answers with success.
3. WHERE `--online` is given, THE Doctor SHALL run a Required_Check that passes WHEN the DID in the `/registry-key` answer equals `VITE_REGISTRY_DID`, and SHALL print only `OK` or a fixed mismatch message.
4. WHERE `--online` is given, THE Doctor SHALL run a Required_Check that passes WHEN the Relay answers a request with `Origin` set to the Wallet_Origin and the response allows that origin in `Access-Control-Allow-Origin`.
5. WHERE `--online` is given, THE Doctor SHALL run a Required_Check that passes WHEN the Wallet dev server answers on port 5173.
6. WHERE `--online` is given, THE Doctor SHALL run a Required_Check that passes WHEN the Telegram `getMe` call for the bot token from the Guard_Env_File answers with success.
7. THE Doctor SHALL apply a timeout of 5 seconds to each Online_Check and SHALL report a timeout as `FAIL` with a fixed message and the Fix_Line that names the service to start.
8. IF a service answers with an error status, THEN THE Doctor SHALL print the status code only, and SHALL NOT print the response body.
9. THE Doctor SHALL send only `GET` requests, SHALL NOT create challenges, credentials or bindings, and SHALL NOT call any LLM API.
10. IF an offline prerequisite Check for an Online_Check failed (for example an unreadable `REGISTRY_KEY`), THEN THE Doctor SHALL still run the Online_Check where possible and SHALL report an unreachable prerequisite as `FAIL` with a fixed message.

### Requirement 11: Last Guard decisions

**User Story:** As a developer, I want to see the last Guard decisions, so that I can confirm that the hooks really ran.

#### Acceptance Criteria

1. THE Doctor SHALL read the Guard_Log at the path resolved in the same way as `resolveLogPath`.
2. THE Doctor SHALL print the last 3 well-formed lines of the Guard_Log, each as the local time, the decision (`allow` or `deny`) and the short tool name.
3. THE Doctor SHALL cut the printed tool name to 40 characters.
4. IF the Guard_Log does not exist or has no well-formed line, THEN THE Doctor SHALL print a `WARN` line with the Fix_Line `Run an action in Crew and check again.`
5. IF a Guard_Log line is not valid JSON, THEN THE Doctor SHALL ignore that line.
6. THE Doctor SHALL read at most the last 64 KiB of the Guard_Log.
7. THE Doctor SHALL treat this section as a Warning_Check, so that an empty log never changes the exit code.

### Requirement 12: Guard confirmation on an approved action (H10)

**User Story:** As an Owner, I want a short line when my approval was accepted, so that I know the agent may continue.

#### Acceptance Criteria

1. WHEN the Guard allows an action after the Owner approved it in the Wallet, THE Guard SHALL write the single line `Approved in your Wallet. Go ahead.` to stderr.
2. WHEN the Guard writes the approval line, THE Guard SHALL keep the exit code 0 and SHALL write nothing to stdout.
3. WHEN the Guard allows a call that is not sensitive, or allows a path check (`--check-paths`), THE Guard SHALL write nothing to stdout and stderr, as before.
4. IF the Guard denies an action, THEN THE Guard SHALL NOT write the approval line.
5. THE Guard SHALL write the approval line only after the decision entry was appended to the Guard_Log, so that a `log_unavailable` denial never prints it.
6. THE change SHALL leave unchanged every verification, limit check, nonce check, expiry check, revocation check and deny code of the Guard.
7. FOR ALL generated tool calls and Relay answers, THE Guard exit code and stdout SHALL equal the values of the Guard before this change (exit-code and stdout invariance property).

### Requirement 13: Wallet message without platform passkeys (H16)

**User Story:** As a user of Brave, I want to be told which browser works, so that I do not get stuck at setup.

#### Acceptance Criteria

1. IF the Wallet finds no WebAuthn platform authenticator, THEN THE Wallet SHALL show the current message `This browser has no WebAuthn passkey support with a built-in (platform) authenticator.` followed by the sentence `Try Microsoft Edge or Google Chrome.`
2. THE Wallet SHALL keep the text of the other missing-capability messages in `apps/wallet/src/key-protection.ts` unchanged.
3. THE change SHALL leave the platform check logic, and therefore which browsers are accepted or refused, unchanged.
4. THE Wallet SHALL keep the message in English.

### Requirement 14: Local end-to-end guide

**User Story:** As a judge, I want a guide that starts with the Doctor and explains the three DIDs, so that I can follow it step by step.

#### Acceptance Criteria

1. THE Local_E2E_Guide SHALL start with an instruction to run `pnpm ttt-doctor`.
2. THE Local_E2E_Guide SHALL tell the reader to run `pnpm ttt-doctor` again after each numbered setup step.
3. THE Local_E2E_Guide SHALL contain a table of the three DIDs (Owner DID, Agent DID, Registry issuer DID) with, for each, what it identifies, which command or screen shows it, and where to copy it.
4. THE Local_E2E_Guide SHALL state that on Microsoft Edge the first use asks the user to create a Microsoft Password Manager PIN and a second passkey confirmation (PRF).
5. THE Local_E2E_Guide SHALL tell the reader to send the Telegram bot a new message before reading the chat id.
6. THE Local_E2E_Guide SHALL give a command that reads `TTT_TELEGRAM_BOT_TOKEN` from the Guard_Env_File and asks the Telegram `getUpdates` call, so that the user never types the token.
7. THE Local_E2E_Guide SHALL NOT contain a command line that includes a literal bot token.
8. THE Local_E2E_Guide SHALL mention that the Crew must be quit from the tray and started again after a `hooks.json` change.

### Requirement 15: Tests

**User Story:** As a maintainer, I want the Doctor's guarantees expressed as tests, so that a later change cannot print a secret or hide a failure.

#### Acceptance Criteria

1. THE Doctor tests SHALL use Vitest, SHALL live next to the code in `tools/doctor`, and SHALL name property tests `*.property.test.ts`.
2. THE Doctor tests SHALL run through the `test` script of the Doctor_Package with `pnpm --filter <package name> test`, and SHALL NOT use `npx`.
3. THE Doctor tests SHALL include a property test for the secret-leak property of Requirement 2.2, using `fast-check` generators for each Secret_Value kind and for each Check.
4. THE Doctor tests SHALL include a property test that the exit code is 0 if and only if no Required_Check has status `FAIL`, for generated lists of Check results that include `OK`, `FAIL`, `WARN` and `SKIP` statuses for both Required_Checks and Warning_Checks.
5. THE Doctor tests SHALL include a property test for the DID comparison of Requirement 5.6.
6. THE Doctor tests SHALL include tests of the hooks validator for a correct set, and for generated sets with missing, extra, disabled and duplicated hooks, and with a `guard.js` path of another checkout.
7. THE Doctor tests SHALL include unit tests with fixed examples for the format validators of Registry, Wallet, Relay and Guard settings, and for the last-3-decisions reader.
8. THE Doctor tests SHALL run all Checks against injected file system, process, git and network adapters, so that no test touches the real home directory, the real Crew files or the network.
9. THE Guard tests SHALL include a test for the approval line of Requirement 12, and a test that no line is written for a denied or a non-sensitive call.
10. THE Wallet tests SHALL include a test for the added sentence of Requirement 13.
11. THE Doctor tests SHALL include the guard test of Requirement 6.10 and the scan-scope property of Requirement 6.11.
12. THE Doctor tests SHALL include unit tests, with fixed Crew_Gateway_Log examples that contain no real secret, for the Gateway_Pid and Gateway_Start parsing (including a midnight rollover and a log with several PIDs), for the stale-hooks result in each case of Requirement 9.12 to 9.16, and for the rule that a process named `Kiro` outside the Crew_App_Path does not match.
13. THE Doctor tests SHALL include a unit test that the root `package.json` defines the script `ttt-doctor` and no script named `doctor`, and that the Doctor_Package lists `@trick-or-trust/seal` and `@trick-or-trust/guard` as `workspace:*` under `dependencies` and no other dependency.

### Requirement 16: Documentation and unchanged security behavior

**User Story:** As a reviewer, I want the docs updated and a clear statement that security behavior did not change, so that I can trust the change.

#### Acceptance Criteria

1. THE root `README.md` SHALL describe `pnpm ttt-doctor` and `pnpm ttt-doctor --online` with one example of the output, and SHALL state that `pnpm doctor` is a built-in pnpm command that is unrelated.
2. THE READMEs of `packages/guard` and `apps/wallet` SHALL describe the approval line and the new passkey message.
3. THE file `docs/kiro-usage.md` SHALL describe how this feature used Kiro specs, property-based tests and hooks.
4. THE feature SHALL NOT change any existing security check or decision in `packages/seal`, `packages/guard`, `apps/registry`, `apps/relay`, `apps/wallet` or `apps/gatekeeper`, including signature, binding, mandate, nonce, expiry, revocation and path checks.
5. THE existing test suites of every package SHALL pass without changed expectations, other than the added tests of this feature and the message text of Requirement 13.1.
6. IF a verification cannot complete, THEN THE system SHALL continue to deny the action (fail closed), as before this feature.
