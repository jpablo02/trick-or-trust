# Kiro dev hooks

Development helpers for working on this repo in Kiro. They are not part of Trick or Trust.

- `block-force-push.json` blocks shell commands that run `git push` with `--force`, `-f` or `--force-with-lease`.
- `block-npx.json` blocks shell commands that contain `npx`. Use `pnpm exec` or `pnpm dlx` instead.

Both are enabled `PreToolUse` command hooks for shell tools. Exit code 2 blocks the call, and an error inside the check also blocks it.
If Kiro cannot start the hook command at all (for example, Node.js is not on the PATH), Kiro runs the call.

These are development helpers only. The Guard hooks for the IDE, CLI and Crew live in `packages/guard/hooks`.
