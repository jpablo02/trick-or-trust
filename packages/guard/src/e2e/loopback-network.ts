// Test support only. In-process Network for the e2e suite: no socket is opened. Each request is
// checked against the loopback allow-list (127.0.0.1, localhost, ::1) and then handed to a local
// service (the Relay app, the Telegram double) through its `fetch(Request)` entry point.
// Any other host is recorded as a violation and the request fails, so a test can never reach out.
import { NetworkError, type Network } from '../deps.js';
import type { VirtualClock } from '../testing/clock.js';

/** Anything with a Fetch-API entry point. A Hono app satisfies it. */
export interface LocalService {
  fetch(request: Request): Response | Promise<Response>;
}

export interface LoopbackRequest {
  readonly method: 'GET' | 'POST';
  readonly url: string;
}

export interface LoopbackNetworkOptions {
  /** Manual-mode clock (`createVirtualClock(start, false)`). Poll waits advance it. */
  readonly clock: VirtualClock;
  /** Services by origin (`http://localhost:8787`). */
  readonly services: Readonly<Record<string, LocalService>>;
  /**
   * Origin rewrites applied before the loopback check. The Guard hard-codes `https://api.telegram.org`;
   * the harness points it at the local Telegram double so nothing leaves the process.
   */
  readonly rewrites?: Readonly<Record<string, string>>;
  /** Real milliseconds a long poll waits for an answer before the harness simulates the 25 s hold. */
  readonly pollSliceMs?: number;
  /** Virtual milliseconds one empty poll takes (the Relay holds an empty poll for 25 s). */
  readonly pollHoldMs?: number;
}

export interface LoopbackNetwork extends Network {
  /** Hosts that were requested but are not loopback. Empty means the test stayed local. */
  readonly violations: string[];
  /** Every request in order, after rewrites. */
  readonly requests: LoopbackRequest[];
  /** Registers background work (for example a wallet approval). A poll waits for it before it slices. */
  track(task: Promise<unknown>): void;
  /** Throws when any request went to a non-loopback host. */
  assertNoViolations(): void;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const POLL_PATH = /^\/v1\/challenges\/[^/]+\/response$/;
const DEFAULT_SLICE_MS = 15;
const DEFAULT_HOLD_MS = 25_000;

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname);
}

export function createLoopbackNetwork(options: LoopbackNetworkOptions): LoopbackNetwork {
  const { clock, services } = options;
  const sliceMs = options.pollSliceMs ?? DEFAULT_SLICE_MS;
  const holdMs = options.pollHoldMs ?? DEFAULT_HOLD_MS;
  const violations: string[] = [];
  const requests: LoopbackRequest[] = [];
  const tasks = new Set<Promise<unknown>>();

  const rewrite = (url: URL): URL => {
    const target = options.rewrites?.[url.origin];
    return target === undefined ? url : new URL(`${url.pathname}${url.search}`, target);
  };

  /** Waits for tracked background work, then a short real pause. */
  const quiet = async (): Promise<void> => {
    while (tasks.size > 0) await Promise.allSettled([...tasks]);
    await new Promise<void>((resolve) => setTimeout(resolve, sliceMs));
  };

  const call = async (
    service: LocalService,
    url: URL,
    req: Parameters<Network['request']>[0],
    signal: AbortSignal,
  ): Promise<Awaited<ReturnType<Network['request']>>> => {
    const init: RequestInit = { method: req.method, signal };
    if (req.headers !== undefined) init.headers = { ...req.headers };
    if (req.method !== 'GET' && req.body !== undefined) init.body = req.body;
    const res = await service.fetch(new Request(url, init));
    const body = await res.text();
    const headers: Record<string, string> = {};
    res.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    return { status: res.status, body, headers };
  };

  return {
    violations,
    requests,
    track(task) {
      const wrapped = task.finally(() => tasks.delete(wrapped));
      wrapped.catch(() => undefined);
      tasks.add(wrapped);
    },
    assertNoViolations() {
      if (violations.length > 0) throw new Error(`non-loopback request: ${violations.join(', ')}`);
    },
    async request(req) {
      let url: URL;
      try {
        url = rewrite(new URL(req.url));
      } catch {
        throw new NetworkError('connect');
      }
      if (!isLoopbackHost(url.hostname)) {
        violations.push(url.hostname);
        throw new Error(`loopback guard: request to ${url.hostname} is not allowed`);
      }
      requests.push({ method: req.method, url: url.toString() });
      const service = services[url.origin];
      if (service === undefined) throw new NetworkError('connect');

      const isPoll = req.method === 'GET' && POLL_PATH.test(url.pathname);
      if (!isPoll) {
        try {
          return await call(service, url, req, new AbortController().signal);
        } catch {
          throw new NetworkError('connect');
        }
      }

      // Long poll. The Relay holds an empty poll in real time. Give it a short real slice; if it has no
      // answer by then, cancel it (the Relay answers 204 on abort) and move the virtual clock by the
      // hold the real Relay would have taken. Time passes only here, so runs are deterministic.
      const controller = new AbortController();
      const answered = call(service, url, req, controller.signal).then(
        (r) => r,
        () => undefined,
      );
      const first = await Promise.race([answered, quiet().then(() => 'slice' as const)]);
      if (first !== 'slice') {
        if (first === undefined) throw new NetworkError('connect');
        return first;
      }
      controller.abort();
      await answered;
      await clock.advance(Math.min(holdMs, req.timeoutMs));
      return { status: 204, body: '', headers: {} };
    },
  };
}
