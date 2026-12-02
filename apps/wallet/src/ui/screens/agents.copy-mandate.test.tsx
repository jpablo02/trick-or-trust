import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PAYMENT_ACTION, type Did, type PaymentMandateLimits } from '@trick-or-trust/seal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import type { UnlockGate } from '../../unlock/gate.js';
import { GrantLedger } from '../../unlock/grant-ledger.js';
import { labels, paymentUi, text } from '../messages.js';
import { Agents } from './Agents.js';
vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));
const NOW = 1_000_000;
const offlineExplorer = (async () => {
  throw new TypeError('offline in tests: the pocket read is not under test here');
}) as unknown as typeof fetch;
const AGENT = 'did:jwk:agent-a' as Did;
const OTHER = 'did:jwk:agent-b' as Did;
const CREDENTIAL = 'header.payload.signature~disclosure~';
const limitsEndingAt = (notAfter: number): PaymentMandateLimits => ({
  action: PAYMENT_ACTION,
  counterparty: 'https://shop.example',
  maxAmountPerPayment: 50_000,
  maxAmountPerDay: 200_000,
  payerAddress: '0x1111111111111111111111111111111111111111',
  notBefore: 0,
  notAfter,
});
async function setup(writeText: (t: string) => Promise<void>) {
  const store = new MemoryKeyStore();
  // AGENT has an active binding and an active mandate; OTHER has an active binding and only an expired mandate.
  await store.putBinding({ id: 'b1', agentDid: AGENT, expiresAt: NOW + 5_000, credential: 'binding-text', createdAt: 0 });
  await store.putBinding({ id: 'b2', agentDid: OTHER, expiresAt: NOW + 5_000, credential: 'binding-text', createdAt: 0 });
  await store.putMandate({ id: 'm1', agentDid: AGENT, limits: limitsEndingAt(NOW + 5_000), expiresAt: NOW + 5_000, credential: CREDENTIAL, createdAt: 0 });
  await store.putMandate({ id: 'm2', agentDid: OTHER, limits: limitsEndingAt(NOW - 5), expiresAt: NOW - 5, credential: 'old', createdAt: 0 });
  const gate: UnlockGate = { mode: async () => 'prf', request: vi.fn() as never };
  const services: AppServices = {
    store,
    ledger: new GrantLedger(),
    gate,
    port: {} as never,
    clock: () => NOW,
    fetch: offlineExplorer,
    config: loadWalletConfig({}),
    refreshHosts: async () => {},
  };
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  render(
    <AppProvider services={services}>
      <Agents />
    </AppProvider>,
  );
  await waitFor(() => expect(screen.getAllByTestId('agent-card').length).toBe(2));
  await waitFor(() => expect(screen.getAllByTestId('agent-status').length).toBe(2));
}
/** The one Advanced row at the foot of the screen, where Copy mandate now sits. */
const advancedRow = (): HTMLElement => screen.getByTestId('advanced-list');

/** Both agents are connected with equal creation times, so card 0 is AGENT and card 1 is OTHER. */
const cardOf = (index: number): HTMLElement => {
  const el = screen.getAllByTestId('agent-card')[index];
  if (el === undefined) throw new Error(`no card ${index}`);
  return el;
};
afterEach(cleanup);
describe('Copy mandate', () => {
  it('copies the stored mandate of an active mandate and says so', async () => {
    const writeText = vi.fn(async () => undefined);
    await setup(writeText);
    fireEvent.click(within(advancedRow()).getByRole('button', { name: paymentUi.copyMandate }));
    await screen.findByText(paymentUi.mandateCopied);
    expect(writeText).toHaveBeenCalledWith(CREDENTIAL);
  });
  it('shows no Copy mandate for an agent whose mandate expired', async () => {
    await setup(async () => undefined);
    // Only the connected agent with an active mandate has a Copy mandate button, and the expired one has none.
    expect(within(advancedRow()).getAllByRole('button', { name: paymentUi.copyMandate }).length).toBe(1);
    expect(within(cardOf(1)).queryByRole('button', { name: paymentUi.copyMandate })).toBeNull();
    expect(within(cardOf(1)).getByRole('button', { name: labels.revoke })).toBeTruthy();
    expect(within(cardOf(1)).getByTestId('agent-status').textContent).toBe(text.agents.pillConnected);
  });
  it('reports a clipboard failure and changes nothing', async () => {
    const writeText = vi.fn(async () => {
      throw new Error('denied');
    });
    await setup(writeText);
    fireEvent.click(within(advancedRow()).getByRole('button', { name: paymentUi.copyMandate }));
    await screen.findByText(paymentUi.copyFailed);
  });
});
