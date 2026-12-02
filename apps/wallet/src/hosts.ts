/**
 * Host allow-list. The only module that references `fetch` (Requirements 3.1, 3.2, 3.6, 3.7).
 */

export type HostError =
  | 'empty'
  | 'too_long'
  | 'invalid_url'
  | 'scheme_not_allowed'
  | 'has_credentials'
  | 'has_path'
  | 'has_query'
  | 'has_fragment';

export type HostResult<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export const MAX_HOST_INPUT_LENGTH = 253;

/**
 * The public explorer API the Wallet reads the agent's pocket from (Base Sepolia, read only). Built in, like the
 * Registry and the Relay: the host guard allows it and the CSP lists it in `connect-src`.
 */
export const BASE_SEPOLIA_EXPLORER_ORIGIN = 'https://base-sepolia.blockscout.com';

const fail = (error: HostError): HostResult<string, HostError> => ({ ok: false, error });

/** Accepts only an absolute `https` origin, or `http` on `localhost` when `dev` is true. */
export function parseHostOrigin(input: string, dev: boolean): HostResult<string, HostError> {
  if (typeof input !== 'string' || input.length === 0) return fail('empty');
  if (input.length > MAX_HOST_INPUT_LENGTH) return fail('too_long');
  if (input !== input.trim() || /[\s\u0000-\u001f]/.test(input)) return fail('invalid_url');

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return fail('invalid_url');
  }

  const httpsOk = url.protocol === 'https:';
  const httpLocalOk = dev && url.protocol === 'http:' && url.hostname === 'localhost';
  if (!httpsOk && !httpLocalOk) return fail('scheme_not_allowed');
  if (url.hostname === '') return fail('invalid_url');
  if (url.username !== '' || url.password !== '') return fail('has_credentials');
  if (url.search !== '' || input.includes('?')) return fail('has_query');
  if (url.hash !== '' || input.includes('#')) return fail('has_fragment');

  // Only a bare origin is allowed: nothing after the authority, not even a trailing slash.
  const afterScheme = input.slice(input.indexOf('//') + 2);
  if (afterScheme.includes('/') || afterScheme.includes('\\')) return fail('has_path');

  return { ok: true, value: url.origin };
}

export class HostNotAllowedError extends Error {
  readonly origin: string;
  constructor(origin: string) {
    super(`Host not allowed: ${origin}`);
    this.name = 'HostNotAllowedError';
    this.origin = origin;
  }
}

function requestOrigin(input: RequestInfo | URL): string {
  try {
    if (typeof input === 'string') return new URL(input).origin;
    if (input instanceof URL) return input.origin;
    return new URL(input.url).origin;
  } catch {
    return 'invalid';
  }
}

/**
 * Wraps `rawFetch`. A request whose origin is outside `getHosts()` is rejected with
 * `HostNotAllowedError` before `rawFetch` is called. Never retries. Each call is aborted
 * after `timeoutMs`.
 */
export function createHostGuardedFetch(
  getHosts: () => ReadonlySet<string>,
  rawFetch: typeof fetch,
  opts: { timeoutMs: number },
): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const origin = requestOrigin(input);
    if (origin === 'invalid' || origin === 'null' || !getHosts().has(origin)) {
      throw new HostNotAllowedError(origin);
    }

    const controller = new AbortController();
    const outer = init?.signal;
    const onOuterAbort = () => controller.abort(outer?.reason);
    if (outer) {
      if (outer.aborted) controller.abort(outer.reason);
      else outer.addEventListener('abort', onOuterAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(new Error('timeout')), opts.timeoutMs);
    try {
      return await rawFetch(input, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onOuterAbort);
    }
  };
}
