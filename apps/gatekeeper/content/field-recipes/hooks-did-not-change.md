---
{
  "title": "Your hooks file edit did not take",
  "shelf": "field-recipes",
  "summary": "Crew kept the old hooks in memory and overwrote the edit on exit. Quit it fully, redo the edit, start it again.",
  "sources": [
    { "file": "docs/local-e2e.md", "where": "Troubleshooting" },
    { "file": "docs/local-e2e.md", "where": "12a. hooks.json with `GUARD_ROOT`" }
  ],
  "reviewed": true
}
---
# Your hooks file edit did not take

## Symptom

You edited `hooks.json`, but the hooks did not change.

## Cause

Crew was still running, so it kept the old hooks in memory and overwrote your edit on exit.

## Fix

1. Quit Crew from the tray icon.
2. Confirm no Crew process is left.
3. Make the edit again.
4. Start Crew again.

## Related symptom

If Crew runs a command with no prompt, the hook is not loaded. Check `%USERPROFILE%\.kiro\crew\hooks.json`, then restart the Crew gateway. A pre-approved tool in the agent's `allowedTools` also skips the Guard.
