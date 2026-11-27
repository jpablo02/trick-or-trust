import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import type { Context, Handler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { registerAuthRoutes } from './auth.js';
import type { Deps } from './deps.js';
import { OAuthError, errorBody, statusFor } from './errors.js';
import type { ErrorCode } from './errors.js';
import { MAX_BODY } from './constants.js';
import { authServerMetadata, issuerMetadata, registryKeyDoc } from './metadata.js';
import { registerCredentialRoute } from './credential.js';
import { registerNonceRoute } from './nonce.js';
import { renderSignIn } from './pages.js';
import { registerTokenRoute } from './token.js';
import { StoreFullError } from './store.js';
import { MAX_REVOCATION_BODY, REVOCATIONS_PATH, registerRevocationRoutes } from './revocations.js';

export const CSP =
  "default-src 'none'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export type HttpMethod = 'GET' | 'POST' | 'PUT';

export type LogFn = (line: string) => void;

export interface AppOptions {
  /** Receives one line per request: method, path and status only. Defaults to console.log. */
  log?: LogFn;
}

/** Routes the Wallet calls from the browser. Sign-in pages, /auth/* and /offer/refresh never get CORS headers. */
export const CORS_PATHS: ReadonlySet<string> = new Set([
  '/.well-known/openid-credential-issuer',
  '/.well-known/oauth-authorization-server',
  '/registry-key',
  '/nonce',
  '/token',
  '/credential',
  '/v1/revocations',
]);

/** Used only when src/static/theme.css cannot be found next to the module or in ../src/static. */
const FALLBACK_CSS = 'body{font-family:system-ui,sans-serif;background:#1b1026;color:#f5e9ff;margin:0}';

let cachedCss: string | undefined;

/** Reads the theme from src/static (running from src) or dist/static (copied at build), or ../src/static from dist. */
export function loadThemeCss(): string {
  if (cachedCss !== undefined) return cachedCss;
  const candidates = ['./static/theme.css', '../src/static/theme.css'];
  for (const rel of candidates) {
    try {
      cachedCss = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
      return cachedCss;
    } catch {
      // try the next candidate
    }
  }
  cachedCss = FALLBACK_CSS;
  return cachedCss;
}

/** True for failures of the issuance store (capacity or write errors) that must map to 503. */
export function isStoreFailure(err: unknown): boolean {
  return err instanceof StoreFullError;
}

export function jsonError(
  c: Context,
  code: ErrorCode,
  description: string,
  extra?: Record<string, unknown>,
): Response {
  return c.json(errorBody(code, description, extra), statusFor(code) as 400);
}

/** Response for a store failure on routes where the design says 503 `temporarily_unavailable`. */
export function storeUnavailable(c: Context): Response {
  return jsonError(c, 'temporarily_unavailable', 'The service is busy. Try again later.');
}

/**
 * Route table: every known path with the methods it accepts. Later tasks add
 * routes through `route()` inside `createApp`, so 405 + Allow stays in sync.
 */
export function createApp(deps: Deps, options: AppOptions = {}): Hono {
  const app = new Hono();
  const log: LogFn = options.log ?? ((line) => console.log(line));
  const table = new Map<string, Set<HttpMethod>>();

  function route(method: HttpMethod, path: string, handler: Handler): void {
    const methods = table.get(path) ?? new Set<HttpMethod>();
    methods.add(method);
    table.set(path, methods);
    if (method === 'GET') app.get(path, handler);
    else if (method === 'PUT') app.put(path, handler);
    else app.post(path, handler);
  }

  // Logger: method, path and final status only. No headers, bodies, query or addresses.
  app.use('*', async (c, next) => {
    await next();
    log(`${c.req.method} ${new URL(c.req.url).pathname} ${c.res.status}`);
  });

  // CORS only for exact allow-list matches on the Wallet routes; otherwise no CORS header is emitted.
  const allowed = new Set(deps.config.allowedOrigins);
  const corsMiddleware = cors({
    origin: (origin) => (allowed.has(origin) ? origin : null),
    allowMethods: ['GET', 'POST', 'PUT', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
    maxAge: 600,
  });
  app.use('*', (c, next) => {
    const origin = c.req.header('Origin');
    return origin !== undefined && allowed.has(origin) && CORS_PATHS.has(new URL(c.req.url).pathname)
      ? corsMiddleware(c, next)
      : next();
  });

  // Security headers on every response, including errors.
  app.use('*', async (c, next) => {
    await next();
    c.res.headers.set('Content-Security-Policy', CSP);
    c.res.headers.set('X-Content-Type-Options', 'nosniff');
    c.res.headers.set('Referrer-Policy', 'no-referrer');
  });

  const defaultLimit = bodyLimit({
    maxSize: MAX_BODY,
    onError: (c) => jsonError(c, 'payload_too_large', 'Request body is too large.'),
  });
  const revocationLimit = bodyLimit({
    maxSize: MAX_REVOCATION_BODY,
    onError: (c) => jsonError(c, 'payload_too_large', 'Request body is too large.'),
  });
  // Only the revocation list upload may exceed 16 KiB (up to 100 KiB).
  app.use('*', (c, next) =>
    c.req.method === 'PUT' && new URL(c.req.url).pathname === REVOCATIONS_PATH
      ? revocationLimit(c, next)
      : defaultLimit(c, next),
  );

  app.onError((err, c) => {
    if (err instanceof OAuthError) {
      return c.json(err.body(), err.status as 400);
    }
    // Generic body: no message, no stack.
    return jsonError(c, 'server_error', 'Internal server error.');
  });

  app.notFound((c) => {
    const path = new URL(c.req.url).pathname;
    const methods = table.get(path);
    if (methods !== undefined) {
      const allow = [...methods, ...(methods.has('GET') ? ['HEAD'] : [])].join(', ');
      const res = jsonError(c, 'method_not_allowed', 'Method not allowed for this path.');
      res.headers.set('Allow', allow);
      return res;
    }
    return jsonError(c, 'not_found', 'Not found.');
  });

  // Pages and static assets
  route('GET', '/static/theme.css', (c) =>
    c.body(loadThemeCss(), 200, {
      'Content-Type': 'text/css; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    }),
  );
  route('GET', '/', (c) => c.html(renderSignIn()));

  // Metadata
  const { baseUrl } = deps.config;
  route('GET', '/.well-known/openid-credential-issuer', (c) => c.json(issuerMetadata(baseUrl)));
  route('GET', '/.well-known/oauth-authorization-server', (c) => c.json(authServerMetadata(baseUrl)));
  route('GET', '/registry-key', (c) => c.json(registryKeyDoc(deps.config)));

  registerAuthRoutes(route, deps);
  registerTokenRoute(route, deps);
  registerNonceRoute(route, deps);
  registerCredentialRoute(route, deps);
  registerRevocationRoutes(route, deps);

  return app;
}
