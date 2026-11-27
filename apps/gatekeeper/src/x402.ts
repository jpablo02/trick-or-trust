/**
 * x402 wiring of the Library (Requirement 3, Requirement 6.1, 6.2, 6.10, 6.12).
 *
 * - One `x402ResourceServer` with the exact EVM scheme for the Allowed_Network only.
 * - `onBeforeVerify` runs the verification pipeline (`gatekeeper/verify.ts`) and aborts on any rejection,
 *   before the facilitator sees the payment. `onBeforeSettle` aborts a payload that the pipeline did not accept.
 * - One concrete route per reviewed page (10000) and per shelf with a reviewed page (30000).
 *   Nothing else is paid: an unreviewed or unknown page has no route (404, never 402).
 *
 * The hooks reach the Hono layer through an `AsyncLocalStorage` scope (`requestScope`), set up per request by the
 * outer middleware in `app.ts`.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { HTTPFacilitatorClient, x402HTTPResourceServer, x402ResourceServer } from '@x402/core/server';
import type { BeforeSettleHook, BeforeVerifyHook, FacilitatorClient, RouteConfig } from '@x402/core/server';
import { ExactEvmScheme } from '@x402/evm/exact/server';
import { paymentMiddlewareFromHTTPServer } from '@x402/hono';
import type { MiddlewareHandler } from 'hono';
import type { Config } from './config.js';
import { routePaths, servedPages, SHELVES } from './content/load.js';
import type { Page, ShelfSlug } from './content/load.js';
import type { AcceptedPayloads } from './gatekeeper/accepted.js';
import { readPayloadFacts } from './gatekeeper/payload.js';
import type { Verifier } from './gatekeeper/verify.js';
import { rejectionFor, rejectionForCode } from './reject.js';
import type { Rejection, RejectionCode } from './reject.js';

/** Prices in USDC base units (6 decimals): 0.01 and 0.03 test USDC. */
export const PAGE_PRICE = 10_000;
export const NOTEBOOK_PRICE = 30_000;

/** Shown when the facilitator cannot be reached. No content is served. */
export const FACILITATOR_DOWN_CODE = 'facilitator_unavailable';
export const FACILITATOR_DOWN_MESSAGE = 'The lab\u2019s coin counter is not answering. Try again in a moment.';
export const FACILITATOR_DOWN_ERROR = `${FACILITATOR_DOWN_CODE}: ${FACILITATOR_DOWN_MESSAGE}`;

/** Per-request scope shared between the hooks and the outer Hono middleware. */
export interface RequestScope {
  /** Code of the rejection the hook produced, for the `TTT-Rejection` header. */
  rejection?: RejectionCode;
  /** True when a facilitator call failed during this request. */
  facilitatorDown?: boolean;
}

export const requestScope = new AsyncLocalStorage<RequestScope>();

export type PaidKind = 'page' | 'notebook';

export interface PriceEntry {
  readonly kind: PaidKind;
  readonly shelf: ShelfSlug;
  readonly price: number;
}

/** What the pipeline decided, for the Verification_Log (task 7.12 feeds the log from this). */
export interface DecisionEvent {
  readonly outcome: 'accepted' | 'rejected';
  readonly code?: RejectionCode;
  readonly kind: PaidKind;
  readonly shelf: ShelfSlug;
  readonly amount: number;
  readonly approved: boolean;
}

/** Path as the x402 matcher sees it: decoded per segment, repeated slashes collapsed, no trailing slash. */
export function canonicalPath(path: string): string {
  const noQuery = path.split(/[?#]/)[0] ?? '';
  const decoded = noQuery
    .split('/')
    .map((segment) => {
      try {
        return decodeURIComponent(segment).replace(/\//g, '%2F').replace(/\\/g, '%5C');
      } catch {
        return segment;
      }
    })
    .join('/');
  return decoded.replace(/\/+/g, '/').replace(/(.+?)\/+$/, '$1');
}

/** The paid routes, by path. Built only from reviewed pages. */
export function priceTable(pages: readonly Page[]): ReadonlyMap<string, PriceEntry> {
  const table = new Map<string, PriceEntry>();
  for (const p of servedPages(pages)) {
    table.set(`/library/${p.shelf}/${p.slug}`, { kind: 'page', shelf: p.shelf, price: PAGE_PRICE });
  }
  const { shelves } = routePaths(pages);
  for (const path of shelves) {
    const shelf = path.slice('/library/'.length) as ShelfSlug;
    table.set(path, { kind: 'notebook', shelf, price: NOTEBOOK_PRICE });
  }
  return table;
}

type RouteSettings = Pick<Config, 'origin' | 'payTo' | 'network' | 'asset' | 'scheme'>;

/** One concrete `GET <path>` route per entry of the price table. */
export function buildRoutes(
  table: ReadonlyMap<string, PriceEntry>,
  settings: RouteSettings,
): Record<string, RouteConfig> {
  const routes: Record<string, RouteConfig> = {};
  for (const [path, entry] of table) {
    const shelfTitle = SHELVES.find((s) => s.slug === entry.shelf)?.title ?? entry.shelf;
    routes[`GET ${path}`] = {
      accepts: {
        scheme: settings.scheme,
        network: settings.network,
        payTo: settings.payTo,
        price: { asset: settings.asset, amount: String(entry.price), extra: { name: 'USDC', version: '2' } },
        maxTimeoutSeconds: 60,
      },
      // A fixed resource URL: the Host header of the request never reaches the requirements.
      resource: `${settings.origin}${path}`,
      description: entry.kind === 'page' ? `Lab Library page, ${shelfTitle}` : `Lab Library notebook, ${shelfTitle}`,
      mimeType: 'text/markdown',
    };
  }
  return routes;
}

/** The public testnet facilitator (or another one given by `GATEKEEPER_FACILITATOR_URL`). */
export function httpFacilitator(url: string): FacilitatorClient {
  return new HTTPFacilitatorClient({ url });
}

/**
 * A facilitator whose failures become one generic error and a flag on the request scope.
 * Nothing of the original error (host, status, body) reaches the response.
 */
export function guardFacilitator(inner: FacilitatorClient): FacilitatorClient {
  const fail = (): never => {
    const scope = requestScope.getStore();
    if (scope !== undefined) scope.facilitatorDown = true;
    throw new Error(FACILITATOR_DOWN_CODE);
  };
  return {
    verify: async (payload, requirements) => {
      try {
        return await inner.verify(payload, requirements);
      } catch {
        return fail();
      }
    },
    settle: async (payload, requirements) => {
      try {
        return await inner.settle(payload, requirements);
      } catch {
        return fail();
      }
    },
    getSupported: async () => {
      try {
        return await inner.getSupported();
      } catch {
        return fail();
      }
    },
  };
}

export interface PaymentDeps {
  readonly config: RouteSettings;
  readonly pages: readonly Page[];
  readonly facilitator: FacilitatorClient;
  readonly verifier: Pick<Verifier, 'verify'>;
  readonly accepted: Pick<AcceptedPayloads, 'consume'>;
  /** Hook point for the Verification_Log (task 7.12). Must not throw; a throw is ignored. */
  readonly onDecision?: (event: DecisionEvent) => void;
  /** Hook point for the settle gate decision of a payload that was not accepted. */
  readonly onSettleAbort?: () => void;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

interface RequestView {
  readonly path: string;
  readonly header: (name: string) => string | undefined;
}

/** Reads the HTTP transport context the resource server hands to the hooks. */
function readRequest(transportContext: unknown): RequestView | undefined {
  if (!isRecord(transportContext)) return undefined;
  const request = transportContext['request'];
  if (!isRecord(request)) return undefined;
  const adapter = request['adapter'];
  if (!isRecord(adapter) || typeof adapter['getHeader'] !== 'function') return undefined;
  const path = request['path'];
  if (typeof path !== 'string') return undefined;
  const getHeader = adapter['getHeader'] as (name: string) => string | undefined;
  return { path: canonicalPath(path), header: (name) => getHeader.call(adapter, name) };
}

/** `<code>: <message>`: the x402 `error` field of the 402 answer. */
export function rejectionText(rejection: Rejection): string {
  return `${rejection.code}: ${rejection.message}`;
}

function eip3009Nonce(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined;
  const auth = payload['authorization'];
  if (!isRecord(auth)) return undefined;
  const nonce = auth['nonce'];
  return typeof nonce === 'string' ? nonce : undefined;
}

export interface PaymentHooks {
  readonly onBeforeVerify: BeforeVerifyHook;
  readonly onBeforeSettle: BeforeSettleHook;
}

/** The two hooks. Neither throws; any problem is an abort (fail closed). */
export function createHooks(deps: PaymentDeps): PaymentHooks {
  const table = priceTable(deps.pages);

  const abort = (rejection: Rejection): { abort: true; reason: string } => {
    const scope = requestScope.getStore();
    if (scope !== undefined) scope.rejection = rejection.code;
    return { abort: true, reason: rejectionText(rejection) };
  };

  const report = (event: DecisionEvent): void => {
    try {
      deps.onDecision?.(event);
    } catch {
      // The log never changes a decision.
    }
  };

  const onBeforeVerify: BeforeVerifyHook = async (context) => {
    try {
      const request = readRequest(context.transportContext);
      if (request === undefined) return abort(rejectionFor('internal_error'));
      const entry = table.get(request.path);
      const outcome = await deps.verifier.verify({
        path: request.path,
        chainHeader: request.header('ttt-chain'),
        approvalHeader: request.header('ttt-approval'),
        paymentPayload: context.paymentPayload,
        requirements: context.requirements,
      });
      if (outcome.ok) {
        if (entry !== undefined) {
          report({
            outcome: 'accepted',
            kind: entry.kind,
            shelf: entry.shelf,
            amount: outcome.amount,
            approved: outcome.approved,
          });
        }
        return undefined;
      }
      if (entry !== undefined) {
        report({
          outcome: 'rejected',
          code: outcome.rejection.code,
          kind: entry.kind,
          shelf: entry.shelf,
          amount: entry.price,
          approved: false,
        });
      }
      return abort(outcome.rejection);
    } catch {
      return abort(rejectionForCode('internal'));
    }
  };

  const onBeforeSettle: BeforeSettleHook = (context) => {
    try {
      const inner: unknown = isRecord(context.paymentPayload) ? context.paymentPayload['payload'] : undefined;
      const facts = readPayloadFacts(inner);
      const nonce = eip3009Nonce(inner);
      if (facts.ok && nonce !== undefined && deps.accepted.consume(nonce, facts.value.payer)) {
        return Promise.resolve(undefined);
      }
    } catch {
      // fall through to the abort
    }
    try {
      deps.onSettleAbort?.();
    } catch {
      // ignored
    }
    return Promise.resolve(abort(rejectionForCode('internal')));
  };

  return { onBeforeVerify, onBeforeSettle };
}

export interface PaymentLayer {
  /** Paid-route middleware. `undefined` when no page is reviewed: there is nothing to sell. */
  readonly middleware: MiddlewareHandler | undefined;
  readonly table: ReadonlyMap<string, PriceEntry>;
  readonly resourceServer: x402ResourceServer;
}

/** Builds the resource server, registers the hooks and returns the `@x402/hono` middleware. */
export function createPaymentLayer(deps: PaymentDeps): PaymentLayer {
  const table = priceTable(deps.pages);
  const hooks = createHooks(deps);
  const resourceServer = new x402ResourceServer(guardFacilitator(deps.facilitator))
    .register(deps.config.network, new ExactEvmScheme())
    .onBeforeVerify(hooks.onBeforeVerify)
    .onBeforeSettle(hooks.onBeforeSettle);
  if (table.size === 0) return { middleware: undefined, table, resourceServer };
  const httpServer = new x402HTTPResourceServer(resourceServer, buildRoutes(table, deps.config));
  return { middleware: paymentMiddlewareFromHTTPServer(httpServer), table, resourceServer };
}
