import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import {
  emptyRevocationList,
  formatUsdc,
  ownerFingerprint,
  PAYMENT_ACTION,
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

async function renderHome(seed: (rig: UiRig) => Promise<void> = async () => undefined): Promise<void> {
  const rig = makeUiRig(true);
  await setUpOwner(rig);
  await seed(rig);
  render(
    <AppProvider services={rig.services}>
      <Identity />
    </AppProvider>,
  );
  // The tiles render once their data is loaded, so this waits for the load.
  await screen.findByTestId('home-tile-agents');
}

beforeEach(() => {
  window.location.hash = '';
});

afterEach(() => {
  cleanup();
});

describe('Home tiles: Agents connected', () => {
  it('shows the count of agents with an active binding and the newest agent fingerprint', async () => {
    const older = await generateTestKey();
    const newer = await generateTestKey();
    const gone = await generateTestKey();
    await renderHome(async ({ store }) => {
      const expiresAt = Date.now() + DAY;
      await store.putBinding({ id: 'b-old', agentDid: older.did as Did, expiresAt, credential: 'x', createdAt: 1 });
      await store.putBinding({ id: 'b-new', agentDid: newer.did as Did, expiresAt, credential: 'x', createdAt: 5 });
      // A revoked binding is the newest of all, but it is not active, so it does not count.
      await store.putBinding({ id: 'b-gone', agentDid: gone.did as Did, expiresAt, credential: 'x', createdAt: 9 });
      await store.setRevocationListText(listWithRevoked('b-gone'));
    });

    expect(screen.getByTestId('home-agents-count').textContent).toBe('2');
    const fp = await ownerFingerprint(newer.did);
    if (!fp.ok) throw new Error('no fingerprint for the test agent');
    // The tile shows only the first two of the four groups of the fingerprint.
    const twoGroups = fp.value.split('-').slice(0, 2).join('-');
    expect(screen.getByTestId('home-agents-newest').textContent).toBe(`${text.agents.agentWord} ${twoGroups}`);
    const shown = screen.getByTestId('home-agents-newest').textContent ?? '';
    expect(shown.slice(`${text.agents.agentWord} `.length).split('-')).toHaveLength(2);
    expect(screen.getByTestId('home-agents-newest').classList.contains('home-tile-newest')).toBe(true);
  });

  it('shows 0, no fingerprint, and a Connect an agent link to Scan when no agent is active', async () => {
    await renderHome();

    expect(screen.getByTestId('home-agents-count').textContent).toBe('0');
    expect(screen.queryByTestId('home-agents-newest')).toBeNull();
    const link = screen.getByRole('link', { name: text.home.connectAgent });
    expect(link.getAttribute('href')).toBe('#/scan');

    fireEvent.click(link);
    expect(window.location.hash).toBe('#/scan');
  });

  it('opens Agents when the count is tapped with no agent connected', async () => {
    await renderHome();

    fireEvent.click(screen.getByTestId('home-agents-count'));
    expect(window.location.hash).toBe('#/agents');
  });
});

describe('Home tiles: Payments', () => {
  it('shows the daily maximum of the newest active payment mandate', async () => {
    const agent = await generateTestKey();
    await renderHome(async ({ store }) => {
      const expiresAt = Date.now() + DAY;
      await store.putBinding({ id: 'b1', agentDid: agent.did as Did, expiresAt, credential: 'x', createdAt: 1 });
      await store.putMandate({
        id: 'm-old',
        agentDid: agent.did as Did,
        limits: paymentLimits(400_000),
        expiresAt,
        credential: 'x',
        createdAt: 2,
      });
      await store.putMandate({
        id: 'm-new',
        agentDid: agent.did as Did,
        limits: paymentLimits(200_000),
        expiresAt,
        credential: 'x',
        createdAt: 3,
      });
    });

    // formatUsdc drops trailing zeros, so 200000 base units show as "0.2" (the mockup's "0.20" is an example).
    expect(screen.getByTestId('home-payments-amount').textContent).toBe(`${formatUsdc(200_000)} ${text.home.perDayUnit}`);
    expect(screen.queryByTestId('home-payments-empty')).toBeNull();
    // The number and the unit are separate elements: the unit is a sibling, not a child of the number.
    const valueEl = screen.getByTestId('home-payments-value');
    const unitEl = screen.getByTestId('home-payments-unit');
    expect(valueEl.textContent).toBe(formatUsdc(200_000));
    expect(unitEl.textContent).toBe(text.home.perDayUnit);
    expect(valueEl.contains(unitEl)).toBe(false);
    expect(unitEl.contains(valueEl)).toBe(false);
    expect(valueEl.parentElement).toBe(unitEl.parentElement);
    expect(valueEl.textContent).not.toContain('USDC');
    const tile = screen.getByTestId('home-tile-payments');
    expect(within(tile).getByText(text.home.x402)).toBeTruthy();
    expect(within(tile).getByText(text.home.paymentsLabel)).toBeTruthy();
    expect(within(tile).getByText(text.home.aboveLimit)).toBeTruthy();
  });

  it('shows No payments yet in place of the amount when no payment mandate exists', async () => {
    const agent = await generateTestKey();
    await renderHome(async ({ store }) => {
      await store.putBinding({
        id: 'b1',
        agentDid: agent.did as Did,
        expiresAt: Date.now() + DAY,
        credential: 'x',
        createdAt: 1,
      });
    });

    expect(screen.getByTestId('home-payments-empty').textContent).toBe(text.home.noPayments);
    expect(screen.queryByTestId('home-payments-amount')).toBeNull();
    expect(screen.queryByText(text.home.aboveLimit)).toBeNull();
  });
});

describe('Home tiles: navigation', () => {
  it('opens Agents when the Agents tile or the Payments tile is tapped', async () => {
    const agent = await generateTestKey();
    await renderHome(async ({ store }) => {
      const expiresAt = Date.now() + DAY;
      await store.putBinding({ id: 'b1', agentDid: agent.did as Did, expiresAt, credential: 'x', createdAt: 1 });
      await store.putMandate({
        id: 'm1',
        agentDid: agent.did as Did,
        limits: paymentLimits(200_000),
        expiresAt,
        credential: 'x',
        createdAt: 2,
      });
    });

    window.location.hash = '#/identity';
    fireEvent.click(screen.getByTestId('home-tile-agents'));
    expect(window.location.hash).toBe('#/agents');

    window.location.hash = '#/identity';
    fireEvent.click(screen.getByTestId('home-tile-payments'));
    expect(window.location.hash).toBe('#/agents');
  });
});

describe('Home tiles: layout at 360 px (stylesheet check)', () => {
  // jsdom does not lay out boxes, so these checks read the rules that theme.css gives the tile classes.
  // Vitest runs with the package root (apps/wallet) as the working directory.
  const css = readFileSync(join(process.cwd(), 'src', 'ui', 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  /** The declarations of the rule for one class selector, or '' when the stylesheet has no such rule. */
  const rule = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[{}])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  };

  /** The font size in rem that a rule declares. */
  const remOf = (declarations: string): number => Number(/font-size\s*:\s*([\d.]+)rem/.exec(declarations)?.[1]);

  it('stacks the payments number and unit: the amount is a column, and the unit is a smaller block', () => {
    expect(rule('.home-tile-amount')).toMatch(/display\s*:\s*flex/);
    expect(rule('.home-tile-amount')).toMatch(/flex-direction\s*:\s*column/);
    expect(rule('.home-tile-amount-value')).toMatch(/display\s*:\s*block/);
    expect(rule('.home-tile-amount-unit')).toMatch(/display\s*:\s*block/);
    expect(remOf(rule('.home-tile-amount-unit'))).toBeLessThan(remOf(rule('.home-tile-amount-value')));
    for (const selector of ['.home-tile-amount-value', '.home-tile-amount-unit']) {
      expect(rule(selector)).not.toMatch(/anywhere|break-word|break-all/);
    }
  });

  it('lets each tile take its share of the row, so a long line cannot push the other tile out', () => {
    expect(rule('.home-tiles')).toMatch(/grid-template-columns\s*:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)/);
    expect(rule('.home-tile')).toMatch(/min-width\s*:\s*0/);
  });

  it('wraps the Agents fingerprint only between groups, never inside a group', () => {
    const newest = rule('.home-tile-newest');
    expect(newest).toMatch(/overflow-wrap\s*:\s*normal/);
    expect(newest).not.toMatch(/anywhere|break-word|break-all/);
  });
});
