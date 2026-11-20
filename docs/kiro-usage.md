# Kiro usage

Running log of the Kiro features used in Trick or Trust.

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Spec | `.kiro/specs/seal` | Requirements, design and tasks for the Seal, the deterministic core that issues, signs and verifies credentials. Tasks are executed one at a time from `tasks.md`. | [.kiro/specs/seal](../.kiro/specs/seal) |
| Steering | `.kiro/steering/product.md` | Product rules: actors, core flows, non-negotiable principles (deterministic identity decisions, fail closed, single-use challenges). | [product.md](../.kiro/steering/product.md) |
| Steering | `.kiro/steering/tech.md` | Tech stack rules: TypeScript strict, SD-JWT VC, OID4VCI/OID4VP, no custom crypto, Vitest and fast-check. | [tech.md](../.kiro/steering/tech.md) |
| Steering | `.kiro/steering/structure.md` | Monorepo layout and conventions: one spec per package, tests next to code, shared types in the Seal. | [structure.md](../.kiro/steering/structure.md) |

## Seal

| Feature | Artifact | Description | Link |
|---|---|---|---|
| Property-based testing | `packages/seal/src/*.property.test.ts` | The Seal's security rules are written as fast-check properties (23 in the design): wrong signer always rejected, expired or revoked credentials always rejected, reused nonce always rejected, limits never exceeded, fixed failure precedence. Each runs 100 times and is tagged with its property number and requirements. | [packages/seal/src](../packages/seal/src) |
| Spec-driven tasks | `.kiro/specs/seal/tasks.md` | Each task, including its property tests, was executed one at a time and traced to requirements. | [tasks.md](../.kiro/specs/seal/tasks.md) |
| Test support | `packages/seal/src/testing` | Shared arbitraries, fake clock and spy nonce stores used by the property tests. | [testing](../packages/seal/src/testing) |
| Public API docs | `packages/seal/README.md` | Lists every exported function, its inputs, return type, failure reasons and the atomic `NonceStore` contract. | [README.md](../packages/seal/README.md) |

No hooks or MCP servers were used while building the Seal. The steering files listed above guided its design.

## Seal browser compatibility (bugfix spec)
| Feature | Artifact | Description | Link |
|---|---|---|---|
| Bugfix spec | `.kiro/specs/seal-browser-compat` | The Seal imported `node:crypto` and used `Buffer`, so the Wallet PWA could not bundle or run it. The bugfix spec (bugfix, design, tasks) replaced both with WebCrypto and jose `base64url` behind one internal module, `platform.ts`. | [seal-browser-compat](../.kiro/specs/seal-browser-compat) |
| Bug condition tests | `packages/seal/src/browser-bundle.test.ts`, `buffer-less.property.test.ts`, `node-free-flow.test.ts` | Written first and run on the unfixed code to show the bug: a rolldown browser bundle of `index.ts`, verification with `Buffer` stubbed away, and a full flow with `node:crypto` mocked to throw. | [src](../packages/seal/src) |
| Property-based preservation test | `packages/seal/src/platform.property.test.ts` and the preservation tests from task 2 | fast-check properties check that the new SHA-256 and ES256 match `node:crypto` (P1363), that a flipped signature bit never verifies, and that Node.js 22 results and failure reasons did not change. | [src](../packages/seal/src) |
| Architecture test | `packages/seal/src/architecture.test.ts` | Fails and names the file on any `node:*` import or `Buffer` use, and allows `subtle` and `getRandomValues` only in `platform.ts`. | [architecture.test.ts](../packages/seal/src/architecture.test.ts) |
