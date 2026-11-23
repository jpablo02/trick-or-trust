# Trick or Trust

Trick or Trust lets AI agents prove who they work for and what they are allowed to do.

## Check your setup

Run the Doctor from the repository root. It checks your tools, build output, settings files, agent key, Kiro Crew hooks and the last Guard decisions. It only reads, and it never prints a secret.

```
pnpm ttt-doctor
```

To also check the running services (Registry, Relay, Wallet dev server and the Telegram bot), start them and run:

```
pnpm ttt-doctor --online
```

Each failed check prints a `fix:` line that tells you what to do. The command exits with a non-zero code if a required check fails.

Example output (shortened):

```
$ node tools/doctor/bin/doctor.mjs
OK    node  Node.js 22 or newer
OK    pnpm  pnpm runs
OK    build.guard  Build output found
OK    REGISTRY_KEY  format ok: P-256 private JWK
OK    Wallet issuer DID  ok
OK    TTT_TELEGRAM_BOT_TOKEN  ok
OK    agent.protection  Protection level: strong
OK    agent.binding  Binding is valid, expires 2026-12-21
OK    Guard hooks point to this checkout  All Guard hooks point to this checkout
SKIP  Registry reachable  Not checked
      fix: Run "pnpm ttt-doctor --online" with the services started.
...
Summary: 38 OK, 0 WARN, 0 FAIL
```

> **Note:** the command is called `ttt-doctor` because `pnpm doctor` is a built-in pnpm command (it checks your pnpm installation) and is unrelated to Trick or Trust.
