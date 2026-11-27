---
{
  "title": "A real run found a weak key store",
  "shelf": "lab-notes",
  "summary": "A run on Windows 11 showed an inherited folder ACL, a plaintext key and pre-approved read tools. Four layers closed the gap.",
  "sources": [
    { "file": "docs/threat-model.md", "where": "Agent key store protection" },
    { "file": "docs/threat-model.md", "where": "Live_Verification_Record (2026-11-23)" }
  ],
  "reviewed": true
}
---
# A real run found a weak key store

## What the run showed

In a real Windows 11 run, the folder that holds the agent key had an inherited ACL: SYSTEM, Administrators and the user all had Full control. The key was plaintext JSON. The agent spec also pre-approved `fs_read`, `grep` and `glob`, so the Guard never saw those calls. A prompt-injected agent could read the key and leak it.

## The four layers

- An ACL set with `icacls`, SIDs only, inheritance removed, Full control for the current user and `S-1-5-18`. Windows only.
- DPAPI (CurrentUser scope) on the private key. Windows only.
- A path check in the Guard on `fs_read`, `grep` and `glob`.
- A mention check at the start of a shell or write call: if the input names the store path, the call is denied at once.

None of them involves an LLM.

## What the layers do not stop

Malware running as the same Windows user can read the files and call DPAPI. The mention check is textual, so obfuscated or computed paths in a shell command pass it and stay covered only by the normal owner approval.

## The probe lesson

The live probe hooks matched on `fs_read`, `grep` and `glob`, while the hook input carried the display names "Read File" and "Grep Search" in `tool_name`. The two differ, so the Guard recognizes a protected tool by either name.

The `allowedTools` bypass was not tested live. Because of that, the agent spec lists none of the three read tools in `allowedTools`, so every call reaches the gate.

## Takeaway

Test your hooks on the real runtime, and write down what you did not test.
