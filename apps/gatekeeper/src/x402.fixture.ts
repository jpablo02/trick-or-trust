/**
 * Test fixtures for the x402 wiring: fixture pages (the real pages are all `reviewed: false`),
 * a facilitator spy, and helpers that play the agent's first and paid requests.
 * No key, no network. The pages live in memory.
 */
import { randomBytes } from 'node:crypto';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import type { FacilitatorClient } from '@x402/core/server';
import type { Hono } from 'hono';
import { PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import { createApp } from './app.js';
import type { AppDeps } from './app.js';
import { NonceBook } from './challenge.js';
import { loadPages } from './content/load.js';
import type { Page } from './content/load.js';
import { AcceptedPayloads } from './gatekeeper/accepted.js';
import type { Verifier, VerifyRequest } from './gatekeeper/verify.js';

export const ORIGIN = 'https://library.example';
export const PAY_TO = '0x1111111111111111111111111111111111111111';
export const PAYER = '0x2222222222222222222222222222222222222222';
export const NOW = 1_800_000_000_000;

export const REVIEWED_PAGE_PATH = '/library/lab-notes/alpha';
export const REVIEWED_PAGE_TEXT = 'ALPHA-BODY-MARK';
export const UNREVIEWED_PAGE_PATH = '/library/lab-notes/beta';
export const UNREVIEWED_PAGE_TEXT = 'BETA-BODY-MARK';
/** A shelf with only an unreviewed page: no notebook route. */
export const EMPTY_SHELF_PATH = '/library/field-recipes';
export const NOTEBOOK_PATH = '/library/lab-notes';

function pageFile(shelf: string, slug: string, reviewed: boolean, body: string) {
  const meta = {
    title: `Title ${slug}`,
    shelf,
    summary: 'Summary',
    sources: [{ file: 'docs/x.md', where: 'H' }],
    reviewed,
  };
  return { path: `${shelf}/${slug}.md`, text: `---\n${JSON.stringify(meta)}\n---\n${body}\n` };
}

/** Fixture content: one reviewed and one unreviewed page on `lab-notes`, one unreviewed page on `field-recipes`. */
export function fixturePages(): Page[] {
  const loaded = loadPages([
    pageFile('lab-notes', 'alpha', true, REVIEWED_PAGE_TEXT),
    pageFile('lab-notes', 'beta', false, UNREVIEWED_PAGE_TEXT),
    pageFile('field-recipes', 'gamma', false, 'GAMMA-BODY-MARK'),
  ]);
  if (loaded.errors.length > 0) throw new Error(loaded.errors.join(','));
  return [...loaded.pages];
}

export interface FacilitatorSpy extends FacilitatorClient {
  readonly calls: { verify: number; settle: number; supported: number };
  failVerify: boolean;
  failSettle: boolean;
}

export function spyFacilitator(): FacilitatorSpy {
  const spy: FacilitatorSpy = {
    calls: { verify: 0, settle: 0, supported: 0 },
    failVerify: false,
    failSettle: false,
    getSupported() {
      spy.calls.supported += 1;
      return Promise.resolve({
        kinds: [{ x402Version: 2, scheme: 'exact', network: PAYMENT_NETWORK }],
        extensions: [],
        signers: {},
      });
    },
    verify() {
      spy.calls.verify += 1;
      if (spy.failVerify) return Promise.reject(new Error('connect ECONNREFUSED secret-host:443'));
      return Promise.resolve({ isValid: true, payer: PAYER });
    },
    settle() {
      spy.calls.settle += 1;
      if (spy.failSettle) return Promise.reject(new Error('connect ECONNREFUSED secret-host:443'));
      return Promise.resolve({ success: true, transaction: '0xabc', network: PAYMENT_NETWORK, payer: PAYER });
    },
  };
  return spy;
}

export interface Rig {
  readonly app: Hono;
  readonly facilitator: FacilitatorSpy;
  readonly nonces: NonceBook;
  readonly accepted: AcceptedPayloads;
}

export function buildRig(opts: {
  verifier: Pick<Verifier, 'verify'>;
  pages?: readonly Page[];
  facilitator?: FacilitatorSpy;
  nonces?: NonceBook;
  accepted?: AcceptedPayloads;
  extra?: Partial<AppDeps>;
}): Rig {
  const facilitator = opts.facilitator ?? spyFacilitator();
  const nonces = opts.nonces ?? new NonceBook({ clock: () => NOW });
  const accepted = opts.accepted ?? new AcceptedPayloads({ clock: () => NOW });
  const app = createApp({
    config: { origin: ORIGIN, payTo: PAY_TO, network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, scheme: 'exact' },
    pages: opts.pages ?? fixturePages(),
    nonces,
    verifier: opts.verifier,
    accepted,
    facilitator,
    ...opts.extra,
  });
  return { app, facilitator, nonces, accepted };
}

export interface FirstAnswer {
  readonly res: Response;
  /** The `accepted` requirements from the 402, as the agent would echo them. */
  readonly accepted: Record<string, unknown>;
  readonly challenge: string | null;
}

/** The agent's first request: an unpaid GET. */
export async function firstRequest(app: Hono, path: string): Promise<FirstAnswer> {
  const res = await app.request(path);
  const header = res.headers.get('PAYMENT-REQUIRED');
  const accepted =
    header === null ? {} : (decodePaymentRequiredHeader(header).accepts[0] as unknown as Record<string, unknown>);
  return { res, accepted, challenge: res.headers.get('TTT-Challenge') };
}

/** The nonce out of a `TTT-Challenge` header value. */
export function nonceOf(challenge: string | null): string {
  const m = /nonce=([A-Za-z0-9_-]{22})/.exec(challenge ?? '');
  if (m === null) throw new Error('no nonce in challenge');
  return m[1] as string;
}

/** The `PAYMENT-SIGNATURE` value for an EIP-3009 style payload. No real signature: the facilitator is a spy. */
export function paymentSignature(accepted: Record<string, unknown>, payer = PAYER): string {
  return encodePaymentSignatureHeader({
    x402Version: 2,
    accepted,
    payload: {
      signature: `0x${randomBytes(65).toString('hex')}`,
      authorization: {
        from: payer,
        to: PAY_TO,
        value: String(accepted['amount']),
        validAfter: '0',
        validBefore: '9999999999',
        nonce: `0x${randomBytes(32).toString('hex')}`,
      },
    },
  } as unknown as Parameters<typeof encodePaymentSignatureHeader>[0]);
}

export function paidRequest(
  app: Hono,
  path: string,
  accepted: Record<string, unknown>,
  headers: Record<string, string> = {},
  init: RequestInit = {},
): Promise<Response> {
  return Promise.resolve(
    app.request(path, { ...init, headers: { 'PAYMENT-SIGNATURE': paymentSignature(accepted), ...headers } }),
  );
}

/** A verifier that accepts and marks the payload the way the real pipeline does. */
export function acceptingVerifier(accepted: AcceptedPayloads, mark = true): Pick<Verifier, 'verify'> {
  return {
    verify(request: VerifyRequest) {
      const payload = (request.paymentPayload as { payload: { authorization: { from: string; nonce: string } } }).payload;
      if (mark) accepted.mark(payload.authorization.nonce, payload.authorization.from);
      return Promise.resolve({ ok: true as const, approved: false, amount: 10_000, mandateId: 'm' });
    },
  };
}
