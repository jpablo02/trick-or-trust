---
{
  "title": "Pin exact versions",
  "shelf": "field-recipes",
  "summary": "Exact pins, a committed lockfile and a seven-day age rule keep new packages out until someone has looked at them.",
  "sources": [
    { "file": ".kiro/steering/tech.md", "where": "Supply chain" },
    { "file": "pnpm-workspace.yaml", "where": "minimumReleaseAgeExclude" },
    { "file": "pnpm-workspace.yaml", "where": "allowBuilds" }
  ],
  "reviewed": true
}
---
# Pin exact versions

## The recipe

This project's rules for dependencies:

1. Pin exact versions in every `package.json`: no `^`, no `~`, no ranges, no `latest`.
2. Commit `pnpm-lock.yaml`.
3. Prefer versions published at least 7 days ago.
4. If you need a newer version, write the reason down: a comment next to the pin, or an entry in `minimumReleaseAgeExclude` of `pnpm-workspace.yaml`.
5. Check the package name and version on the registry before installing.
6. Add no dependency the task does not need.

## In the workspace file

`pnpm-workspace.yaml` lists the workspace folders (`packages/*`, `apps/*`, `tools/*`). It has an `allowBuilds` key, where `cbor-extract` is set to `false`. It also has a `minimumReleaseAgeExclude` list with one entry, a pinned `@hono/node-server` version, which is how an exception to the age rule is recorded.

## Why

Each exact pin and each exception is a line someone can review. A range lets a new release in without anyone reading it.
