import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import {
  emptyRevocationList,
  formatUsdc,
  ownerFingerprint,
  PAYMENT_ACTION,
  PAYMENT_ASSET,
  revoke,
  serializeRevocationList,
  type Did,
  type PaymentMandateLimits,
} from '@trick-or-trust/seal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider } from '../../app-context.js';
import { generateTestKey } from '../../testing/keys.js';
import { makeUiRig, setUpOwner, type UiRig } from '../../testing/ui-rig.js';
import { text } from '../messages.js';
import { Identity } from './Identity.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

const DAY = 86_400_000;
const PAYER = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';

const paymentLimits = (maxAmountPerDay: number): PaymentMandateLimits => ({
  action: PAYMENT_ACTION,
  counterparty: 'https://shop.example',
  maxAmountPerPayment: 50_000,
  maxAmountPerDay,
  payerAddress: PAYER,
  notBefore: 0,
  notAfter: Date.now() + 30 * DAY,
});

/** A revocation list text in which only `id` is revoked. */
function listWithRevoked(id: string): string {
  const r = revoke(emptyRevocationList(), id);
  if (!r.ok) throw new Error('revoke failed in test setup');
  return serializeRevocationList(r.value);
}

/** What the fake explorer serves for the payer: one balance and the outgoing transfers, newest first. */
interface Chain {
  balance: string;
  /** Outgoing test USDC transfers: amount in base units and timestamp in epoch milliseconds. */
  sent: Array<{ amount: string; at: number }>;
  down: boolean;
}

/** A fake explorer. Every call is recorded, so a test can check how often the Home screen reads it. */
function fakeExplorer(chain: Chain): { fetch: typeof fetch; balanceReads: () => number } {
  const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200 });
  const calls: string[] = [];
  const fn = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    calls.push(url.pathname);
    if (chain.down) throw new TypeError('offline');
    if (url.pathname.endsWith('/token-balances')) {
      return json([{ token: { address_hash: PAYMENT_ASSET, decimals: '6' }, value: chain.balance }]);
    }
    const items = chain.sent.map((s, i) => ({
      from: { hash: PAYER },
      to: { hash: OTHER },
      timestamp: new Date(s.at).toISOString().replace('.000Z', '.000000Z'),
      token: { address_hash: PAYMENT_ASSET },
      total: { decimals: '6', value: s.amount },
      transaction_hash: `0x${(i + 1).toString(16).padStart(64, '0')}`,
    }));
    return json({ items, next_page_params: null });
  };
  return {
    fetch: fn as unknown as typeof fetch,
    balanceReads: () => calls.filter((p) => p.endsWith('/token-balances')).length,
  };
}

interface RenderOptions {
  seed?: (rig: UiRig) => Promise<void>;
  chain?: Chain;
  /** The element that shows the screen once its data is in. */
  readyTestId: 'home-pocket' | 'home-pocket-empty';
}

async function renderHome(opts: RenderOptions): Promise<{ explorer: { balanceReads: () => number } }> {
  const rig = makeUiRig(true);
  await setUpOwner(rig);
  await opts.seed?.(rig);
  const explorer = fakeExplorer(opts.chain ?? { balance: '0', sent: [], down: false });
  rig.services.fetch = explorer.fetch;
  render(
    <AppProvider services={rig.services}>
      <Identity />
    </AppProvider>,
  );
  await screen.findByTestId(opts.readyTestId);
  return { explorer };
}

beforeEach(() => {
  window.location.hash = '';
});

afterEach(() => {
  cleanup();
});

describe('Home pocket: the card for an active payment mandate', () => {
  it('shows the balance, the budget today, the per-payment limit and the agent fingerprint', async () => {
    const agent = await generateTestKey();
    const fp = await ownerFingerprint(agent.did);
    if (!fp.ok) throw new Error('no fingerprint for the test agent');
    const { explorer } = await renderHome({
      readyTestId: 'home-pocket',
      seed: async ({ store }) => {
        const expiresAt = Date.now() + DAY;
        await store.putBinding({ id: 'b1', agentDid: agent.did as Did, expiresAt, credential: 'x', createdAt: 1 });
        await store.putMandate({ id: 'm1', agentDid: agent.did as Did, limits: paymentLimits(200_000), expiresAt, credential: 'x', createdAt: 2 });
      },
      chain: { balance: '19848000', sent: [{ amount: '20000', at: Date.now() - 3_600_000 }], down: false },
    });

    await vi.waitFor(() => expect(screen.getByTestId('home-pocket-balance').textContent).toContain('19.84'));
    expect(screen.getByTestId('home-pocket-balance').textContent).toBe('19.84 USDC');
    expect(screen.getByTestId('home-pocket-spent').textContent).toBe(formatUsdc(20_000));
    expect(screen.getByTestId('home-pocket-budget').textContent).toBe(
      `${text.pocket.budgetToday}${formatUsdc(20_000)} of ${formatUsdc(200_000)} USDC`,
    );
    expect(screen.getByTestId('home-pocket-per-payment').textContent).toBe(
      `${text.pocket.upTo} ${formatUsdc(50_000)} ${text.pocket.perPayment}`,
    );
    expect(screen.getByTestId('home-pocket-agent').textContent).toBe(
      `${text.agents.agentWord} ${fp.value.split('-').slice(0, 2).join('-')}`,
    );
    expect(explorer.balanceReads()).toBe(1);
  });

  it('puts the balance directly above the budget line, with no sentence between them', async () => {
    const agent = await generateTestKey();
    await renderHome({
      readyTestId: 'home-pocket',
      seed: async ({ store }) => {
        const expiresAt = Date.now() + DAY;
        await store.putBinding({ id: 'b1', agentDid: agent.did as Did, expiresAt, credential: 'x', createdAt: 1 });
        await store.putMandate({ id: 'm1', agentDid: agent.did as Did, limits: paymentLimits(200_000), expiresAt, credential: 'x', createdAt: 2 });
      },
    });

    expect(screen.getByTestId('home-pocket-balance').nextElementSibling).toBe(screen.getByTestId('home-pocket-budget'));
    expect(screen.getByText(text.pocket.title)).toBeTruthy();
    expect(screen.getByText(text.pocket.tag)).toBeTruthy();
  });

  it('shows a dash for the balance and the spend before any read has succeeded, and no error banner', async () => {
    const agent = await generateTestKey();
    await renderHome({
      readyTestId: 'home-pocket',
      seed: async ({ store }) => {
        const expiresAt = Date.now() + DAY;
        await store.putBinding({ id: 'b1', agentDid: agent.did as Did, expiresAt, credential: 'x', createdAt: 1 });
        await store.putMandate({ id: 'm1', agentDid: agent.did as Did, limits: paymentLimits(200_000), expiresAt, credential: 'x', createdAt: 2 });
      },
      chain: { balance: '0', sent: [], down: true },
    });

    await vi.waitFor(() => expect(screen.getByTestId('home-pocket')).toBeTruthy());
    expect(screen.getByTestId('home-pocket-balance').textContent).toBe(`${text.pocket.unknown} USDC`);
    expect(screen.getByTestId('home-pocket-spent').textContent).toBe(text.pocket.unknown);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('turns the budget bar red from 90 percent, and not before', async () => {
    const agent = await generateTestKey();
    const seedFor = (maxAmountPerDay: number) => async (rig: UiRig) => {
      const expiresAt = Date.now() + DAY;
      await rig.store.putBinding({ id: 'b1', agentDid: agent.did as Did, expiresAt, credential: 'x', createdAt: 1 });
      await rig.store.putMandate({ id: 'm1', agentDid: agent.did as Did, limits: paymentLimits(maxAmountPerDay), expiresAt, credential: 'x', createdAt: 2 });
    };
    const sent = [{ amount: '180000', at: Date.now() - 60_000 }];

    const { explorer } = await renderHome({ readyTestId: 'home-pocket', seed: seedFor(200_000), chain: { balance: '1000000', sent, down: false } });
    await vi.waitFor(() => expect(explorer.balanceReads()).toBeGreaterThan(0));
    await vi.waitFor(() => expect(screen.getByTestId('home-pocket-spent').textContent).toBe('0.18'));
    // 180000 of 200000 is 90 percent: red.
    expect(screen.getByTestId('home-pocket-bar').classList.contains('pocket-bar--alert')).toBe(true);
    expect((screen.getByTestId('home-pocket-bar') as HTMLProgressElement).value).toBe(90);
  });

  it('keeps the bar in the accent color below 90 percent', async () => {
    const agent = await generateTestKey();
    const { explorer } = await renderHome({
      readyTestId: 'home-pocket',
      seed: async ({ store }) => {
        const expiresAt = Date.now() + DAY;
        await store.putBinding({ id: 'b1', agentDid: agent.did as Did, expiresAt, credential: 'x', createdAt: 1 });
        await store.putMandate({ id: 'm1', agentDid: agent.did as Did, limits: paymentLimits(200_000), expiresAt, credential: 'x', createdAt: 2 });
      },
      chain: { balance: '1000000', sent: [{ amount: '160000', at: Date.now() - 60_000 }], down: false },
    });
    await vi.waitFor(() => expect(explorer.balanceReads()).toBeGreaterThan(0));
    await vi.waitFor(() => expect(screen.getByTestId('home-pocket-spent').textContent).toBe('0.16'));
    expect(screen.getByTestId('home-pocket-bar').classList.contains('pocket-bar--alert')).toBe(false);
  });
});

describe('Home pocket: no active payment mandate', () => {
  it('keeps the No payments yet wording and shows no card, and reads nothing', async () => {
    const agent = await generateTestKey();
    const { explorer } = await renderHome({
      readyTestId: 'home-pocket-empty',
      seed: async ({ store }) => {
        await store.putBinding({ id: 'b1', agentDid: agent.did as Did, expiresAt: Date.now() + DAY, credential: 'x', createdAt: 1 });
      },
    });

    expect(screen.getByTestId('home-payments-empty').textContent).toBe(text.home.noPayments);
    expect(screen.queryByTestId('home-pocket')).toBeNull();
    expect(explorer.balanceReads()).toBe(0);
  });

  it('links to Scan to connect an agent when no agent is connected', async () => {
    await renderHome({ readyTestId: 'home-pocket-empty' });

    const link = screen.getByRole('link', { name: text.home.connectAgent });
    expect(link.getAttribute('href')).toBe('#/scan');
    fireEvent.click(link);
    expect(window.location.hash).toBe('#/scan');
  });

  it('says to open Agents to check when the revocation list cannot be read', async () => {
    await renderHome({
      readyTestId: 'home-pocket-empty',
      seed: async ({ store }) => {
        await store.setRevocationListText('not a list');
      },
    });

    expect(screen.getByText(text.home.checkAgents)).toBeTruthy();
    expect(screen.queryByTestId('home-pocket')).toBeNull();
  });

  it('ignores a payment mandate whose agent has been taken back', async () => {
    const agent = await generateTestKey();
    await renderHome({
      readyTestId: 'home-pocket-empty',
      seed: async ({ store }) => {
        const expiresAt = Date.now() + DAY;
        await store.putBinding({ id: 'b-gone', agentDid: agent.did as Did, expiresAt, credential: 'x', createdAt: 1 });
        await store.putMandate({ id: 'm1', agentDid: agent.did as Did, limits: paymentLimits(200_000), expiresAt, credential: 'x', createdAt: 2 });
        await store.setRevocationListText(listWithRevoked('b-gone'));
      },
    });

    expect(screen.getByTestId('home-payments-empty').textContent).toBe(text.home.noPayments);
    expect(screen.queryByTestId('home-pocket')).toBeNull();
  });
});

describe('Home pocket: layout (stylesheet check)', () => {
  // jsdom does not lay out boxes, so these checks read the rules that theme.css gives the pocket classes.
  // Vitest runs with the package root (apps/wallet) as the working directory.
  const css = readFileSync(join(process.cwd(), 'src', 'ui', 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  /** The declarations of the rule for one class selector, or '' when the stylesheet has no such rule. */
  const rule = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[{}])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  };

  /** The font size in rem that a rule declares. */
  const remOf = (declarations: string): number => Number(/font-size\s*:\s*([\d.]+)rem/.exec(declarations)?.[1]);

  it('draws the balance as the largest figure on the card, about 62 px', () => {
    expect(rule('.pocket-balance-value')).toMatch(/font-size\s*:\s*62px\s*;/);
    expect(rule('.pocket-balance-value')).toMatch(/letter-spacing\s*:\s*-2px\s*;/);
    expect(rule('.pocket-balance-unit')).toMatch(/font-size\s*:\s*20px\s*;/);
  });

  it('makes the budget bar 10 px tall, in the accent color, and red when it alerts', () => {
    expect(rule('.pocket-bar')).toMatch(/height\s*:\s*10px\s*;/);
    expect(rule('.pocket-bar::-webkit-progress-value')).toMatch(/var\(--color-accent\)/);
    expect(rule('.pocket-bar--alert::-webkit-progress-value')).toMatch(/var\(--color-error\)/);
    expect(rule('.pocket-bar--alert::-moz-progress-bar')).toMatch(/var\(--color-error\)/);
  });

  it('sets the pocket card below the status card with more room than the owner row has above it', () => {
    expect(rule('.pocket-card')).toMatch(/margin-top\s*:\s*50px\s*;/);
    expect(rule('.identity-fingerprint-card')).toMatch(/margin-top\s*:\s*0\s*;/);
  });

  it('keeps the owner fingerprint in small monospace', () => {
    const value = rule('.identity-fingerprint-card .fingerprint-display');
    expect(value).toMatch(/font-family\s*:\s*var\(--font-mono-video\)/);
    expect(remOf(value)).toBeLessThanOrEqual(0.85);
  });
});
