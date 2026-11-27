/**
 * The Library app (Requirement 3, Requirement 6.10, Requirement 9).
 *
 * Order of middleware on `/library/*`:
 *   1. outer middleware: opens the per-request scope, then adds `TTT-Challenge` to every paid-route 402
 *      and `TTT-Rejection` when a hook rejected; turns a facilitator outage into a friendly 503 with no content;
 *   2. the `@x402/hono` payment middleware (hooks: verification pipeline, settle gate);
 *   3. the content handlers, reached only after payment was verified.
 *
 * A page that is not served has no route: it answers 404, never 402.
 */
import type { FacilitatorClient } from '@x402/core/server';
import { Hono } from 'hono';
import { buildChallengeHeader } from './challenge.js';
import type { NonceBook } from './challenge.js';
import type { Config } from './config.js';
import { servedPages, servedShelfPages, SHELVES } from './content/load.js';
import type { Page, ShelfSlug } from './content/load.js';
import type { AcceptedPayloads } from './gatekeeper/accepted.js';
import type { Verifier } from './gatekeeper/verify.js';
import {
  canonicalPath,
  createPaymentLayer,
  FACILITATOR_DOWN_ERROR,
  requestScope,
} from './x402.js';
import type { DecisionEvent, RequestScope } from './x402.js';

export interface AppDeps {
  readonly config: Pick<Config, 'origin' | 'payTo' | 'network' | 'asset' | 'scheme'>;
  readonly pages: readonly Page[];
  readonly nonces: Pick<NonceBook, 'issue'>;
  readonly verifier: Pick<Verifier, 'verify'>;
  readonly accepted: Pick<AcceptedPayloads, 'consume'>;
  readonly facilitator: FacilitatorClient;
  /** Hook point for the Verification_Log (task 7.12). */
  readonly onDecision?: (event: DecisionEvent) => void;
  /**
   * Hook point for the free routes of the judges page, `/api/catalog` and `/api/log` (task 7.12).
   * Called before the Library middleware is mounted.
   */
  readonly registerFreeRoutes?: (app: Hono) => void;
}

const MARKDOWN_HEADERS = {
  'Content-Type': 'text/markdown; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'private, no-store',
} as const;

const SEPARATOR = '\n\n---\n\n';

/** One page as Markdown: its title as a heading, then its body. */
function pageMarkdown(page: Page): string {
  return `# ${page.title}\n\n${page.body.trim()}\n`;
}

function notebookMarkdown(shelf: ShelfSlug, pages: readonly Page[]): string {
  const title = SHELVES.find((s) => s.slug === shelf)?.title ?? shelf;
  const body = servedShelfPages(pages, shelf).map((p) => pageMarkdown(p).trimEnd());
  return `# ${title}\n\n${body.join(SEPARATOR)}\n`;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();

  // Free routes. /healthz is minimal on purpose.
  app.get('/healthz', (c) => c.json({ ok: true }));
  deps.registerFreeRoutes?.(app);

  const layer = createPaymentLayer({
    config: deps.config,
    pages: deps.pages,
    facilitator: deps.facilitator,
    verifier: deps.verifier,
    accepted: deps.accepted,
    ...(deps.onDecision === undefined ? {} : { onDecision: deps.onDecision }),
  });

  // 1. Outer middleware.
  app.use('/library/*', async (c, next) => {
    const scope: RequestScope = {};
    await requestScope.run(scope, next);

    c.res.headers.set('X-Content-Type-Options', 'nosniff');
    if (!layer.table.has(canonicalPath(c.req.path))) return;

    if (scope.facilitatorDown === true) {
      // A facilitator outage: a friendly error and no content.
      c.res = c.json({ error: FACILITATOR_DOWN_ERROR }, 503);
      c.res.headers.delete('PAYMENT-REQUIRED');
      c.res.headers.delete('PAYMENT-RESPONSE');
      c.res.headers.set('Cache-Control', 'no-store');
      return;
    }
    if (c.res.status !== 402) return;

    const challenge = deps.nonces.issue();
    c.res.headers.set(
      'TTT-Challenge',
      buildChallengeHeader({ aud: deps.config.origin, nonce: challenge.nonce, exp: challenge.exp }),
    );
    // `rejection` is a code of the closed list: the hooks set it only from `rejectionFor`.
    if (scope.rejection !== undefined) c.res.headers.set('TTT-Rejection', scope.rejection);
  });

  // 2. Payment middleware, only when something is for sale.
  if (layer.middleware !== undefined) app.use('/library/*', layer.middleware);

  // 3. Content. Only reviewed pages are in these maps; a match needs the canonical path too.
  const pageByPath = new Map<string, Page>();
  for (const p of servedPages(deps.pages)) pageByPath.set(`/library/${p.shelf}/${p.slug}`, p);
  const notebookByPath = new Map<string, string>();
  for (const [path, entry] of layer.table) {
    if (entry.kind === 'notebook') notebookByPath.set(path, notebookMarkdown(entry.shelf, deps.pages));
  }

  const serve = (text: string | undefined, rawPath: string): Response => {
    // Defense in depth: the handler answers only when the path is already canonical, so it can never
    // match a path the payment middleware did not.
    if (text === undefined || canonicalPath(rawPath) !== rawPath) return notFound();
    return new Response(text, { status: 200, headers: MARKDOWN_HEADERS });
  };

  app.get('/library/:shelf/:slug', (c) => {
    const path = c.req.path;
    const page = pageByPath.get(path);
    return serve(page === undefined ? undefined : pageMarkdown(page), path);
  });
  app.get('/library/:shelf', (c) => {
    const path = c.req.path;
    return serve(notebookByPath.get(path), path);
  });

  app.notFound(() => notFound());
  return app;
}

function notFound(): Response {
  return new Response(JSON.stringify({ error: 'not_found: Nothing on this shelf. Try the desk at the front.' }), {
    status: 404,
    headers: { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' },
  });
}
