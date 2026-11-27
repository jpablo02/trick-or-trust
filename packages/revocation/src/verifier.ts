// Verifier-side edge code for owner-signed revocation lists (gatekeeper spec, Requirements 8 and 14).
// Every decision about a list is made by the Seal (`verifyRevocationList`, `acceptRevocationList`).
// This file only moves bytes: it fetches through an injected port, keeps one cache file through an
// injected file system, limits concurrency, and fails closed.
import {
  acceptRevocationList,
  didToJwk,
  verifyRevocationList,
  type SignedRevocationList,
} from '@trick-or-trust/seal';

export const REVOCATION_CACHE_FILE = 'revocation-cache.json';
export const REVOCATION_CACHE_MODE = 0o600;
export const MAX_CACHE_OWNERS = 1000;
export const MAX_CACHE_BYTES = 1024 * 1024;
export const DEFAULT_REFRESH_MS = 15_000;
export const DEFAULT_FETCH_TIMEOUT_MS = 2_000;
export const MAX_FETCH_BYTES = 128 * 1024;
export const MAX_CONCURRENT_FETCHES = 4;

export interface FetchedList {
  readonly status: number;
  readonly body: string;
}

export interface RevocationPorts {
  /**
   * GET `<baseUrl>?did=<did>`, where `baseUrl` is the full list URL; the caller's config resolves a base URL to it. Returns `undefined` when the host cannot be reached.
   * The adapter should stop reading after `MAX_FETCH_BYTES`; the verifier discards longer bodies anyway.
   */
  fetchList(did: string, signal: AbortSignal, baseUrl: string): Promise<FetchedList | undefined>;
  fs: {
    /** `undefined` means the file does not exist. Any other failure throws. */
    read(path: string): Promise<string | undefined>;
    /** Temporary file, then rename. Must apply `mode` to the file. */
    writeAtomic(path: string, text: string, mode: number): Promise<void>;
  };
  /** Milliseconds since the epoch. */
  clock: () => number;
}

export interface RevocationVerifierConfig {
  readonly baseUrl: string;
  readonly cachePath: string;
  /** Default 15 000. */
  readonly refreshMs?: number;
  /** Default 2 000. */
  readonly fetchTimeoutMs?: number;
  /** Default and upper bound 1000. */
  readonly maxOwners?: number;
}

export type RevocationGetResult =
  | { readonly ok: true; readonly value: SignedRevocationList }
  | { readonly ok: false; readonly code: 'revocation_unavailable' };

export interface RevocationVerifier {
  /** The newest verified list for `did`, from the host if reachable and newer, else from the cache. Never throws. */
  get(did: string): Promise<RevocationGetResult>;
  /** Cache-only view, no network. `undefined` until the cache is loaded or when nothing verified exists. */
  peek(did: string): SignedRevocationList | undefined;
}

interface CacheState {
  /** True when the cache file could not be used. Every `get` then fails closed and nothing is written. */
  readonly bad: boolean;
  /** Every entry of the file as text, including entries that failed to verify. Written back unchanged. */
  raw: Map<string, string>;
  /** Entries that verified. */
  readonly verified: Map<string, SignedRevocationList>;
}

const UNAVAILABLE: RevocationGetResult = { ok: false, code: 'revocation_unavailable' };
const BAD_CACHE: CacheState = { bad: true, raw: new Map(), verified: new Map() };

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The JWS text of a host answer. The Registry answers `{"jws": "<compact JWS>"}` (design, Registry routes); a bare
 * compact JWS is accepted too. Anything else is `undefined`. Total: the Seal still verifies whatever comes out.
 */
export function jwsOfBody(body: string): string | undefined {
  const text = body.trim();
  if (!text.startsWith('{')) return text;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return undefined;
    const jws = parsed['jws'];
    return typeof jws === 'string' ? jws : undefined;
  } catch {
    return undefined;
  }
}

function positiveInt(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  return Number.isFinite(value) && value >= 0 ? Math.min(Math.floor(value), max) : fallback;
}

/** Limits how many fetches run at once. */
class Gate {
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    while (this.active >= this.max) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      this.waiters.shift()?.();
    }
  }
}

export function createRevocationVerifier(
  cfg: RevocationVerifierConfig,
  ports: RevocationPorts,
): RevocationVerifier {
  const refreshMs = positiveInt(cfg.refreshMs, DEFAULT_REFRESH_MS, Number.MAX_SAFE_INTEGER);
  const fetchTimeoutMs = positiveInt(cfg.fetchTimeoutMs, DEFAULT_FETCH_TIMEOUT_MS, 60_000);
  const maxOwners = positiveInt(cfg.maxOwners, MAX_CACHE_OWNERS, MAX_CACHE_OWNERS);

  const gate = new Gate(MAX_CONCURRENT_FETCHES);
  const inflight = new Map<string, Promise<RevocationGetResult>>();
  const lastAttempt = new Map<string, number>();
  let loading: Promise<CacheState> | undefined;
  let loaded: CacheState | undefined;
  let writeChain: Promise<unknown> = Promise.resolve();

  // ---- cache file ----

  async function loadCache(): Promise<CacheState> {
    let text: string | undefined;
    try {
      text = await ports.fs.read(cfg.cachePath);
    } catch {
      return BAD_CACHE;
    }
    // No file yet: a fresh start. Anything else that is not a valid cache file fails closed.
    if (text === undefined) return { bad: false, raw: new Map(), verified: new Map() };
    if (typeof text !== 'string' || text.length > MAX_CACHE_BYTES || byteLength(text) > MAX_CACHE_BYTES) {
      return BAD_CACHE;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return BAD_CACHE;
    }
    if (!isRecord(parsed) || parsed['v'] !== 1 || !isRecord(parsed['owners'])) return BAD_CACHE;
    const entries = Object.entries(parsed['owners']);
    if (entries.length > maxOwners) return BAD_CACHE;
    const raw = new Map<string, string>();
    for (const [did, jws] of entries) {
      if (typeof jws !== 'string') return BAD_CACHE;
      raw.set(did, jws);
    }
    const verified = new Map<string, SignedRevocationList>();
    for (const [did, jws] of raw) {
      // An entry that no longer verifies is dropped from memory and stays on disk untouched.
      const result = await verifyRevocationList({ jws, expectedOwner: did });
      if (result.ok) verified.set(did, result.value);
    }
    return { bad: false, raw, verified };
  }

  function ensureLoaded(): Promise<CacheState> {
    if (loading === undefined) {
      loading = loadCache().then(
        (state) => {
          loaded = state;
          return state;
        },
        () => {
          loaded = BAD_CACHE;
          return BAD_CACHE;
        },
      );
    }
    return loading;
  }

  function serializeCache(raw: Map<string, string>): string | undefined {
    if (raw.size > maxOwners) return undefined;
    const text = JSON.stringify({ v: 1, owners: Object.fromEntries(raw) });
    return text.length <= MAX_CACHE_BYTES && byteLength(text) <= MAX_CACHE_BYTES ? text : undefined;
  }

  // ---- network ----

  async function fetchOnce(did: string): Promise<FetchedList | undefined> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(undefined);
      }, fetchTimeoutMs);
    });
    try {
      return await Promise.race([ports.fetchList(did, controller.signal, cfg.baseUrl), timeout]);
    } catch {
      return undefined;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async function verifyReply(
    did: string,
    reply: FetchedList | undefined,
  ): Promise<{ jws: string; value: SignedRevocationList } | undefined> {
    if (reply === undefined || !isRecord(reply)) return undefined;
    if (reply.status !== 200 || typeof reply.body !== 'string') return undefined;
    if (reply.body.length > MAX_FETCH_BYTES || byteLength(reply.body) > MAX_FETCH_BYTES) return undefined;
    const jws = jwsOfBody(reply.body);
    if (jws === undefined) return undefined;
    const result = await verifyRevocationList({ jws, expectedOwner: did });
    return result.ok ? { jws, value: result.value } : undefined;
  }

  /** The only place the cache changes. Serialised, so the file and memory never disagree. */
  function adopt(
    state: CacheState,
    did: string,
    candidate: { jws: string; value: SignedRevocationList },
  ): Promise<SignedRevocationList | undefined> {
    const job = async (): Promise<SignedRevocationList | undefined> => {
      const current = state.verified.get(did);
      const verdict = acceptRevocationList(current, candidate.value);
      if (verdict.kind !== 'accept') return undefined;
      const nextRaw = new Map(state.raw);
      nextRaw.set(did, candidate.jws);
      const text = serializeCache(nextRaw);
      if (text === undefined) return undefined;
      try {
        await ports.fs.writeAtomic(cfg.cachePath, text, REVOCATION_CACHE_MODE);
      } catch {
        return undefined;
      }
      state.raw = nextRaw;
      state.verified.set(did, candidate.value);
      return candidate.value;
    };
    const run = writeChain.then(job, job);
    writeChain = run.catch(() => undefined);
    return run;
  }

  // ---- get ----

  async function resolveOwner(did: string): Promise<RevocationGetResult> {
    const state = await ensureLoaded();
    if (state.bad) return UNAVAILABLE;
    if (!didToJwk(did).ok) return UNAVAILABLE;

    const cached = state.verified.get(did);
    const now = ports.clock();
    if (!Number.isFinite(now)) return UNAVAILABLE;
    const last = lastAttempt.get(did);
    if (cached !== undefined && last !== undefined && now - last >= 0 && now - last < refreshMs) {
      return { ok: true, value: cached };
    }
    lastAttempt.set(did, now);

    const reply = await gate.run(() => fetchOnce(did));
    const candidate = await verifyReply(did, reply);
    if (candidate !== undefined) {
      const adopted = await adopt(state, did, candidate);
      if (adopted !== undefined) return { ok: true, value: adopted };
    }
    const current = state.verified.get(did);
    return current === undefined ? UNAVAILABLE : { ok: true, value: current };
  }

  return {
    async get(did: string): Promise<RevocationGetResult> {
      try {
        if (typeof did !== 'string') return UNAVAILABLE;
        const shared = inflight.get(did);
        if (shared !== undefined) return await shared;
        const started = resolveOwner(did).catch((): RevocationGetResult => UNAVAILABLE);
        inflight.set(did, started);
        try {
          return await started;
        } finally {
          inflight.delete(did);
        }
      } catch {
        return UNAVAILABLE;
      }
    },
    peek(did: string): SignedRevocationList | undefined {
      if (loaded === undefined) {
        void ensureLoaded();
        return undefined;
      }
      return loaded.bad ? undefined : loaded.verified.get(did);
    },
  };
}
