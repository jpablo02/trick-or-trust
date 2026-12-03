import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The worker is plain JS loaded with importScripts. The same file runs here with a fake `self`.
const SOURCE = readFileSync(new URL('../../public/push-sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://wallet.example';
const LINK = `${ORIGIN}/#/approve?relay=https%3A%2F%2Frelay.example&id=abc`;
const ALERT_TEXT = 'Your agent is waiting for your signature';

interface Posted {
  type: string;
  url: string;
  id: string;
}

interface FakeWindow {
  visibilityState: 'visible' | 'hidden';
  broken: boolean;
  /** When true, the window confirms each request back to the worker, asynchronously, as the Wallet does. */
  acks: boolean;
  posted: Posted[];
  /** Wired by `startPush` to the worker's message listener. */
  ackTarget?: (id: string) => void;
  postMessage: (message: Posted) => void;
}

function makeWindow(
  visibilityState: 'visible' | 'hidden',
  options: { broken?: boolean; acks?: boolean } = {},
): FakeWindow {
  const w: FakeWindow = {
    visibilityState,
    broken: options.broken === true,
    acks: options.acks === true,
    posted: [],
    postMessage: (message: Posted) => {
      if (w.broken) throw new Error('closed');
      w.posted.push(message);
      if (w.acks) w.ackTarget?.(message.id);
    },
  };
  return w;
}

type Listener = (event: unknown) => void;

interface Worker {
  listeners: Record<string, Listener>;
  shown: Array<{ title: string; options: { tag?: string; body?: string; data?: { url: string } } }>;
  deliverRequest: (sw: unknown, url: string, id: string) => Promise<unknown>;
  REQUEST_MESSAGE: string;
  ACK_MESSAGE: string;
  ACK_TIMEOUT_MS: number;
}

function loadWorker(windows: FakeWindow[]): Worker {
  const listeners: Record<string, Listener> = {};
  const shown: Worker['shown'] = [];
  const scope = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: Listener) => {
      listeners[type] = fn;
    },
    registration: {
      showNotification: (title: string, options: Worker['shown'][number]['options']) => {
        shown.push({ title, options });
        return Promise.resolve();
      },
    },
    clients: {
      matchAll: () => Promise.resolve(windows),
      openWindow: () => Promise.resolve(null),
    },
  };
  const mod: { exports: Partial<Worker> } = { exports: {} };
  new Function('self', 'module', SOURCE)(scope, mod);
  return {
    listeners,
    shown,
    deliverRequest: mod.exports.deliverRequest!,
    REQUEST_MESSAGE: mod.exports.REQUEST_MESSAGE!,
    ACK_MESSAGE: mod.exports.ACK_MESSAGE!,
    ACK_TIMEOUT_MS: mod.exports.ACK_TIMEOUT_MS!,
  };
}

/**
 * Sends one push through an already loaded worker. Returns the promise the push handler gave to `waitUntil`. The caller
 * decides when to wait for it, so a test can move fake time first.
 */
function sendPush(worker: Worker, windows: FakeWindow[], text: string): Promise<unknown> {
  const pending: Promise<unknown>[] = [];
  for (const w of windows) {
    w.ackTarget = (id: string) => {
      // Asynchronous, as a message from a page is: the worker has registered the wait by then.
      queueMicrotask(() => worker.listeners['message']!({ data: { type: worker.ACK_MESSAGE, id } }));
    };
  }
  worker.listeners['push']!({
    data: { text: () => text },
    waitUntil: (p: Promise<unknown>) => pending.push(p),
  });
  return Promise.all(pending);
}

/** Loads a fresh worker and sends one push through it. */
function startPush(windows: FakeWindow[], text: string): { worker: Worker; done: Promise<unknown> } {
  const worker = loadWorker(windows);
  return { worker, done: sendPush(worker, windows, text) };
}

/** One push, waited for in full. Only for pushes that do not wait for an acknowledgement. */
async function firePush(windows: FakeWindow[], text: string): Promise<Worker> {
  const { worker, done } = startPush(windows, text);
  await done;
  return worker;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('push-sw.js: a visible Wallet window confirms the request', () => {
  it('shows no system notification when the visible window acknowledges the request', async () => {
    const visible = makeWindow('visible', { acks: true });
    const { worker, done } = startPush([visible], JSON.stringify({ url: LINK }));
    await done;

    expect(visible.posted).toHaveLength(1);
    expect(visible.posted[0]).toMatchObject({ type: 'ttt:request', url: LINK });
    expect(worker.shown).toHaveLength(0);
  });

  it('shows the notification when the visible window does not acknowledge within 2 seconds', async () => {
    vi.useFakeTimers();
    const visible = makeWindow('visible');
    const { worker, done } = startPush([visible], JSON.stringify({ url: LINK }));

    await vi.advanceTimersByTimeAsync(1_999);
    expect(worker.shown).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(worker.shown).toHaveLength(1);
    expect(worker.shown[0]?.title).toBe(ALERT_TEXT);
    expect(worker.shown[0]?.options.tag).toBe('ttt-approval');
    expect(worker.shown[0]?.options.data?.url).toBe(LINK);
  });

  it('shows the notification once, and not again when a late acknowledgement arrives', async () => {
    vi.useFakeTimers();
    const visible = makeWindow('visible');
    const { worker, done } = startPush([visible], JSON.stringify({ url: LINK }));
    await vi.advanceTimersByTimeAsync(2_000);
    await done;

    const late = visible.posted[0]!.id;
    worker.listeners['message']!({ data: { type: worker.ACK_MESSAGE, id: late } });
    await vi.advanceTimersByTimeAsync(0);
    expect(worker.shown).toHaveLength(1);
  });

  it('ignores an acknowledgement for another request, so the notification still shows on time', async () => {
    vi.useFakeTimers();
    const visible = makeWindow('visible');
    const { worker, done } = startPush([visible], JSON.stringify({ url: LINK }));
    worker.listeners['message']!({ data: { type: worker.ACK_MESSAGE, id: 'some-other-request' } });

    await vi.advanceTimersByTimeAsync(2_000);
    await done;
    expect(worker.shown).toHaveLength(1);
  });
});

describe('push-sw.js: no visible window, so the notification shows at once', () => {
  it('shows the system notification when no Wallet window is open', async () => {
    const w = await firePush([], JSON.stringify({ url: LINK }));

    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]?.options.data?.url).toBe(LINK);
  });

  it('shows the notification at once when the only window is hidden, and still tells that window', async () => {
    const hidden = makeWindow('hidden');
    const other = makeWindow('hidden');
    const w = await firePush([hidden, other], JSON.stringify({ url: LINK }));

    expect(hidden.posted).toHaveLength(1);
    expect(other.posted).toHaveLength(1);
    expect(w.shown).toHaveLength(1);
  });

  it('shows the notification at once when a visible window refuses the message', async () => {
    const broken = makeWindow('visible', { broken: true });
    const w = await firePush([broken], JSON.stringify({ url: LINK }));

    expect(w.shown).toHaveLength(1);
  });

  it('counts an acknowledgement from any window, so the Wallet alerts once and the worker stays quiet', async () => {
    const visible = makeWindow('visible');
    const hidden = makeWindow('hidden', { acks: true });
    const { worker, done } = startPush([visible, hidden], JSON.stringify({ url: LINK }));
    await done;
    expect(worker.shown).toHaveLength(0);
  });
});

describe('push-sw.js: one push, one notification at most', () => {
  it('posts to every window, and shows no notification when one visible window acknowledges', async () => {
    const acking = makeWindow('visible', { acks: true });
    const hidden = makeWindow('hidden');
    const other = makeWindow('visible');
    const { worker, done } = startPush([hidden, acking, other], JSON.stringify({ url: LINK }));
    await done;

    expect(hidden.posted).toHaveLength(1);
    expect(acking.posted).toHaveLength(1);
    expect(other.posted).toHaveLength(1);
    expect(worker.shown).toHaveLength(0);
  });

  it('gives each push its own request id', async () => {
    // One worker sends both pushes. Each new worker counts from 1, so two workers could issue the same id.
    const a = makeWindow('visible', { acks: true });
    const worker = loadWorker([a]);
    await sendPush(worker, [a], JSON.stringify({ url: LINK }));
    await sendPush(worker, [a], JSON.stringify({ url: LINK }));

    expect(a.posted).toHaveLength(2);
    expect(a.posted[0]!.id).not.toBe(a.posted[1]!.id);
  });

  it('shows one notification, never one per window, when nothing acknowledges', async () => {
    vi.useFakeTimers();
    const windows = [makeWindow('visible'), makeWindow('visible'), makeWindow('visible')];
    const { worker, done } = startPush(windows, JSON.stringify({ url: LINK }));
    await vi.advanceTimersByTimeAsync(2_000);
    await done;

    expect(worker.shown).toHaveLength(1);
  });
});

describe('push-sw.js: the URL in a push is never trusted', () => {
  it('posts only a same-origin URL, the root for a foreign one', async () => {
    const acking = makeWindow('visible', { acks: true });
    await startPush([acking], JSON.stringify({ url: 'https://evil.example/#/approve?id=x' })).done;

    expect(acking.posted[0]).toMatchObject({ type: 'ttt:request', url: `${ORIGIN}/` });
  });

  it('shows the fixed text with the root URL for malformed data', async () => {
    const w = await firePush([], '{nope');
    expect(w.shown[0]?.title).toBe(ALERT_TEXT);
    expect(w.shown[0]?.options.data?.url).toBe(`${ORIGIN}/`);
  });

  it('exports the message types and the timeout the Wallet and the tests rely on', async () => {
    const w = loadWorker([]);
    expect(w.REQUEST_MESSAGE).toBe('ttt:request');
    expect(w.ACK_MESSAGE).toBe('ttt:request-ack');
    expect(w.ACK_TIMEOUT_MS).toBe(2_000);
  });
});
