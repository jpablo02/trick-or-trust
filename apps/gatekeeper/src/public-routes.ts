import type { Context, Hono } from 'hono';

import { buildCatalog, type Page } from './content/load.js';
import type { VerificationLog } from './log.js';
import { renderJudgesPage } from './pages/html.js';
import { THEME_CSS } from './pages/theme.css.js';

/** Price of one Page and of one Notebook, in Base_Units (Requirements 3.1, 10.1). */
export const PAGE_PRICE = 10_000;
export const NOTEBOOK_PRICE = 30_000;

export const CSP = "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export interface PublicRoutesDeps {
  readonly origin: string;
  readonly network: string;
  readonly asset: string;
  /** All loaded pages (reviewed or not). The catalog never holds a body. */
  readonly pages: readonly Page[];
  readonly log: VerificationLog;
}

/** JSON of `/api/catalog`: shelves, pages, prices, locked flags and sources. No body text. */
export function catalogJson(deps: Pick<PublicRoutesDeps, 'pages'>) {
  const catalog = buildCatalog(deps.pages);
  return {
    pagePrice: PAGE_PRICE,
    notebookPrice: NOTEBOOK_PRICE,
    shelves: catalog.shelves.map((s) => ({
      slug: s.slug,
      title: s.title,
      notebook: { price: NOTEBOOK_PRICE, locked: s.pages.length > 0, served: s.pages.length > 0 },
      pages: s.pages.map((p) => ({
        slug: p.slug,
        title: p.title,
        summary: p.summary,
        price: PAGE_PRICE,
        locked: true,
        served: true,
        sources: p.sources.map((x) => ({ file: x.file, where: x.where })),
      })),
      notYetOnShelf: s.notYetOnShelf.map((p) => ({ slug: p.slug, title: p.title, served: false, locked: false })),
    })),
  };
}

function secure(c: Context, contentType: string): void {
  c.header('Content-Type', contentType);
  c.header('Content-Security-Policy', CSP);
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Cache-Control', 'no-store');
}

/** Registers the free routes. Each handler sets its own headers, so no middleware touches the paid routes. */
export function registerPublicRoutes(app: Hono, deps: PublicRoutesDeps): void {
  app.get('/', (c) => {
    secure(c, 'text/html; charset=utf-8');
    const catalog = buildCatalog(deps.pages);
    return c.body(
      renderJudgesPage({
        origin: deps.origin,
        network: deps.network,
        asset: deps.asset,
        pagePrice: PAGE_PRICE,
        notebookPrice: NOTEBOOK_PRICE,
        shelves: catalog.shelves,
        log: deps.log.list(),
        logSize: deps.log.size,
      }),
    );
  });

  app.get('/static/theme.css', (c) => {
    secure(c, 'text/css; charset=utf-8');
    c.header('Cache-Control', 'public, max-age=300');
    return c.body(THEME_CSS);
  });

  app.get('/api/catalog', (c) => {
    secure(c, 'application/json; charset=utf-8');
    return c.body(JSON.stringify(catalogJson(deps)));
  });

  app.get('/api/log', (c) => {
    secure(c, 'application/json; charset=utf-8');
    return c.body(JSON.stringify({ size: deps.log.size, entries: deps.log.list() }));
  });

  app.get('/healthz', (c) => {
    secure(c, 'application/json; charset=utf-8');
    return c.body(JSON.stringify({ ok: true }));
  });
}
