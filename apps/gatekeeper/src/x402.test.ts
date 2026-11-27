import { describe, expect, it } from 'vitest';
import { PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import { AcceptedPayloads } from './gatekeeper/accepted.js';
import type { Verifier } from './gatekeeper/verify.js';
import { rejectionFor, rejectionForCode } from './reject.js';
import { createHooks, FACILITATOR_DOWN_ERROR, NOTEBOOK_PRICE, PAGE_PRICE, priceTable } from './x402.js';
import {
  acceptingVerifier,
  buildRig,
  EMPTY_SHELF_PATH,
  firstRequest,
  fixturePages,
  NOTEBOOK_PATH,
  NOW,
  nonceOf,
  ORIGIN,
  PAY_TO,
  paidRequest,
  REVIEWED_PAGE_PATH,
  REVIEWED_PAGE_TEXT,
  UNREVIEWED_PAGE_PATH,
  UNREVIEWED_PAGE_TEXT,
} from './x402.fixture.js';

const rejectingVerifier: Pick<Verifier, 'verify'> = {
  verify: () => Promise.resolve({ ok: false, cause: 'key_binding_mismatch', rejection: rejectionFor('key_binding_mismatch') }),
};

describe('routes', () => {
  it('builds one route per reviewed page and per shelf with a reviewed page, and nothing else', () => {
    const table = priceTable(fixturePages());
    expect([...table.keys()].sort()).toEqual([NOTEBOOK_PATH, REVIEWED_PAGE_PATH].sort());
    expect(table.get(REVIEWED_PAGE_PATH)?.price).toBe(PAGE_PRICE);
    expect(table.get(NOTEBOOK_PATH)?.price).toBe(NOTEBOOK_PRICE);
  });

  it('GET /healthz answers { ok: true } and nothing else', async () => {
    const rig = buildRig({ verifier: rejectingVerifier });
    const res = await rig.app.request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('answers 404, never 402, for an unreviewed page, a shelf with no reviewed page and an unknown path', async () => {
    const rig = buildRig({ verifier: rejectingVerifier });
    for (const path of [UNREVIEWED_PAGE_PATH, EMPTY_SHELF_PATH, '/library/lab-notes/nope', '/library/x/y/z', '/library']) {
      const res = await rig.app.request(path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('TTT-Challenge')).toBeNull();
      expect(await res.text()).not.toContain(UNREVIEWED_PAGE_TEXT);
    }
  });
});

describe('the 402 answer', () => {
  it('carries the price, the TTT-Challenge for the Library origin and no content', async () => {
    const rig = buildRig({ verifier: rejectingVerifier });
    const { res, accepted, challenge } = await firstRequest(rig.app, REVIEWED_PAGE_PATH);
    expect(res.status).toBe(402);
    expect(accepted['amount']).toBe(String(PAGE_PRICE));
    expect(accepted['payTo']).toBe('0x1111111111111111111111111111111111111111');
    expect(challenge).toMatch(new RegExp(`^v=1; aud=${ORIGIN}; nonce=[A-Za-z0-9_-]{22}; exp=\\d+$`));
    expect(res.headers.get('TTT-Rejection')).toBeNull();
    expect(await res.text()).not.toContain(REVIEWED_PAGE_TEXT);
  });

  it('prices a notebook at 30000', async () => {
    const rig = buildRig({ verifier: rejectingVerifier });
    const { res, accepted } = await firstRequest(rig.app, NOTEBOOK_PATH);
    expect(res.status).toBe(402);
    expect(accepted['amount']).toBe(String(NOTEBOOK_PRICE));
  });

  it('issues a fresh nonce for every 402', async () => {
    const rig = buildRig({ verifier: rejectingVerifier });
    const a = await firstRequest(rig.app, REVIEWED_PAGE_PATH);
    const b = await firstRequest(rig.app, REVIEWED_PAGE_PATH);
    expect(nonceOf(a.challenge)).not.toBe(nonceOf(b.challenge));
  });

  it('a HEAD request is priced like a GET and serves nothing', async () => {
    const rig = buildRig({ verifier: rejectingVerifier });
    const res = await rig.app.request(REVIEWED_PAGE_PATH, { method: 'HEAD' });
    expect(res.status).toBe(402);
  });

  it('a rejection gives TTT-Rejection, a new challenge and `<code>: <message>` in error', async () => {
    const rig = buildRig({ verifier: rejectingVerifier });
    const first = await firstRequest(rig.app, REVIEWED_PAGE_PATH);
    const res = await paidRequest(rig.app, REVIEWED_PAGE_PATH, first.accepted, { 'TTT-Chain': 'x' });
    expect(res.status).toBe(402);
    expect(res.headers.get('TTT-Rejection')).toBe('wrong_key');
    expect(nonceOf(res.headers.get('TTT-Challenge'))).not.toBe(nonceOf(first.challenge));
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe(`wrong_key: ${rejectionForCode('wrong_key').message}`);
    expect(rig.facilitator.calls.verify).toBe(0);
    expect(rig.facilitator.calls.settle).toBe(0);
  });
});

describe('an accepted payment', () => {
  it('serves text/markdown with nosniff after verify and settle', async () => {
    const accepted = new AcceptedPayloads({ clock: () => NOW });
    const rig = buildRig({ verifier: acceptingVerifier(accepted), accepted });
    const first = await firstRequest(rig.app, REVIEWED_PAGE_PATH);
    const res = await paidRequest(rig.app, REVIEWED_PAGE_PATH, first.accepted);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const text = await res.text();
    expect(text).toContain(REVIEWED_PAGE_TEXT);
    expect(text).not.toContain(UNREVIEWED_PAGE_TEXT);
    expect(rig.facilitator.calls.verify).toBe(1);
    expect(rig.facilitator.calls.settle).toBe(1);
  });

  it('serves a notebook with the reviewed pages of the shelf only', async () => {
    const accepted = new AcceptedPayloads({ clock: () => NOW });
    const rig = buildRig({ verifier: acceptingVerifier(accepted), accepted });
    const first = await firstRequest(rig.app, NOTEBOOK_PATH);
    const res = await paidRequest(rig.app, NOTEBOOK_PATH, first.accepted);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain(REVIEWED_PAGE_TEXT);
    expect(text).not.toContain(UNREVIEWED_PAGE_TEXT);
  });

  it('reports each decision through onDecision', async () => {
    const events: unknown[] = [];
    const accepted = new AcceptedPayloads({ clock: () => NOW });
    const rig = buildRig({
      verifier: acceptingVerifier(accepted),
      accepted,
      extra: { onDecision: (e) => events.push(e) },
    });
    const first = await firstRequest(rig.app, REVIEWED_PAGE_PATH);
    await paidRequest(rig.app, REVIEWED_PAGE_PATH, first.accepted);
    expect(events).toEqual([
      { outcome: 'accepted', kind: 'page', shelf: 'lab-notes', amount: 10_000, approved: false },
    ]);
  });
});

describe('the settle gate', () => {
  it('aborts a payload the pipeline did not accept: verify runs, settle never does, no content', async () => {
    const accepted = new AcceptedPayloads({ clock: () => NOW });
    const rig = buildRig({ verifier: acceptingVerifier(accepted, false), accepted });
    const first = await firstRequest(rig.app, REVIEWED_PAGE_PATH);
    const res = await paidRequest(rig.app, REVIEWED_PAGE_PATH, first.accepted);
    expect(res.status).not.toBe(200);
    expect(await res.text()).not.toContain(REVIEWED_PAGE_TEXT);
    expect(rig.facilitator.calls.verify).toBe(1);
    expect(rig.facilitator.calls.settle).toBe(0);
  });

  it('onBeforeSettle aborts an unreadable payload and one that is not marked', async () => {
    const accepted = new AcceptedPayloads({ clock: () => NOW });
    const hooks = createHooks({
      config: { origin: ORIGIN, payTo: PAY_TO, network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, scheme: 'exact' },
      pages: fixturePages(),
      facilitator: buildRig({ verifier: rejectingVerifier }).facilitator,
      verifier: rejectingVerifier,
      accepted,
    });
    for (const paymentPayload of [{}, { payload: null }, { payload: { authorization: {} } }]) {
      const out = await hooks.onBeforeSettle({ paymentPayload, requirements: {} } as never);
      expect(out).toMatchObject({ abort: true });
    }
  });
});

describe('a facilitator outage', () => {
  it('gives a friendly 503 and no content when verify fails, and leaks nothing of the cause', async () => {
    const accepted = new AcceptedPayloads({ clock: () => NOW });
    const rig = buildRig({ verifier: acceptingVerifier(accepted), accepted });
    const first = await firstRequest(rig.app, REVIEWED_PAGE_PATH);
    rig.facilitator.failVerify = true;
    const res = await paidRequest(rig.app, REVIEWED_PAGE_PATH, first.accepted);
    const text = await res.text();
    expect(res.status).toBe(503);
    expect(JSON.parse(text)).toEqual({ error: FACILITATOR_DOWN_ERROR });
    expect(text).not.toContain(REVIEWED_PAGE_TEXT);
    expect(text).not.toContain('secret-host');
    expect(rig.facilitator.calls.settle).toBe(0);
  });

  it('gives a friendly 503 and no content when settle fails', async () => {
    const accepted = new AcceptedPayloads({ clock: () => NOW });
    const rig = buildRig({ verifier: acceptingVerifier(accepted), accepted });
    const first = await firstRequest(rig.app, REVIEWED_PAGE_PATH);
    rig.facilitator.failSettle = true;
    const res = await paidRequest(rig.app, REVIEWED_PAGE_PATH, first.accepted);
    const text = await res.text();
    expect(res.status).toBe(503);
    expect(text).not.toContain(REVIEWED_PAGE_TEXT);
    expect(text).not.toContain('secret-host');
  });
});
