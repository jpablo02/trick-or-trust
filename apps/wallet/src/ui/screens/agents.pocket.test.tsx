import { cleanup, render, screen, within } from '@testing-library/react';
import { formatUsdc, PAYMENT_ACTION, PAYMENT_ASSET, type Did, type PaymentMandateLimits } from '@trick-or-trust/seal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { basescanTxUrl, purchaseTime, shortAddress } from '../../pocket/format.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import type { UnlockGate } from '../../unlock/gate.js';
import { GrantLedger } from '../../unlock/grant-ledger.js';
import { text } from '../messages.js';
import { PURCHASES_SHOWN } from '../Pocket.js';
import { Agents } from './Agents.js';

// The screen's clock. Local time, so the "today" and "yesterday" labels are the same on every machine.
const NOW = new Date(2026, 11, 3, 15, 30).getTime();
const DAY = 86_400_000;
const AGENT = 'did:jwk:agent-pocket' as Did;
const PAYER = '0x1111111111111111111111111111111111111111';
const SHOP_A = '0x2222222222222222222222222222222222222222';
const SHOP_B = '0x5555555555555555555555555555555555555555';
const SENDER_OTHER = '0x6666666666666666666666666666666666666666';

const paymentLimits: PaymentMandateLimits = {
  action: PAYMENT_ACTION,
  counterparty: 'https://shop.example',
  maxAmountPerPayment: 50_000,
  maxAmountPerDay: 200_000,
  payerAddress: PAYER,
  notBefore: 0,
  notAfter: NOW + DAY,
};

const hashOf = (n: number): string => `0x${n.toString(16).padStart(64, '0')}`;
/** Blockscout writes timestamps with six fractional digits. */
const iso = (ms: number): string => new Date(ms).toISOString().replace('.000Z', '.000000Z');

interface Sent {
  amount: number;
  at: number;
  to?: string;
  from?: string;
}

/** A fake explorer: one balance, and the transfers of the payer (outgoing and incoming) on one page. */
function explorer(opts: { balance?: string; transfers?: Sent[]; down?: boolean }): { fetch: typeof fetch; balanceReads: () => number } {
  let reads = 0;
  const fn = async (input: string | URL | Request): Promise<Response> => {
    if (opts.down === true) throw new TypeError('offline');
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200 });
    if (url.pathname.endsWith('/token-balances')) {
      reads += 1;
      return json([{ token: { address_hash: PAYMENT_ASSET, decimals: '6' }, value: opts.balance ?? '0' }]);
    }
    const items = (opts.transfers ?? []).map((t, i) => ({
      from: { hash: t.from ?? PAYER },
      to: { hash: t.to ?? SHOP_A },
      timestamp: iso(t.at),
      token: { address_hash: PAYMENT_ASSET, decimals: '6' },
      total: { decimals: '6', value: String(t.amount) },
      transaction_hash: hashOf(i + 1),
      type: 'token_transfer',
    }));
    return json({ items, next_page_params: null });
  };
  return { fetch: fn as unknown as typeof fetch, balanceReads: () => reads };
}

const gate: UnlockGate = { mode: async () => 'prf', request: vi.fn() } as unknown as UnlockGate;

async function renderAgents(opts: { payment?: boolean; chain?: Parameters<typeof explorer>[0] }): Promise<{ balanceReads: () => number }> {
  const store = new MemoryKeyStore();
  await store.putBinding({ id: 'b1', agentDid: AGENT, expiresAt: NOW + DAY, credential: 'x', createdAt: 1 });
  if (opts.payment !== false) {
    await store.putMandate({ id: 'm1', agentDid: AGENT, limits: paymentLimits, expiresAt: NOW + DAY, credential: 'x', createdAt: 2 });
  }
  const chain = explorer(opts.chain ?? {});
  const services: AppServices = {
    store,
    ledger: new GrantLedger(),
    gate,
    port: {} as never,
    clock: () => NOW,
    fetch: chain.fetch,
    config: loadWalletConfig({}),
    refreshHosts: async () => {},
  };
  render(
    <AppProvider services={services}>
      <Agents />
    </AppProvider>,
  );
  await screen.findAllByTestId('agent-card');
  return { balanceReads: chain.balanceReads };
}

const card = (): HTMLElement => screen.getAllByTestId('agent-card')[0] as HTMLElement;

afterEach(cleanup);

describe('Agents: the pocket tiles in the agent card', () => {
  it('shows Pocket and Spent today in the card, with the budget bar under them', async () => {
    await renderAgents({
      chain: { balance: '19848000', transfers: [{ amount: 20_000, at: NOW - 3_600_000 }] },
    });

    await vi.waitFor(() => expect(screen.getByTestId('agent-pocket-balance').textContent).toBe('19.84 USDC'));
    const tiles = card().querySelector('.agent-tiles') as HTMLElement;
    expect(within(tiles).getByTestId('agent-tile-pocket')).toBeTruthy();
    expect(within(tiles).getByTestId('agent-tile-spent')).toBeTruthy();
    expect(within(tiles).getByText(text.pocket.pocketLabel)).toBeTruthy();
    expect(within(tiles).getByText(text.pocket.spentToday)).toBeTruthy();
    expect(screen.getByTestId('agent-spent-today').textContent).toBe(`${formatUsdc(20_000)} of ${formatUsdc(200_000)}`);
    const bar = screen.getByTestId('agent-pocket-bar') as HTMLProgressElement;
    expect(bar.value).toBe(10);
    expect(bar.max).toBe(100);
    // The bar is under the tiles, inside the limits block of the card.
    expect(card().querySelector('.agent-limits')?.contains(bar)).toBe(true);
  });

  it('shows a dash for the pocket and the spend while the explorer is down, with no error', async () => {
    await renderAgents({ chain: { down: true } });

    await vi.waitFor(() => expect(screen.getByTestId('agent-pocket-balance').textContent).toBe(`${text.pocket.unknown} USDC`));
    expect(screen.getByTestId('agent-spent-today').textContent).toContain(text.pocket.unknown);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reads the pocket once on opening the screen', async () => {
    const { balanceReads } = await renderAgents({ chain: { balance: '1000000' } });

    await vi.waitFor(() => expect(screen.getByTestId('agent-pocket-balance').textContent).toBe('1.00 USDC'));
    expect(balanceReads()).toBe(1);
  });

  it('shows no pocket tiles and no PURCHASES card without an active payment mandate', async () => {
    await renderAgents({ payment: false, chain: { balance: '1000000' } });

    expect(screen.queryByTestId('agent-tile-pocket')).toBeNull();
    expect(screen.queryByTestId('agent-pocket-bar')).toBeNull();
    expect(screen.queryByTestId('purchases-card')).toBeNull();
  });
});

describe('Agents: PURCHASES from the public chain', () => {
  it('lists the outgoing transfers newest first, with receiver, time, minus amount and a transaction link', async () => {
    await renderAgents({
      chain: {
        balance: '5000000',
        transfers: [
          { amount: 1_000, at: NOW - 3_600_000, to: SHOP_A },
          { amount: 2_000_000, at: NOW - 60_000, to: SHOP_B },
          // Incoming to the payer: never listed.
          { amount: 7_000_000, at: NOW - 30_000, from: SENDER_OTHER, to: PAYER },
        ],
      },
    });

    const purchases = await screen.findByTestId('purchases-card');
    expect(within(purchases).getByText(text.pocket.purchasesTag)).toBeTruthy();
    await vi.waitFor(() => expect(within(purchases).getAllByTestId('purchase-row')).toHaveLength(2));
    const rows = within(purchases).getAllByTestId('purchase-row');

    expect(within(rows[0] as HTMLElement).getByTestId('purchase-to').textContent).toBe(shortAddress(SHOP_B));
    expect(within(rows[0] as HTMLElement).getByTestId('purchase-time').textContent).toBe(purchaseTime(NOW - 60_000, NOW, text.pocket));
    expect(within(rows[0] as HTMLElement).getByTestId('purchase-amount').textContent).toBe('\u22122');
    expect(within(rows[1] as HTMLElement).getByTestId('purchase-amount').textContent).toBe('\u22120.001');
    expect(within(rows[1] as HTMLElement).getByTestId('purchase-to').textContent).toBe(shortAddress(SHOP_A));
  });

  it('opens each transaction in the explorer in a new tab, with no opener', async () => {
    await renderAgents({
      chain: { balance: '1000', transfers: [{ amount: 1_000, at: NOW - 60_000, to: SHOP_A }] },
    });

    const link = (await screen.findByTestId('purchase-link')) as HTMLAnchorElement;
    await vi.waitFor(() => expect(screen.getByTestId('purchase-link').getAttribute('href')).toBe(basescanTxUrl(hashOf(1))));
    expect(link.getAttribute('href')).toBe(`https://sepolia.basescan.org/tx/${hashOf(1)}`);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.textContent).toBe(text.pocket.viewTx);
  });

  it('shows at most 20 purchases', async () => {
    const transfers = Array.from({ length: PURCHASES_SHOWN + 5 }, (_, i) => ({ amount: 1_000, at: NOW - 60_000 - i * 1000 }));
    await renderAgents({ chain: { balance: '1000000', transfers } });

    await vi.waitFor(() => expect(screen.getAllByTestId('purchase-row')).toHaveLength(PURCHASES_SHOWN));
  });

  it('never says who approved a purchase or what it bought', async () => {
    await renderAgents({
      chain: { balance: '1000000', transfers: [{ amount: 1_000, at: NOW - 60_000, to: SHOP_A }] },
    });

    await vi.waitFor(() => expect(screen.getAllByTestId('purchase-row')).toHaveLength(1));
    const text_ = screen.getByTestId('purchases-card').textContent ?? '';
    expect(text_).not.toMatch(/approv|bought|purchased item|you paid/i);
  });

  it('shows the unknown mark, and no rows, while no read has succeeded', async () => {
    await renderAgents({ chain: { down: true } });

    const purchases = await screen.findByTestId('purchases-card');
    expect(within(purchases).getByTestId('purchases-unknown').textContent).toBe(text.pocket.unknown);
    expect(within(purchases).queryAllByTestId('purchase-row')).toHaveLength(0);
  });

  it('says so when the payer has no outgoing transfers', async () => {
    await renderAgents({ chain: { balance: '1000000', transfers: [{ amount: 7, at: NOW - 60_000, from: SENDER_OTHER, to: PAYER }] } });

    await vi.waitFor(() => expect(screen.getByTestId('purchases-empty').textContent).toBe(text.pocket.noPurchases));
    expect(screen.queryAllByTestId('purchase-row')).toHaveLength(0);
  });
});
