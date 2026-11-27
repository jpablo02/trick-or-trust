import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Did } from '@trick-or-trust/seal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import type { UnlockGate } from '../../unlock/gate.js';
import { GrantLedger } from '../../unlock/grant-ledger.js';
import { labels, paymentUi } from '../messages.js';
import { Agents } from './Agents.js';
vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));
const NOW = 1_000_000;
const AGENT = 'did:jwk:agent-a' as Did;
const CREDENTIAL = 'header.payload.signature~disclosure~';
async function setup(writeText: (t: string) => Promise<void>) {
  const store = new MemoryKeyStore();
  await store.putBinding({ id: 'b1', agentDid: AGENT, expiresAt: NOW + 5_000, credential: 'binding-text', createdAt: 0 });
  await store.putMandate({ id: 'm1', agentDid: AGENT, limits: {} as never, expiresAt: NOW + 5_000, credential: CREDENTIAL, createdAt: 0 });
  await store.putMandate({ id: 'm2', agentDid: AGENT, limits: {} as never, expiresAt: NOW - 5, credential: 'old', createdAt: 0 });
  const gate: UnlockGate = { mode: async () => 'prf', request: vi.fn() as never };
  const services: AppServices = {
    store,
    ledger: new GrantLedger(),
    gate,
    port: {} as never,
    clock: () => NOW,
    fetch: globalThis.fetch,
    config: loadWalletConfig({}),
    refreshHosts: async () => {},
  };
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  render(
    <AppProvider services={services}>
      <Agents />
    </AppProvider>,
  );
  await screen.findAllByTestId('agent-item');
  await waitFor(() => expect(screen.getAllByTestId('item-status').length).toBe(3));
}
const item = (id: string): HTMLElement => {
  const el = screen.getAllByTestId('agent-item').find((li) => within(li).getByTestId('item-id').textContent === id);
  if (el === undefined) throw new Error(`no item ${id}`);
  return el;
};
afterEach(cleanup);
describe('Copy mandate', () => {
  it('copies the stored mandate of an active mandate and says so', async () => {
    const writeText = vi.fn(async () => undefined);
    await setup(writeText);
    fireEvent.click(within(item('m1')).getByRole('button', { name: paymentUi.copyMandate }));
    await screen.findByText(paymentUi.mandateCopied);
    expect(writeText).toHaveBeenCalledWith(CREDENTIAL);
  });
  it('shows no Copy mandate for a binding or an expired mandate', async () => {
    await setup(async () => undefined);
    expect(within(item('b1')).queryByRole('button', { name: paymentUi.copyMandate })).toBeNull();
    expect(within(item('m2')).queryByRole('button', { name: paymentUi.copyMandate })).toBeNull();
    expect(within(item('b1')).getByRole('button', { name: labels.revoke })).toBeTruthy();
  });
  it('reports a clipboard failure and changes nothing', async () => {
    const writeText = vi.fn(async () => {
      throw new Error('denied');
    });
    await setup(writeText);
    fireEvent.click(within(item('m1')).getByRole('button', { name: paymentUi.copyMandate }));
    await screen.findByText(paymentUi.copyFailed);
  });
});
