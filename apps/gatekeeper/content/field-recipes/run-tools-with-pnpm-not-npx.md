---
{
  "title": "Run tools with pnpm, not npx",
  "shelf": "field-recipes",
  "summary": "npx can download and run a package from the internet. In a pnpm workspace, call local tools through pnpm.",
  "sources": [
    { "file": ".kiro/steering/tech.md", "where": "Conventions" },
    { "file": ".kiro/steering/tech.md", "where": "Language and runtime" }
  ],
  "reviewed": true
}
---
# Run tools with pnpm, not npx

## The recipe

This project is a pnpm workspaces monorepo on Node.js 22 LTS, in TypeScript with strict mode. Run tools like this:

- `pnpm exec <tool>` for a tool installed in the workspace.
- `pnpm --filter <pkg> test`, `typecheck` or `build` for the package scripts.

Do not use `npx`.

## Why

`npx` can download and run packages from the internet. Running a tool you did not pin and review breaks the supply-chain rules of the project.

## Related conventions

- Secrets only via environment variables, never committed.
- Code, comments, docs and UI are in English.
