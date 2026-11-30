import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

const SOURCE = readFileSync(new URL('../../public/push-sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://wallet.example';
const ALERT_TEXT = 'Your agent is waiting for your signature';

type Listener = (event: unknown) => void;
interface Shown {
  title: string;
  options: { body?: string; tag?: string; data?: { url: string } };
}
interface FakeClient {
  url: string;
  focus: () => Promise<FakeClient>;
  navigate: (url: string) => Promise<unknown>;
  focused: boolean;
  navigated: string[];
}

function makeClient(url: string): FakeClient {
  const c: FakeClient = {
    url,
    focused: false,
    navigated: [],
    focus: () => {
      c.focused = true;
      return Promise.resolve(c);
    },
    navigate: (u: string) => {
      c.navigated.push(u);
      return Promise.resolve(c);
    },
  };
  return c;
}

function loadWorker(clientList: FakeClient[] = []) {
  const listeners: Record<string, Listener> = {};
  const shown: Shown[] = [];
  const opened: string[] = [];
  const scope = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: Listener) => {
      listeners[type] = fn;
    },
    registration: {
      showNotification: (title: string, options: Shown['options']) => {
        shown.push({ title, options });
        return Promise.resolve();
      },
    },
    clients: {
      matchAll: () => Promise.resolve(clientList),
      openWindow: (url: string) => {
        opened.push(url);
        return Promise.resolve(null);
      },
    },
  };
  const mod: { exports: { safeTarget?: (raw: unknown, origin: string) => string } } = { exports: {} };
  new Function('self', 'module', SOURCE)(scope, mod);
  return { listeners, shown, opened, safeTarget: mod.exports.safeTarget! };
}

async function firePush(text: string | null) {
  const w = loadWorker();
  const pending: Promise<unknown>[] = [];
  w.listeners.push!({
    data: text === null ? null : { text: () => text },
    waitUntil: (p: Promise<unknown>) => pending.push(p),
  });
  await Promise.all(pending);
  return w.shown;
}

async function fireClick(data: unknown, clientList: FakeClient[]) {
  const w = loadWorker(clientList);
  const pending: Promise<unknown>[] = [];
  let closed = false;
  w.listeners.notificationclick!({
    notification: { data, close: () => (closed = true) },
    waitUntil: (p: Promise<unknown>) => pending.push(p),
  });
  await Promise.all(pending);
  return { closed, opened: w.opened };
}

describe('push-sw.js', () => {
  it('shows the fixed text with the same-origin url', async () => {
    const shown = await firePush(JSON.stringify({ url: `${ORIGIN}/approve#x`, title: 'evil' }));
    expect(shown).toHaveLength(1);
    expect(shown[0]!.title).toBe(ALERT_TEXT);
    expect(shown[0]!.options.body).toBe('');
    expect(shown[0]!.options.tag).toBe('ttt-approval');
    expect(shown[0]!.options.data!.url).toBe(`${ORIGIN}/approve#x`);
  });

  it('falls back to the root for malformed JSON, missing data and foreign urls', async () => {
    for (const text of ['{nope', '{}', JSON.stringify({ url: 'https://evil.example/' }), null]) {
      const shown = await firePush(text);
      expect(shown[0]!.options.data!.url).toBe(`${ORIGIN}/`);
    }
  });

  it('click closes the notification and opens a window when none exists', async () => {
    const r = await fireClick({ url: `${ORIGIN}/a` }, []);
    expect(r.closed).toBe(true);
    expect(r.opened).toEqual([`${ORIGIN}/a`]);
  });

  it('click focuses and navigates an existing Wallet client', async () => {
    const other = makeClient('https://other.example/');
    const mine = makeClient(`${ORIGIN}/home`);
    const r = await fireClick({ url: `${ORIGIN}/a` }, [other, mine]);
    expect(r.opened).toEqual([]);
    expect(other.focused).toBe(false);
    expect(mine.focused).toBe(true);
    expect(mine.navigated).toEqual([`${ORIGIN}/a`]);
  });

  it.each(['missing', 'rejects', 'null'] as const)('click opens a window when navigate is %s', async (mode) => {
    const mine = makeClient(`${ORIGIN}/home`);
    if (mode === 'missing') (mine as { navigate?: unknown }).navigate = undefined;
    if (mode === 'rejects') mine.navigate = () => Promise.reject(new Error('not controlled'));
    if (mode === 'null') mine.navigate = () => Promise.resolve(null);
    const r = await fireClick({ url: `${ORIGIN}/a` }, [mine]);
    expect(r.opened).toEqual([`${ORIGIN}/a`]);
  });

  it('click with foreign or missing data opens the root', async () => {
    expect((await fireClick({ url: 'https://evil.example/' }, [])).opened).toEqual([`${ORIGIN}/`]);
    expect((await fireClick(undefined, [])).opened).toEqual([`${ORIGIN}/`]);
  });
});

describe('push-sw.js properties', () => {
  // Feature: wallet-push, Property 7: Service worker never trusts push data
  it('Property 7: shown text is fixed whatever the push data says', async () => {
    const pushData = fc.oneof(
      fc.string(),
      fc.json(),
      fc.record({ url: fc.string(), title: fc.string(), body: fc.string() }).map((o) => JSON.stringify(o)),
    );
    await fc.assert(
      fc.asyncProperty(pushData, async (text) => {
        const shown = await firePush(text);
        expect(shown).toHaveLength(1);
        expect(shown[0]!.title).toBe(ALERT_TEXT);
        expect(shown[0]!.options.body).toBe('');
        expect(new URL(shown[0]!.options.data!.url).origin).toBe(ORIGIN);
      }),
      { numRuns: 100 },
    );
  });

  // Feature: wallet-push, Property 7: Service worker never trusts push data
  it('Property 7: safeTarget returns the text only for same-origin urls', () => {
    const { safeTarget } = loadWorker();
    const urlText = fc.oneof(
      fc.string(),
      fc.webUrl(),
      fc.webPath().map((p) => `${ORIGIN}${p}`),
      fc.webPath().map((p) => `${ORIGIN}.evil.example${p}`),
    );
    fc.assert(
      fc.property(urlText, (raw) => {
        let same = false;
        try {
          same = new URL(raw).origin === ORIGIN;
        } catch {
          same = false;
        }
        expect(safeTarget(raw, ORIGIN)).toBe(same ? raw : `${ORIGIN}/`);
      }),
      { numRuns: 200 },
    );
  });
});
