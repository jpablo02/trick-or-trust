import { PAYMENT_ASSET, SPEND_WINDOW_MS } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { BASE_SEPOLIA_EXPLORER_ORIGIN } from '../hosts.js';
import { MAX_TRANSFER_PAGES, parseBalance, parseTransferPage, readPocket, spentWithin } from './chain.js';

const PAYER = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const OTHER_TOKEN = '0x3333333333333333333333333333333333333333';
const NOW = Date.parse('2026-12-03T12:00:00.000Z');

/** Blockscout writes timestamps with six fractional digits. */
const iso = (ms: number): string => new Date(ms).toISOString().replace('.000Z', '.000000Z');
const hashOf = (n: number): string => `0x${n.toString(16).padStart(64, '0')}`;

interface ItemOptions {
  from?: string;
  to?: string;
  amount?: string;
  at: number;
  token?: string;
  n?: number;
}

/** One token transfer as the explorer lists it. */
function item(o: ItemOptions): Record<string, unknown> {
  return {
    from: { hash: o.from ?? PAYER },
    to: { hash: o.to ?? OTHER },
    timestamp: iso(o.at),
    token: { address_hash: o.token ?? PAYMENT_ASSET, decimals: '6' },
    total: { decimals: '6', value: o.amount ?? '1000' },
    transaction_hash: hashOf(o.n ?? 1),
    type: 'token_transfer',
  };
}

interface Explorer {
  /** Pages of transfers, served in order. `next_page_params` is set on every page but the last. */
  pages?: Array<Record<string, unknown>[]>;
  balance?: unknown;
  balanceStatus?: number;
}

/** A fake fetch for the explorer. Records every URL it is asked for. */
function fakeExplorer(explorer: Explorer): { fetch: typeof fetch; urls: URL[] } {
  const urls: URL[] = [];
  const pages = explorer.pages ?? [[]];
  const fn = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    urls.push(url);
    if (url.pathname.endsWith('/token-balances')) {
      if (explorer.balanceStatus !== undefined && explorer.balanceStatus !== 200) {
        return new Response('nope', { status: explorer.balanceStatus });
      }
      return json(explorer.balance ?? []);
    }
    const index = Number(url.searchParams.get('index') ?? '0');
    const pageItems = pages[index] ?? [];
    const last = index >= pages.length - 1;
    return json({ items: pageItems, next_page_params: last ? null : { index: index + 1, block_number: 1 } });
  };
  return { fetch: fn as unknown as typeof fetch, urls };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const usdcRow = (value: string): Record<string, unknown> => ({
  token: { address_hash: PAYMENT_ASSET, decimals: '6' },
  value,
});

describe('parseBalance', () => {
  it('reads the test USDC balance in base units (19848000 is 19.848 USDC)', () => {
    expect(parseBalance([usdcRow('19848000')])).toEqual({ ok: true, value: 19_848_000 });
  });

  it('matches the token address without regard to letter case', () => {
    const row = { token: { address_hash: PAYMENT_ASSET.toLowerCase() }, value: '5' };
    expect(parseBalance([row])).toEqual({ ok: true, value: 5 });
  });

  it('ignores other tokens', () => {
    const other = { token: { address_hash: OTHER_TOKEN }, value: '999999999' };
    expect(parseBalance([other, usdcRow('7')])).toEqual({ ok: true, value: 7 });
  });

  it('holds zero when the explorer lists no test USDC row', () => {
    expect(parseBalance([])).toEqual({ ok: true, value: 0 });
  });

  it('rejects a value that is not a plain integer string, and a duplicate row', () => {
    expect(parseBalance([usdcRow('1.5')])).toEqual({ ok: false, error: 'bad_response' });
    expect(parseBalance([usdcRow('-1')])).toEqual({ ok: false, error: 'bad_response' });
    expect(parseBalance([usdcRow('1'), usdcRow('2')])).toEqual({ ok: false, error: 'bad_response' });
    expect(parseBalance({})).toEqual({ ok: false, error: 'bad_response' });
  });
});

describe('readPocket: balance', () => {
  it('reads the balance of the payer from the explorer, with no other data', async () => {
    const { fetch, urls } = fakeExplorer({ balance: [usdcRow('19848000')], pages: [[]] });
    const r = await readPocket({ fetch }, PAYER, NOW);

    expect(r.ok && r.value.balance).toBe(19_848_000);
    const balanceUrl = urls.find((u) => u.pathname.endsWith('/token-balances'));
    expect(balanceUrl?.origin).toBe(BASE_SEPOLIA_EXPLORER_ORIGIN);
    expect(balanceUrl?.pathname).toBe(`/api/v2/addresses/${PAYER}/token-balances`);
  });

  it('asks for transfers of the test USDC only, with the ERC-20 type', async () => {
    const { fetch, urls } = fakeExplorer({ pages: [[]] });
    await readPocket({ fetch }, PAYER, NOW);

    const transfers = urls.find((u) => u.pathname.endsWith('/token-transfers'));
    expect(transfers?.pathname).toBe(`/api/v2/addresses/${PAYER}/token-transfers`);
    expect(transfers?.searchParams.get('type')).toBe('ERC-20');
    expect(transfers?.searchParams.get('token')).toBe(PAYMENT_ASSET);
  });

  it('refuses a payer that is not an address, without any request', async () => {
    const { fetch, urls } = fakeExplorer({});
    expect(await readPocket({ fetch }, 'not-an-address', NOW)).toEqual({ ok: false, error: 'bad_payer' });
    expect(urls).toHaveLength(0);
  });
});

describe('readPocket: spent in the last 24 hours', () => {
  it('sums the outgoing transfers inside the rolling window', async () => {
    const pages = [
      [
        item({ at: NOW - 60_000, amount: '1000', n: 1 }),
        item({ at: NOW - 3_600_000, amount: '20000', n: 2 }),
        item({ at: NOW - 23 * 3_600_000, amount: '300000', n: 3 }),
      ],
    ];
    const { fetch } = fakeExplorer({ pages });
    const r = await readPocket({ fetch }, PAYER, NOW);

    expect(r.ok && r.value.spentToday).toBe(321_000);
  });

  it('does not count a transfer exactly 24 hours old, and counts one a millisecond newer', () => {
    const edge = { hash: hashOf(1), to: OTHER, amount: 500, at: NOW - SPEND_WINDOW_MS };
    const inside = { hash: hashOf(2), to: OTHER, amount: 700, at: NOW - SPEND_WINDOW_MS + 1 };
    expect(spentWithin([edge, inside], NOW)).toBe(700);
  });

  it('counts a transfer stamped slightly after now, as the agent does', () => {
    const later = { hash: hashOf(3), to: OTHER, amount: 42, at: NOW + 5_000 };
    expect(spentWithin([later], NOW)).toBe(42);
  });

  it('lists an older transfer but keeps it out of the spent total', async () => {
    const pages = [[item({ at: NOW - 2 * SPEND_WINDOW_MS, amount: '9000000', n: 9 }), item({ at: NOW - 1000, amount: '5', n: 8 })]];
    const { fetch } = fakeExplorer({ pages });
    const r = await readPocket({ fetch }, PAYER, NOW);

    expect(r.ok && r.value.spentToday).toBe(5);
    expect(r.ok && r.value.transfers.map((t) => t.amount)).toEqual([5, 9_000_000]);
  });
});

describe('readPocket: outgoing transfers only', () => {
  it('never counts or lists an incoming transfer', async () => {
    const pages = [
      [
        item({ from: OTHER, to: PAYER, at: NOW - 1000, amount: '777', n: 1 }),
        item({ from: PAYER, to: OTHER, at: NOW - 2000, amount: '11', n: 2 }),
      ],
    ];
    const { fetch } = fakeExplorer({ pages });
    const r = await readPocket({ fetch }, PAYER, NOW);

    expect(r.ok && r.value.spentToday).toBe(11);
    expect(r.ok && r.value.transfers).toHaveLength(1);
    expect(r.ok && r.value.transfers[0]?.hash).toBe(hashOf(2));
  });

  it('compares the sender with the payer without regard to letter case', async () => {
    const pages = [[item({ from: PAYER.toLowerCase(), at: NOW - 1000, amount: '8', n: 4 })]];
    const { fetch } = fakeExplorer({ pages });
    const r = await readPocket({ fetch }, PAYER.toUpperCase().replace('0X', '0x'), NOW);

    expect(r.ok && r.value.spentToday).toBe(8);
  });

  it('skips a transfer of another token, so only test USDC is counted', async () => {
    const pages = [[item({ token: OTHER_TOKEN, at: NOW - 1000, amount: '999', n: 5 }), item({ at: NOW - 1000, amount: '4', n: 6 })]];
    const { fetch } = fakeExplorer({ pages });
    const r = await readPocket({ fetch }, PAYER, NOW);

    expect(r.ok && r.value.spentToday).toBe(4);
  });

  it('lists the outgoing transfers newest first', async () => {
    const pages = [[item({ at: NOW - 3000, amount: '1', n: 1 }), item({ at: NOW - 1000, amount: '2', n: 2 }), item({ at: NOW - 2000, amount: '3', n: 3 })]];
    const { fetch } = fakeExplorer({ pages });
    const r = await readPocket({ fetch }, PAYER, NOW);

    expect(r.ok && r.value.transfers.map((t) => t.hash)).toEqual([hashOf(2), hashOf(3), hashOf(1)]);
  });

  it('fails the read on a malformed outgoing transfer, rather than showing a wrong total', () => {
    const bad = { ...item({ at: NOW - 1000 }), total: { value: '1.25' } };
    expect(parseTransferPage({ items: [bad], next_page_params: null }, PAYER)).toEqual({ ok: false, error: 'bad_response' });
  });

  it('fails the read on a receiver that is not an address', () => {
    const bad = { ...item({ at: NOW - 1000 }), to: { hash: 'not-an-address' } };
    expect(parseTransferPage({ items: [bad], next_page_params: null }, PAYER)).toEqual({ ok: false, error: 'bad_response' });
  });
});

describe('readPocket: pages of transfers', () => {
  it('reads the next page only while the window is not yet covered', async () => {
    const pages = [
      [item({ at: NOW - 1000, amount: '1', n: 1 }), item({ at: NOW - 2 * 3_600_000, amount: '2', n: 2 })],
      [item({ at: NOW - 23 * 3_600_000, amount: '4', n: 3 })],
      [item({ at: NOW - 25 * 3_600_000, amount: '8', n: 4 })],
    ];
    const { fetch, urls } = fakeExplorer({ pages });
    const r = await readPocket({ fetch }, PAYER, NOW);

    // Pages 1 and 2 are read. Page 3 reaches 25 hours back, so it is the last page needed.
    expect(urls.filter((u) => u.pathname.endsWith('/token-transfers'))).toHaveLength(3);
    expect(r.ok && r.value.spentToday).toBe(7);
  });

  it('reads one page when the first page already reaches past the window', async () => {
    const pages = [[item({ at: NOW - 30 * 3_600_000, amount: '1', n: 1 })], [item({ at: NOW - 1000, amount: '1', n: 2 })]];
    const { fetch, urls } = fakeExplorer({ pages });
    await readPocket({ fetch }, PAYER, NOW);

    expect(urls.filter((u) => u.pathname.endsWith('/token-transfers'))).toHaveLength(1);
  });

  it('fails when the window needs more pages than the limit, so the screen keeps its last value', async () => {
    const pages = Array.from({ length: MAX_TRANSFER_PAGES + 3 }, (_, i) => [item({ at: NOW - 1000 - i, amount: '1', n: i + 1 })]);
    const { fetch, urls } = fakeExplorer({ pages });
    const r = await readPocket({ fetch }, PAYER, NOW);

    expect(r).toEqual({ ok: false, error: 'too_many_transfers' });
    expect(urls.filter((u) => u.pathname.endsWith('/token-transfers'))).toHaveLength(MAX_TRANSFER_PAGES);
  });

  it('passes the explorer paging keys back as query values on the next request', async () => {
    const pages = [[item({ at: NOW - 1000, amount: '1', n: 1 })], [item({ at: NOW - 30 * 3_600_000, amount: '1', n: 2 })]];
    const { fetch, urls } = fakeExplorer({ pages });
    await readPocket({ fetch }, PAYER, NOW);

    const transferCalls = urls.filter((u) => u.pathname.endsWith('/token-transfers'));
    expect(transferCalls).toHaveLength(2);
    expect(transferCalls[0]?.searchParams.has('index')).toBe(false);
    expect(transferCalls[1]?.searchParams.get('index')).toBe('1');
    expect(transferCalls[1]?.searchParams.get('block_number')).toBe('1');
    expect(transferCalls[1]?.searchParams.get('token')).toBe(PAYMENT_ASSET);
  });
});

describe('readPocket: failures', () => {
  it('reports an unreachable explorer on an HTTP error', async () => {
    const { fetch } = fakeExplorer({ balanceStatus: 503 });
    expect(await readPocket({ fetch }, PAYER, NOW)).toEqual({ ok: false, error: 'unreachable' });
  });

  it('reports an unreachable explorer when fetch throws', async () => {
    const fakeFetch = (async () => {
      throw new TypeError('network down');
    }) as unknown as typeof fetch;
    expect(await readPocket({ fetch: fakeFetch }, PAYER, NOW)).toEqual({ ok: false, error: 'unreachable' });
  });

  it('reports a body that is not JSON', async () => {
    const fakeFetch = (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch;
    expect(await readPocket({ fetch: fakeFetch }, PAYER, NOW)).toEqual({ ok: false, error: 'bad_response' });
  });

  it('fails the whole read when either endpoint fails', async () => {
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      return url.pathname.endsWith('/token-balances') ? json([usdcRow('1')]) : new Response('x', { status: 500 });
    }) as unknown as typeof fetch;
    expect(await readPocket({ fetch: fakeFetch }, PAYER, NOW)).toEqual({ ok: false, error: 'unreachable' });
  });
});
