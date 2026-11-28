/** Number of runs for every fast-check property test in the Seal. */
export const RUNS = 100;

/**
 * Per-test timeout for Seal tests, in milliseconds. Property tests generate ECDSA keys and build
 * chains on every run, and the 5 s default fails when the whole repo runs in parallel.
 */
export const PROPERTY_TIMEOUT_MS = 60_000;
