import { Hono } from 'hono';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { Page } from './content/load.js';
import { LOG_DEFAULT_SIZE, LOG_MAX_SIZE, clampLogSize, createVerificationLog, type LogEntry } from './log.js';
import { CSP, registerPublicRoutes } from './public-routes.js';
import { THEME_CSS } from './pages/theme.css.js';

const pages: Page[] = [
  { slug: 'a', shelf: 'lab-notes', title: 'A <b>', summary: 's', sources: [{ file: 'docs/x.md', where: 'H' }], reviewed: true, body: 'SECRET BODY' },
  { slug: 'b', shelf: 'lab-notes', title: 'B', summary: 's', sources: [{ file: 'docs/x.md', where: 'H' }], reviewed: false, body: 'HIDDEN' },
];

const entry = (n: number, over: Partial<LogEntry> = {}): LogEntry => ({
  at: 1_700_000_000_000 + n,
  outcome: 'accepted',
  kind: 'page',
  shelf: 'lab-notes',
  amount: 10000,
  approved: false,
  ...over,
});

function setup(size?: number) {
  const log = createVerificationLog(size);
  const app = new Hono();
  registerPublicRoutes(app, { origin: 'https://lib.example', network: 'eip155:84532', asset: '0xabc', pages, log });
  return { app, log };
}

describe('public routes', () => {
  it('serves the page with the security headers', async () => {
    const { app } = setup();
    for (const path of ['/', '/static/theme.css', '/api/catalog', '/api/log', '/healthz']) {
      const res = await app.request(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-security-policy'), path).toBe(CSP);
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(res.headers.get('referrer-policy'), path).toBe('no-referrer');
    }
    expect(CSP).toBe("default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  });

  it('catalog has prices, locked flags and sources but no body', async () => {
    const { app } = setup();
    const text = await (await app.request('/api/catalog')).text();
    expect(text).not.toContain('SECRET BODY');
    expect(text).not.toContain('HIDDEN');
    const json = JSON.parse(text) as { shelves: { pages: { price: number; locked: boolean; sources: unknown[] }[]; notebook: { price: number } }[] };
    expect(json.shelves[0]?.pages[0]).toMatchObject({ price: 10000, locked: true });
    expect(json.shelves[0]?.notebook.price).toBe(30000);
    expect(json.shelves[0]?.pages[0]?.sources.length).toBe(1);
  });

  it('healthz is exactly { ok: true }', async () => {
    const { app } = setup();
    expect(await (await app.request('/healthz')).json()).toEqual({ ok: true });
  });

  it('page escapes titles and lists the log newest first', async () => {
    const { app, log } = setup();
    log.record(entry(1));
    log.record(entry(2, { outcome: 'rejected', code: 'revoked' }));
    const html = await (await app.request('/')).text();
    expect(html).toContain('A &lt;b&gt;');
    expect(html.indexOf('revoked')).toBeGreaterThan(-1);
    const body = (await (await app.request('/api/log')).json()) as { entries: LogEntry[] };
    expect(body.entries.map((e) => e.at)).toEqual([1_700_000_000_002, 1_700_000_000_001]);
  });

  it('stylesheet has the named variables and classes and no external reference', () => {
    for (const name of ['--color-bg', '--color-text', '--color-accent', '--space-1', '--space-4', '--font-body', '.shelf', '.page', '.price', '.locked', '.log', '.art-slot']) {
      expect(THEME_CSS).toContain(name);
    }
    expect(THEME_CSS).not.toMatch(/url\(|@import|@font-face|https?:/);
  });
});

describe('Verification log', () => {
  it('clamps the size to 50 default and 500 max', () => {
    expect(clampLogSize(undefined)).toBe(LOG_DEFAULT_SIZE);
    expect(clampLogSize(0)).toBe(LOG_DEFAULT_SIZE);
    expect(clampLogSize(100_000)).toBe(LOG_MAX_SIZE);
  });

  it('keeps only the newest entries and only the known fields', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20 }), fc.integer({ min: 0, max: 60 }), (size, n) => {
        const log = createVerificationLog(size);
        for (let i = 0; i < n; i++) log.record(entry(i));
        const list = log.list();
        expect(list.length).toBe(Math.min(size, n));
        if (n > 0) expect(list[0]?.at).toBe(1_700_000_000_000 + n - 1);
      }),
      { numRuns: 100 },
    );
    const log = createVerificationLog(5);
    log.record({ ...entry(1), payer: '0xabc', nonce: 'n', code: 'not-a-code' } as unknown as LogEntry);
    expect(Object.keys(log.list()[0] ?? {}).sort()).toEqual(['amount', 'approved', 'at', 'kind', 'outcome', 'shelf']);
  });
});
