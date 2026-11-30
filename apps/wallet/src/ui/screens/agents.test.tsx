import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { formatUsdc, PAYMENT_ACTION, type Did, type PaymentMandateLimits } from '@trick-or-trust/seal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { loadRevocationState } from '../../flows/revocation.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import type { UnlockGate, UnlockResult } from '../../unlock/gate.js';
import { GrantLedger } from '../../unlock/grant-ledger.js';
import { errors, labels, text } from '../messages.js';
import { Agents } from './Agents.js';

const holder = vi.hoisted(() => ({ store: undefined as unknown }));

vi.mock('../../store/idb-store.js', () => ({
  IdbKeyStore: { open: async () => holder.store },
}));

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

const NOW = 1_000_000;
const AGENT = 'did:jwk:agent-a' as Did;
const OTHER = 'did:jwk:agent-b' as Did;

function makeGate(result: UnlockResult, mode: 'prf' | 'policy' = 'prf') {
  const request = vi.fn(async () => result);
  const gate: UnlockGate = { mode: async () => mode, request };
  return { gate, request };
}

const GRANT = { id: 'g', steps: ['revoke'], issuedAt: 0 } as never;

const PAYER = '0x1111111111111111111111111111111111111111';
const paymentLimits: PaymentMandateLimits = {
  action: PAYMENT_ACTION,
  counterparty: 'https://shop.example',
  maxAmountPerPayment: 50_000,
  maxAmountPerDay: 200_000,
  payerAddress: PAYER,
  notBefore: 0,
  notAfter: NOW + 5_000,
};

async function setup(
  opts: {
    result?: UnlockResult;
    mode?: 'prf' | 'policy';
    listText?: string;
    seed?: (store: MemoryKeyStore) => Promise<void>;
  } = {},
) {
  const store = new MemoryKeyStore();
  await store.putBinding({ id: 'b1', agentDid: AGENT, expiresAt: NOW + 5_000, credential: 'x', createdAt: 0 });
  await store.putBinding({ id: 'b2', agentDid: OTHER, expiresAt: NOW - 5, credential: 'x', createdAt: 0 });
  await store.putMandate({ id: 'm1', agentDid: AGENT, limits: {} as never, expiresAt: NOW + 5_000, credential: 'x', createdAt: 0 });
  await store.putMandate({ id: 'm2', agentDid: OTHER, limits: {} as never, expiresAt: NOW + 5_000, credential: 'x', createdAt: 0 });
  if (opts.seed !== undefined) await opts.seed(store);
  if (opts.listText !== undefined) await store.setRevocationListText(opts.listText);
  const { gate, request } = makeGate(opts.result ?? { ok: true, grant: GRANT }, opts.mode);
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
  render(
    <AppProvider services={services}>
      <Agents />
    </AppProvider>,
  );
  await screen.findAllByTestId('agent-card');
  return { store, request };
}

/** Connected agents come first: card 0 is AGENT (b1), card 1 is OTHER (expired b2). */
function card(index: number): HTMLElement {
  const el = screen.getAllByTestId('agent-card')[index];
  if (el === undefined) throw new Error(`no card ${index}`);
  return el;
}

const listText = (): string => screen.getByTestId('revocation-list-text').textContent ?? '';

afterEach(cleanup);

async function renderEmpty(): Promise<void> {
  const { gate } = makeGate({ ok: true, grant: GRANT });
  const services: AppServices = {
    store: new MemoryKeyStore(),
    ledger: new GrantLedger(),
    gate,
    port: {} as never,
    clock: () => NOW,
    fetch: globalThis.fetch,
    config: loadWalletConfig({}),
    refreshHosts: async () => {},
  };
  render(
    <AppProvider services={services}>
      <Agents />
    </AppProvider>,
  );
  await screen.findByTestId('agents-empty');
}

describe('Agents screen: Bind a new agent', () => {
  it('is visible with an empty list and navigates to #/scan', async () => {
    window.location.hash = '#/agents';
    await renderEmpty();
    fireEvent.click(screen.getByRole('button', { name: labels.bindNewAgent }));
    expect(window.location.hash).toBe('#/scan');
  });

  it('is visible with a non-empty list and navigates to #/scan', async () => {
    window.location.hash = '#/agents';
    await setup();
    fireEvent.click(screen.getByRole('button', { name: labels.bindNewAgent }));
    expect(window.location.hash).toBe('#/scan');
  });

  it('is visible when the revocation list is damaged', async () => {
    await setup({ listText: 'garbage' });
    expect(screen.getByRole('button', { name: labels.bindNewAgent })).toBeTruthy();
  });
});

describe('Shell routing around Agents', () => {
  async function mountApp(withOwner: boolean, hash: string): Promise<void> {
    const store = new MemoryKeyStore();
    if (withOwner) {
      await store.createOwnerIfAbsent(
        {
          mode: 'prf',
          wrapped: new Uint8Array([1]),
          iv: new Uint8Array(12),
          publicJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
          did: 'did:jwk:owner',
          createdAt: 0,
        },
        { credentialId: new Uint8Array([1]), rpId: 'localhost', mode: 'prf', prfSupported: true },
      );
    }
    holder.store = store;
    window.location.hash = hash;
    const { App } = await import('../../App.js');
    render(<App />);
  }

  it('keeps #/bind reachable by URL', async () => {
    await mountApp(true, '#/bind');
    expect(await screen.findByTestId('screen-bind')).toBeTruthy();
  });

  it('still sends an Owner-less wallet to onboarding', async () => {
    await mountApp(false, '#/agents');
    expect(await screen.findByTestId('screen-onboarding')).toBeTruthy();
    expect(screen.queryByRole('button', { name: labels.bindNewAgent })).toBeNull();
  });
});

describe('Agents screen', () => {
  it('shows one card per agent with its expiry and derived status', async () => {
    await setup();
    expect(screen.getAllByTestId('agent-card').length).toBe(2);
    const first = card(0);
    expect(within(first).getByTestId('agent-status').textContent).toBe(text.agents.pillConnected);
    expect(within(first).getByTestId('agent-until').textContent).toContain(new Date(NOW + 5_000).toISOString().slice(0, 10));
    expect(within(card(1)).getByTestId('agent-status').textContent).toBe(text.agents.pillEnded);
    expect(screen.queryByTestId('policy-notice')).toBeNull();
  });

  it('shows only the newest binding in the main card and the rest under Older connections', async () => {
    await setup({
      seed: async (store) => {
        await store.putBinding({ id: 'b3', agentDid: AGENT, expiresAt: NOW + 9_000, credential: 'x', createdAt: 10 });
        await store.putBinding({ id: 'b4', agentDid: AGENT, expiresAt: NOW + 7_000, credential: 'x', createdAt: 5 });
        await store.putMandate({ id: 'm3', agentDid: AGENT, limits: paymentLimits, expiresAt: NOW + 5_000, credential: 'x', createdAt: 5 });
      },
    });
    expect(screen.getAllByTestId('agent-card').length).toBe(2);
    const first = card(0);
    expect(within(first).getByTestId('agent-until').textContent).toContain(new Date(NOW + 9_000).toISOString().slice(0, 10));
    expect(within(first).getByTestId('limit-per-payment').textContent).toBe(formatUsdc(50_000));
    expect(within(first).getByTestId('limit-per-day').textContent).toBe(formatUsdc(200_000));
    const older = within(first).getByTestId('older-connections');
    const rows = within(older).getAllByTestId('older-connection');
    expect(rows.length).toBe(2);
    for (const row of rows) expect(within(row).getAllByRole('button', { name: labels.revoke }).length).toBe(1);
    // The main area holds one Take back access button for the newest binding, outside the older list.
    const mainButtons = within(first)
      .getAllByRole('button', { name: labels.revoke })
      .filter((b) => !older.contains(b));
    expect(mainButtons.length).toBe(1);
  });

  it('lists an older, higher mandate with its own Take back access button and revokes it alone', async () => {
    const higher = { ...paymentLimits, maxAmountPerPayment: 90_000, maxAmountPerDay: 400_000 };
    const lower = { ...paymentLimits, maxAmountPerPayment: 10_000, maxAmountPerDay: 20_000 };
    const { store } = await setup({
      seed: async (s) => {
        await s.putMandate({ id: 'm-high', agentDid: AGENT, limits: higher, expiresAt: NOW + 5_000, credential: 'x', createdAt: 5 });
        await s.putMandate({ id: 'm-low', agentDid: AGENT, limits: lower, expiresAt: NOW + 5_000, credential: 'x', createdAt: 10 });
      },
    });
    const older = within(card(0)).getByTestId('older-connections');
    const row = within(older)
      .getAllByTestId('older-mandate')
      .find((r) => (r.textContent ?? '').includes(formatUsdc(90_000)));
    if (row === undefined) throw new Error('no row for the higher mandate');
    fireEvent.click(within(row).getByRole('button', { name: labels.revoke }));
    const dialog = screen.getByTestId('revoke-dialog');
    expect(dialog.textContent).toContain('m-high');
    fireEvent.click(within(dialog).getByRole('button', { name: labels.revoke }));
    await waitFor(() => expect(screen.queryByTestId('revoke-dialog')).toBeNull());
    await waitFor(() => expect(listText()).toContain('m-high'));
    expect(listText()).not.toContain('m-low');
    expect(listText()).not.toContain('b1');
    expect(await store.listMandates()).toHaveLength(4);
  });
  it('dims a fully revoked agent and says access was taken back', async () => {
    await setup();
    fireEvent.click(within(card(0)).getByRole('button', { name: labels.revoke }));
    fireEvent.click(within(screen.getByTestId('revoke-dialog')).getByRole('button', { name: labels.revoke }));
    await screen.findByText(text.agents.pillTakenBack);
    const revoked = screen
      .getAllByTestId('agent-card')
      .find((c) => within(c).getByTestId('agent-status').textContent === text.agents.pillTakenBack);
    if (revoked === undefined) throw new Error('no revoked card');
    expect(text.agents.pillTakenBack).toBe('access taken back');
    expect(revoked.className).toContain('card-dimmed');
    expect(within(revoked).queryByRole('button', { name: labels.revoke })).toBeNull();
  });

  it('keeps the list version and publishing state outside Technical details', async () => {
    await setup();
    const details = screen.getByTestId('technical-details');
    const version = screen.getByTestId('publish-version');
    expect(screen.getByTestId('publish-status')).toBeTruthy();
    expect(details.contains(version)).toBe(false);
    expect(details.contains(screen.getByTestId('publish-status'))).toBe(false);
    expect(details.contains(screen.getByTestId('revocation-list-text'))).toBe(true);
  });

  it('shows the Policy_Mode notice in Policy_Mode', async () => {
    await setup({ mode: 'policy' });
    expect(await screen.findByTestId('policy-notice')).toBeTruthy();
  });

  it('requests no Passkey check when the dialog is dismissed', async () => {
    const { request, store } = await setup();
    fireEvent.click(within(card(0)).getByRole('button', { name: labels.revoke }));
    const dialog = screen.getByTestId('revoke-dialog');
    expect(dialog.textContent).toContain('b1');
    expect(dialog.textContent).toContain(AGENT);
    fireEvent.click(within(dialog).getByRole('button', { name: labels.cancel }));
    expect(screen.queryByTestId('revoke-dialog')).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect((await loadRevocationState(store)).state).toBe('ready');
    expect(within(card(0)).getByTestId('agent-status').textContent).toBe(text.agents.pillConnected);
  });

  it('revokes only the chosen credential when the offer is not accepted', async () => {
    const { request } = await setup();
    fireEvent.click(within(card(0)).getByRole('button', { name: labels.revoke }));
    const dialog = screen.getByTestId('revoke-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: labels.revoke }));
    await waitFor(() => expect(listText()).toContain('b1'));
    expect(request).toHaveBeenCalledWith(['revoke']);
    expect(listText()).not.toContain('m1');
  });

  it('also revokes the same agent mandates only when the offer is accepted', async () => {
    await setup();
    fireEvent.click(within(card(0)).getByRole('button', { name: labels.revoke }));
    const dialog = screen.getByTestId('revoke-dialog');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: text.revocation.alsoMandates }));
    fireEvent.click(within(dialog).getByRole('button', { name: labels.revoke }));
    await waitFor(() => expect(listText()).toContain('m1'));
    expect(listText()).toContain('b1');
    expect(listText()).not.toContain('m2');
  });

  it('keeps the list unchanged and shows an error when the Passkey check fails', async () => {
    await setup({ result: { ok: false, reason: 'cancelled' } });
    fireEvent.click(within(card(0)).getByRole('button', { name: labels.revoke }));
    fireEvent.click(within(screen.getByTestId('revoke-dialog')).getByRole('button', { name: labels.revoke }));
    expect((await screen.findByRole('alert')).textContent).toBe(errors.unlock.notApproved);
    expect(within(card(0)).getByTestId('agent-status').textContent).toBe(text.agents.pillConnected);
  });

  it('copies and exports the serialized list', async () => {
    await setup();
    const shown = screen.getByTestId('revocation-list-text').textContent ?? '';
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    fireEvent.click(screen.getByRole('button', { name: labels.copyList }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(shown));

    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole('button', { name: labels.exportList }));
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });

  it('shows the damaged state, offers no Revoke, and resets only after confirmation', async () => {
    const { store, request } = await setup({ listText: 'garbage' });
    expect(screen.getByTestId('list-damaged')).toBeTruthy();
    expect(screen.queryByRole('button', { name: labels.revoke })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: labels.resetList }));
    const dialog = screen.getByTestId('reset-list-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: labels.cancel }));
    expect(await store.getRevocationListText()).toBe('garbage');
    fireEvent.click(screen.getByRole('button', { name: labels.resetList }));
    fireEvent.click(screen.getByRole('button', { name: labels.confirmResetList }));
    await waitFor(() => expect(screen.queryByTestId('list-damaged')).toBeNull());
    expect((await loadRevocationState(store)).state).toBe('ready');
    expect(request).not.toHaveBeenCalled();
  });
});
