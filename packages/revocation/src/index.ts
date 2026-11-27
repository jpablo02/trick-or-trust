// Verifier-side edge code for owner-signed revocation lists.
// Depends only on the Seal; the HTTP client and file system are injected ports.
export { GUARD_FILE_MODE, syncGuardFile } from './guard-sync.js';
export type { SyncGuardFileOptions, SyncGuardFileResult } from './guard-sync.js';
export {
  REVOCATION_CACHE_FILE,
  REVOCATION_CACHE_MODE,
  MAX_CACHE_OWNERS,
  MAX_CACHE_BYTES,
  DEFAULT_REFRESH_MS,
  DEFAULT_FETCH_TIMEOUT_MS,
  MAX_FETCH_BYTES,
  MAX_CONCURRENT_FETCHES,
  createRevocationVerifier,
} from './verifier.js';
export type {
  FetchedList,
  RevocationPorts,
  RevocationVerifierConfig,
  RevocationGetResult,
  RevocationVerifier,
} from './verifier.js';
