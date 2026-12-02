import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The worker is plain JS loaded with importScripts. The same file runs here with a fake `self`.
const SOURCE = readFileSync(new URL('../../public/push-sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://wallet.example';
const LINK = `${ORIGIN}/#/approve?relay=https%3A%2F%2Frelay.example&id=abc`;
const ALERT_TEXT = 'Your agent is waiting for your signature';

interface Posted {
  type: string;
  url: string;
}

interface FakeWindow {
  visibilityState: 'visible' | 'hidden';
  posted: Posted[];
  /** Throws on postMessage, as a window that closed after it was listed does. */
  broken?: boolean;
  postMessage: (message: Posted) => void;
}

function makeWindow(visibilityState: 'visible' | 'hidden', broken = false): FakeWindow {
  const w: FakeWindow = {
    visibilityState,
    posted: [],
    broken,
    postMessage: (message: Posted) => {
      if (w.broken === true) throw new Error('closed');
      w.posted.push(message);
    },
  };
  return w;
}

interface Worker {
  listeners: Record<string, (event: unknown) => void>;
  shown: Array<{ title: string; options: { tag?: string; data?: { url: string } } }>;
  deliverRequest: (sw: unknown, url: string) => Promise<unknown>;
  REQUEST_MESSAGE: string;
}

function loadWorker(windows: FakeWindow[]): Worker {
  const listeners: Record<string, (event: unknown) => void> = {};
  const shown: Worker['shown'] = [];
  const scope = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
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
  };
}

/** Fires one push with the given data, the way the browser does, and waits for the handler. */
async function firePush(windows: FakeWindow[], text: string): Promise<Worker> {
  const w = loadWorker(windows);
  const pending: Promise<unknown>[] = [];
  w.listeners['push']!({
    data: { text: () => text },
    waitUntil: (p: Promise<unknown>) => pending.push(p),
  });
  await Promise.all(pending);
  return w;
}

describe('push-sw.js: a new request while the Wallet is open', () => {
  it('posts the request to an open window and shows no system notification when it is visible', async () => {
    const visible = makeWindow('visible');
    const w = await firePush([visible], JSON.stringify({ url: LINK }));

    expect(visible.posted).toEqual([{ type: 'ttt:request', url: LINK }]);
    expect(w.shown).toHaveLength(0);
  });

  it('posts the request to every open window and shows one notification when none is visible', async () => {
    const hidden = makeWindow('hidden');
    const other = makeWindow('hidden');
    const w = await firePush([hidden, other], JSON.stringify({ url: LINK }));

    expect(hidden.posted).toEqual([{ type: 'ttt:request', url: LINK }]);
    expect(other.posted).toEqual([{ type: 'ttt:request', url: LINK }]);
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]?.title).toBe(ALERT_TEXT);
    expect(w.shown[0]?.options.tag).toBe('ttt-approval');
  });

  it('shows no system notification when one window is visible and another is hidden', async () => {
    const visible = makeWindow('visible');
    const hidden = makeWindow('hidden');
    const w = await firePush([hidden, visible], JSON.stringify({ url: LINK }));

    expect(visible.posted).toHaveLength(1);
    expect(hidden.posted).toHaveLength(1);
    expect(w.shown).toHaveLength(0);
  });

  it('shows the system notification as before when no Wallet window is open', async () => {
    const w = await firePush([], JSON.stringify({ url: LINK }));

    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]?.options.data?.url).toBe(LINK);
  });

  it('shows one notification, never one per window, for one push', async () => {
    const windows = [makeWindow('hidden'), makeWindow('hidden'), makeWindow('hidden')];
    const w = await firePush(windows, JSON.stringify({ url: LINK }));

    expect(w.shown).toHaveLength(1);
    for (const win of windows) expect(win.posted).toHaveLength(1);
  });

  it('treats a window that refuses the message as not visible, so the notification still shows', async () => {
    const broken = makeWindow('visible', true);
    const w = await firePush([broken], JSON.stringify({ url: LINK }));

    expect(w.shown).toHaveLength(1);
  });

  it('posts only a same-origin URL, the root for a foreign one', async () => {
    const visible = makeWindow('visible');
    await firePush([visible], JSON.stringify({ url: 'https://evil.example/#/approve?id=x' }));

    expect(visible.posted).toEqual([{ type: 'ttt:request', url: `${ORIGIN}/` }]);
  });

  it('exports the message type the Wallet listens for', async () => {
    const w = loadWorker([]);
    expect(w.REQUEST_MESSAGE).toBe('ttt:request');
  });
});
