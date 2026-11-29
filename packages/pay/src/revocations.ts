// Edge wiring of `packages/revocation` for the pay tool (gatekeeper spec, Requirement 15).
// The Revocation_Cache is `revocation-cache.json` in the Agent_Store. The Guard_Revocation_File is kept in step by the
// package's `syncGuardFile`. Every decision about a list is the Seal's; this file only connects ports.
import {
  createRevocationVerifier,
  MAX_CACHE_BYTES,
  REVOCATION_CACHE_FILE,
  syncGuardFile,
  type RevocationPorts,
  type RevocationVerifier,
} from '@trick-or-trust/revocation';
import { MAX_REVOCATION_FILE_BYTES } from '@trick-or-trust/guard';
import type { Clock, Network } from '@trick-or-trust/guard';
import { didToJwk, type SignedRevocationList } from '@trick-or-trust/seal';
import type { PayFs } from './deps.js';

/** Time budget of one refresh before a payment decision. */
export const REFRESH_TIMEOUT_MS = 2000;

export interface RevocationEdge {
  readonly fs: PayFs;
  readonly net: Network;
  readonly clock: Pick<Clock, 'now'>;
}

export interface RevocationSetup {
  /** `TTT_REVOCATIONS_URL`. */
  readonly baseUrl: string;
  /** The resolved Agent_Store directory. */
  readonly storeDir: string;
  readonly fetchTimeoutMs?: number;
}

/** Same join the other store files use (`mandate-store.ts`, `person-store.ts`). */
function cachePathOf(storeDir: string): string {
  return `${storeDir.replace(/[\\/]+$/, '')}/${REVOCATION_CACHE_FILE}`;
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';
}

const REVOCATIONS_PATH = '/v1/revocations';

/**
 * The list URL of `TTT_REVOCATIONS_URL`: the base URL or the full `.../v1/revocations` form (trailing slashes tolerated).
 * Same rule as `resolveRevocationsUrl` in the Library (`apps/gatekeeper`), kept local because the pay tool must not depend on it.
 * Validation of the value is `config.ts`'s and is unchanged.
 */
export function revocationsListUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  // Test the path, not the whole string: `https:///v1/revocations` has host `v1`, and its string still ends with the suffix.
  let path: string;
  try {
    path = new URL(trimmed).pathname.replace(/\/+$/, '');
  } catch {
    path = trimmed;
  }
  return path.endsWith(REVOCATIONS_PATH) ? trimmed : `${trimmed}${REVOCATIONS_PATH}`;
}

function portsOf(edge: RevocationEdge, cachePath: string, online: boolean): RevocationPorts {
  return {
    async fetchList(did, _signal, baseUrl) {
      if (!online) return undefined;
      try {
        const res = await edge.net.request({
          method: 'GET',
          url: `${revocationsListUrl(baseUrl)}?did=${encodeURIComponent(did)}`,
          timeoutMs: REFRESH_TIMEOUT_MS,
        });
        return { status: res.status, body: res.body };
      } catch {
        return undefined;
      }
    },
    fs: {
      async read(path) {
        try {
          return await edge.fs.readFile(path, path === cachePath ? MAX_CACHE_BYTES + 1 : MAX_REVOCATION_FILE_BYTES);
        } catch (error) {
          if (isMissing(error)) return undefined;
          throw error;
        }
      },
      writeAtomic: (path, text, mode) => edge.fs.writeFileAtomic(path, text, mode),
    },
    clock: () => edge.clock.now(),
  };
}

/** A verifier over the Agent_Store cache. Online only when asked to be. */
export function createPayRevocationVerifier(edge: RevocationEdge, setup: RevocationSetup, online = true): RevocationVerifier {
  const cachePath = cachePathOf(setup.storeDir);
  return createRevocationVerifier(
    { baseUrl: setup.baseUrl, cachePath, fetchTimeoutMs: setup.fetchTimeoutMs ?? REFRESH_TIMEOUT_MS },
    portsOf(edge, cachePath, online),
  );
}

/** The newest verified list in the Agent_Store cache for `did`, with no network. `undefined` when there is none. Never throws. */
export async function readVerifiedCache(edge: RevocationEdge, storeDir: string, did: string): Promise<SignedRevocationList | undefined> {
  try {
    const verifier = createPayRevocationVerifier(edge, { baseUrl: 'https://cache.invalid', storeDir }, false);
    const result = await verifier.get(did);
    return result.ok ? result.value : undefined;
  } catch {
    return undefined;
  }
}

export type SyncOutcome =
  | {
      readonly ok: true;
      readonly version: number;
      readonly ids: number;
      /** What happened to the Guard file. `unset` means `TTT_GUARD_REVOCATIONS` is not set. */
      readonly guardFile: 'wrote' | 'unchanged' | 'unset' | 'unparsable' | 'unreadable' | 'write_failed';
    }
  | { readonly ok: false; readonly code: 'revocation_unavailable' };

/**
 * Refreshes the verified list of `ownerDid` (host if reachable and newer, else the cache) and writes the union into the
 * Guard file. Never throws. `ok: false` means no verified list exists, which only a Gatekeeper seller treats as a denial.
 */
export async function syncRevocations(
  edge: RevocationEdge,
  setup: RevocationSetup & { readonly revocationsPath: string | undefined; readonly ownerDid: string },
): Promise<SyncOutcome> {
  try {
    if (!didToJwk(setup.ownerDid).ok) return { ok: false, code: 'revocation_unavailable' };
    const verifier = createPayRevocationVerifier(edge, setup);
    const got = await verifier.get(setup.ownerDid);
    if (!got.ok) return { ok: false, code: 'revocation_unavailable' };
    const version = got.value.version;
    const ids = got.value.list.ids.length;
    if (setup.revocationsPath === undefined || setup.revocationsPath.length === 0) {
      return { ok: true, version, ids, guardFile: 'unset' };
    }
    const result = await syncGuardFile(
      verifier,
      { fs: portsOf(edge, cachePathOf(setup.storeDir), false).fs },
      { guardFilePath: setup.revocationsPath, did: setup.ownerDid },
    );
    return { ok: true, version, ids, guardFile: result.wrote ? 'wrote' : result.reason === 'unchanged' ? 'unchanged' : result.reason === 'unavailable' ? 'unreadable' : result.reason };
  } catch {
    return { ok: false, code: 'revocation_unavailable' };
  }
}
