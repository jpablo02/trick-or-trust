# Kiro usage

Running log of the Kiro features used in Trick or Trust.

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Spec | `.kiro/specs/seal` | Requirements, design and tasks for the Seal, the deterministic core that issues, signs and verifies credentials. Tasks are executed one at a time from `tasks.md`. | [.kiro/specs/seal](../.kiro/specs/seal) |
| Steering | `.kiro/steering/product.md` | Product rules: actors, core flows, non-negotiable principles (deterministic identity decisions, fail closed, single-use challenges). | [product.md](../.kiro/steering/product.md) |
| Steering | `.kiro/steering/tech.md` | Tech stack rules: TypeScript strict, SD-JWT VC, OID4VCI/OID4VP, no custom crypto, Vitest and fast-check. | [tech.md](../.kiro/steering/tech.md) |
| Steering | `.kiro/steering/structure.md` | Monorepo layout and conventions: one spec per package, tests next to code, shared types in the Seal. | [structure.md](../.kiro/steering/structure.md) |
