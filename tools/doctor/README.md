# ttt-doctor

A read-only diagnostic for a local Trick or Trust setup. It checks your tools, build output, settings files, agent key, Kiro Crew hooks and (optionally) the running services. It prints one line per Check and one fix line when something is wrong.

Run it from the repository root:

```
pnpm build
pnpm ttt-doctor
pnpm ttt-doctor --online
```

`pnpm doctor` is a built-in pnpm command that runs pnpm's own checks and is unrelated to this tool. Use `ttt-doctor`.

## Output

```
OK    node            Node.js 22 or newer
FAIL  wallet.did      VITE_REGISTRY_DID does not match REGISTRY_KEY
      fix: Copy the DID printed by gen-registry-key.mjs into apps/wallet/.env.local and restart the Wallet dev server.
SKIP  online.wallet   Not checked
      fix: Run "pnpm ttt-doctor --online" with the services started.
Summary: 21 OK, 2 WARN, 1 FAIL
```

Statuses are `OK`, `FAIL`, `WARN` and `SKIP`. A required Check that fails prints `FAIL`. A warning Check that fails prints `WARN`.

## Checks

Checks run in this order. "Required" Checks can fail the run. "Warning" Checks never change the exit code.

| Group | Check ids | Kind |
|---|---|---|
| Tools | `node.version`, `pnpm.version` | required |
| Build output | `build.guard-guard`, `build.guard-agent`, `build.registry`, `build.relay` | required |
| Registry (`apps/registry/.env`) | `registry.env-exists`, `registry.env-ignored`, `registry.key`, `registry.github-id`, `registry.github-secret`, `registry.base-url`, `registry.origins` | required |
| Wallet (`apps/wallet/.env.local`) | `wallet.env-exists`, `wallet.env-ignored`, `wallet.did`, `wallet.registry-origin`, `wallet.demo-hosts` | required |
| Relay (`apps/relay/.env`) | `relay.origins` | required |
| Secrets in unignored files | `secrets.scan` | warning |
| Guard settings (`guard.env`) | `guardenv.file`, `guardenv.outside-git`, `guardenv.relay-origin`, `guardenv.wallet-url`, `guardenv.telegram-token`, `guardenv.telegram-chat`, `guardenv.workspace-root`, `guardenv.dev-flag` | required |
| Agent key store | `agent.key`, `agent.binding` | required |
| | `agent.protection`, `agent.binding.expiry` | warning |
| Kiro Crew hooks | `hooks.file`, `hooks.set`, `hooks.extra`, `hooks.enabled`, `hooks.flags`, `hooks.path` | required |
| | `hooks.stale` | warning |
| Agent payments (agent store, MCP settings) | `pay.key`, `pay.key.protection`, `pay.mandates`, `pay.ledger`, `pay.registered` | warning |
| | `pay.hooks.match`, `pay.hooks.intact` | required |
| Running services (`--online` only) | `online.registry-reachable`, `online.registry-did`, `online.relay-cors`, `online.wallet`, `online.telegram` | required |
| Last Guard decisions | `log.last-decisions` | warning |

Notes:

- `guardenv.dev-flag` applies only while `TTT_RELAY_ORIGIN` starts with `http://localhost` or `http://127.0.0.1`. Otherwise it is `SKIP`.
- The pay checks print counts and fixed texts only: never the address, a key, a credential or a path. `pay.key` and `pay.mandates` read `pay-key.json` and `mandates.json` in the agent store (`TTT_AGENT_STORE`, default `~/.trick-or-trust/agent`). `pay.registered` looks for a `ttt-pay` server that runs `ttt-pay.js` in `.kiro/settings/mcp.json` of the checkout or of your home folder. `pay.hooks.match` fails when a Guard matcher matches `@ttt-pay/pay_x402` (or the tool of any other server that runs the Pay_Server), and `pay.hooks.intact` fails when `packages/guard/hooks/crew-hooks.json` no longer holds the six shipped matchers or your hooks.json lacks one of them.
- ``hooks.stale`` warns when Kiro Crew may still run old hooks. It is `SKIP` when the Crew gateway cannot be identified.
- `log.last-decisions` shows the time, decision and short tool name of the last three Guard log entries.

## The `--online` flag

Without `--online`, every `online.*` Check prints `SKIP` with this fix line:

```
Run "pnpm ttt-doctor --online" with the services started.
```

With `--online`, the Doctor sends `GET` requests to the running Registry, Relay and Wallet dev server, and calls the Telegram `getMe` endpoint. Each request has a 5 second timeout. It creates no challenges, credentials or bindings, and it calls no LLM.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | No required Check has status `FAIL`. `WARN` and `SKIP` never change this, in either direction. |
| 1 | At least one required Check has status `FAIL`. |
| 2 | Usage error: an unknown option was given. The usage line is printed and the option is not echoed. |

## Privacy guarantee

- The Doctor is read-only. It does not create, modify or delete files, and it does not change environment, git or Crew state.
- It never prints a secret. Checks can only return fixed catalog messages, a length, a format name or a status code. Registry key, client secret, Telegram token, agent key and credentials are never shown, and neither are the DIDs it compares.
- A final output gate hides any line that contains a value the Doctor read from a secret source.
- The Telegram token is used only inside the HTTPS request to the Telegram API. It is never on a command line or in an error message.
- Guard log lines show only time, decision and short tool name.

## How to add a Check

1. Add the message and fix text you need to the catalogs in `src/safe.ts`. Output text comes only from those catalogs.
2. Create the Check in `src/checks/<group>.ts`. A Check is an object with `id`, `name`, `severity` (`required` or `warning`), `online`, and `run(ctx)`. `run` returns a `CheckOutcome` with a status, a safe detail and, when it fails, a fix line.
3. Read files, git, network and processes only through `ctx.ports`. Register every secret you read with `ctx.secrets.add`.
4. Add the Check to the list exported by that group file, and make sure the group is included in `src/checks/index.ts`. Order in the list is the print order.
5. Add tests next to the code (`*.test.ts`, and `*.property.test.ts` for properties). Build any secret-shaped value at run time. Never write a secret literal in this package.
6. Run `pnpm --filter @trick-or-trust/doctor typecheck` and `pnpm --filter @trick-or-trust/doctor test`.
7. Add the id to the table above.

## Release check

This manual check proves that `pnpm` passes `--online` through to the script. It is not part of the unit tests, which never use the network.

1. Build everything: `pnpm build`.
2. Start the Registry, the Relay and the Wallet dev server as described in [docs/local-e2e.md](../../docs/local-e2e.md).
3. Run `pnpm ttt-doctor --online` from the repository root. Confirm that no `online.*` Check is printed as `SKIP` with the `--online` fix line. A `FAIL` for a service you did not start is fine here. It still shows the flag arrived.
4. Run `pnpm ttt-doctor` without the flag. Confirm that every `online.*` Check is `SKIP` with the `--online` fix line.
5. Run `pnpm ttt-doctor --unknown`. Confirm that it prints a usage line, exits with a non-zero code (2), and does not repeat `--unknown` in its output.
