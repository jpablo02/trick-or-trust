// Guarded fetch (Requirements 7.2 to 7.4, 12.3). Wrapped around the real `fetch` and handed to `@x402/fetch`:
// GET only, no redirect followed, the body read through a size cap, a time limit on every request, and only the
// headers the payment protocol needs are passed on. The caller never sees the seller's other headers.
import { validatePayUrl } from './url.js';

/** Most bytes read from any response, including the 402 body the x402 library parses. */
export const MAX_RESPONSE_BYTES = 64 * 1024;
/** Time limit of one request, body read included. */
export const FETCH_TIMEOUT_MS = 20_000;
/** The headers the x402 client reads. Every other response header is dropped. */
export const PASSED_RESPONSE_HEADERS = ['content-type', 'payment-required', 'payment-response', 'x-payment-response'] as const;
const MAX_HEADER_VALUE_LENGTH = 32 * 1024;
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 204, 205, 304]);

export type GuardedFetchErrorCode = 'url_invalid' | 'fetch_failed' | 'timeout' | 'response_too_large';

/** The only error this module throws. Its message is fixed text: never a URL, a path or the cause. */
export class GuardedFetchError extends Error {
  readonly code: GuardedFetchErrorCode;
  constructor(code: GuardedFetchErrorCode) {
    super(code);
    this.name = 'GuardedFetchError';
    this.code = code;
  }
}

export interface GuardedFetchOptions {
  /** Test seam. Defaults to the global `fetch`. */
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  /** Lower-case names of response headers to pass on besides `PASSED_RESPONSE_HEADERS` (the Gatekeeper headers). */
  readonly extraResponseHeaders?: readonly string[];
}

const capped = new WeakSet<Response>();

/** True when the body of a response from the guarded fetch was cut at the size cap. */
export function wasCapped(response: Response): boolean {
  return capped.has(response);
}

interface ReadResult {
  readonly bytes: Uint8Array;
  readonly capped: boolean;
}

async function readCapped(response: Response, maxBytes: number): Promise<ReadResult> {
  if (response.body === null) return { bytes: new Uint8Array(0), capped: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > maxBytes) {
        chunks.push(value.subarray(0, maxBytes - size));
        size = maxBytes;
        await reader.cancel().catch(() => undefined);
        return { bytes: concat(chunks, size), capped: true };
      }
      chunks.push(value);
      size += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  return { bytes: concat(chunks, size), capped: false };
}

function concat(chunks: readonly Uint8Array[], size: number): Uint8Array {
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function passedHeaders(source: Headers, extra: readonly string[]): Headers {
  const out = new Headers();
  for (const name of [...PASSED_RESPONSE_HEADERS, ...extra]) {
    const value = source.get(name);
    if (value !== null && value.length <= MAX_HEADER_VALUE_LENGTH) out.set(name, value);
  }
  return out;
}

/**
 * Builds the fetch function for `wrapFetchWithPayment`. It re-checks the URL with `validatePayUrl`, sends GET with
 * `redirect: 'manual'` (a 3xx comes back as a response, never followed), reads at most `maxBytes`, and gives up
 * after `timeoutMs`. A 402 whose body does not fit the cap is an error; any other response is cut and marked
 * (`wasCapped`). Failures throw `GuardedFetchError` with a code only.
 */
export function createGuardedFetch(options: GuardedFetchOptions = {}): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_RESPONSE_BYTES;
  const extraHeaders = options.extraResponseHeaders ?? [];

  return async (input, init) => {
    let request: Request;
    try {
      request = new Request(input, init);
    } catch {
      throw new GuardedFetchError('url_invalid');
    }
    if (request.method !== 'GET' || !validatePayUrl(request.url).ok) throw new GuardedFetchError('url_invalid');

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const failed = (): GuardedFetchError => new GuardedFetchError(timedOut ? 'timeout' : 'fetch_failed');

    try {
      let response: Response;
      try {
        response = await fetchImpl(request.url, {
          method: 'GET',
          headers: request.headers,
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch {
        throw failed();
      }
      if (!Number.isInteger(response.status) || response.status < 200 || response.status > 599) throw new GuardedFetchError('fetch_failed');

      let read: ReadResult;
      try {
        read = await readCapped(response, maxBytes);
      } catch {
        throw failed();
      }
      if (read.capped && response.status === 402) throw new GuardedFetchError('response_too_large');

      const result = new Response(NULL_BODY_STATUSES.has(response.status) ? null : read.bytes, {
        status: response.status,
        headers: passedHeaders(response.headers, extraHeaders),
      });
      if (read.capped) capped.add(result);
      return result;
    } finally {
      clearTimeout(timer);
    }
  };
}
