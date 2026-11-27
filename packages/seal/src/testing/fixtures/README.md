# Seal test fixtures

`node-baseline.json` contains three private JWKs (`keys.registry`, `keys.owner` and `keys.agent`, field `d`).

They are **throwaway test keys**, generated only for this fixture. They are fixed vectors for the Node and browser equivalence tests (`src/preservation.property.test.ts`): the same keys and inputs must give the same results on both runtimes.

- They are never used anywhere else: not in any app, service, deployment, demo, Wallet or agent store.
- They protect nothing and must never be reused as real keys.
- Do not regenerate them casually: the recorded results in the fixture depend on them.

The Doctor's secret scan skips this directory on purpose (`tools/doctor/src/scan.ts`).