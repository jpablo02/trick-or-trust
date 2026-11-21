// Real Network adapter: fetch with an AbortController timeout. Transport failures are mapped to
// NetworkError kinds and carry no response data or original message.
import { NetworkError, type Network } from '../deps.js';

export function createNetwork(fetchImpl: typeof fetch = fetch): Network {
  return {
    async request(req) {
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, req.timeoutMs);
      try {
        const init: RequestInit = {
          method: req.method,
          signal: controller.signal,
          redirect: 'manual',
        };
        if (req.headers !== undefined) init.headers = { ...req.headers };
        if (req.body !== undefined) init.body = req.body;
        const res = await fetchImpl(req.url, init);
        const body = await res.text(); // the timer also covers the body read
        const headers: Record<string, string> = {};
        res.headers.forEach((value, name) => {
          headers[name.toLowerCase()] = value;
        });
        return { status: res.status, body, headers };
      } catch {
        throw new NetworkError(timedOut ? 'timeout' : controller.signal.aborted ? 'aborted' : 'connect');
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
