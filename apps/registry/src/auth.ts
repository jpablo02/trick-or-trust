import type { Context, Handler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { PRE_AUTH_TTL_MS, SESSION_TTL_MS, STATE_TTL_MS } from './constants.js';
import type { Deps } from './deps.js';
import { randomToken } from './errors.js';
import type { ErrorCode } from './errors.js';
import { deriveVerifiedName } from './github.js';
import { buildOffer, offerLink } from './offer.js';
import { renderError, renderOffer } from './pages.js';
import { StoreFullError } from './store.js';
import type { BrowserSession } from './store.js';

export const SESSION_COOKIE = 'tot_sid';

type RouteFn = (method: 'GET' | 'POST', path: string, handler: Handler) => void;

interface PageError {
  status: 400 | 502 | 503;
  code: ErrorCode;
  title: string;
  message: string;
}

const ERR_STATE: PageError = {
  status: 400,
  code: 'invalid_state',
  title: 'This sign-in link ran away',
  message: 'Your sign-in session is missing, used or too old. Please start again.',
};
const ERR_GITHUB: PageError = {
  status: 502,
  code: 'access_denied',
  title: 'GitHub said no',
  message: 'We could not sign you in with GitHub. Please try again.',
};
const ERR_NAME: PageError = {
  status: 400,
  code: 'access_denied',
  title: 'We could not read your name',
  message: 'Your GitHub profile has no usable name. Add one and try again.',
};
const ERR_BUSY: PageError = {
  status: 503,
  code: 'temporarily_unavailable',
  title: 'The ghosts are busy',
  message: 'The service is busy right now. Please try again in a moment.',
};

/**
 * Friendly HTML error page. The machine-readable code is exposed in the
 * `X-Error-Code` header so clients and tests can tell failures apart.
 */
function errorPage(c: Context, e: PageError): Response {
  c.header('Cache-Control', 'no-store');
  c.header('X-Error-Code', e.code);
  return c.html(renderError(e.title, e.message), e.status);
}

export function registerAuthRoutes(route: RouteFn, deps: Deps): void {
  const { config, clock, random, store, github } = deps;
  const redirectUri = `${config.baseUrl}/auth/github/callback`;

  /** Creates a new Pre_Authorized_Code for the session and renders the offer page. */
  async function offerPage(c: Context, sid: string, name: string): Promise<Response> {
    const code = randomToken(random);
    const expiresAt = clock() + PRE_AUTH_TTL_MS;
    await store.putPreAuthCode({ code, sid, name, expiresAt });
    const link = offerLink(buildOffer(config.baseUrl, code));
    const html = await renderOffer({ name, link, remainingMs: expiresAt - clock() });
    c.header('Cache-Control', 'no-store');
    return c.html(html);
  }

  async function guarded(c: Context, fn: () => Promise<Response>): Promise<Response> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof StoreFullError) {
        return errorPage(c, ERR_BUSY);
      }
      throw err;
    }
  }

  route('GET', '/auth/github', (c) =>
    guarded(c, async () => {
      const sid = randomToken(random);
      const state = randomToken(random);
      const now = clock();
      await store.putSession({ sid, expiresAt: now + SESSION_TTL_MS });
      await store.putOAuthState({ state, sid, expiresAt: now + STATE_TTL_MS });
      setCookie(c, SESSION_COOKIE, sid, {
        httpOnly: true,
        sameSite: 'Lax',
        path: '/',
        secure: config.secureCookies,
      });
      c.header('Cache-Control', 'no-store');
      return c.redirect(github.authorizeUrl(state, redirectUri), 302);
    }),
  );

  route('GET', '/auth/github/callback', (c) =>
    guarded(c, async () => {
      const sid = getCookie(c, SESSION_COOKIE);
      const state = c.req.query('state');
      if (sid === undefined || sid === '' || state === undefined || state === '') {
        return errorPage(c, ERR_STATE);
      }
      const session = await store.getSession(sid);
      if (session === undefined || !(await store.consumeOAuthState(state, sid))) {
        return errorPage(c, ERR_STATE);
      }

      const code = c.req.query('code');
      if (c.req.query('error') !== undefined || code === undefined || code === '') {
        return errorPage(c, ERR_GITHUB);
      }
      let profile;
      try {
        profile = await github.fetchProfile(code, redirectUri);
      } catch {
        return errorPage(c, ERR_GITHUB);
      }
      const name = deriveVerifiedName(profile);
      if (!name.ok) return errorPage(c, ERR_NAME);

      const updated: BrowserSession = { ...session, name: name.value };
      await store.putSession(updated);
      return offerPage(c, sid, name.value);
    }),
  );

  route('POST', '/offer/refresh', (c) =>
    guarded(c, async () => {
      const sid = getCookie(c, SESSION_COOKIE);
      if (sid === undefined || sid === '') return errorPage(c, ERR_STATE);
      const session = await store.getSession(sid);
      if (session === undefined || session.name === undefined) return errorPage(c, ERR_STATE);
      return offerPage(c, sid, session.name);
    }),
  );
}
