import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Did } from '@trick-or-trust/seal';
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

async function setup(opts: { result?: UnlockResult; mode?: 'prf' | 'policy'; listText?: string } = {}) {
  const store = new MemoryKeyStore();
  await store.putBinding({ id: 'b1', agentDid: AGENT, expiresAt: NOW + 5_000, credential: 'x', createdAt: 0 });
  await store.putBinding({ id: 'b2', agentDid: OTHER, expiresAt: NOW - 5, credential: 'x', createdAt: 0 });
  await store.putMandate({ id: 'm1', agentDid: AGENT, limits: {} as never, expiresAt: NOW + 5_000, credential: 'x', createdAt: 0 });
  await store.putMandate({ id: 'm2', agentDid: OTHER, limits: {} as never, expiresAt: NOW + 5_000, credential: 'x', createdAt: 0 });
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
  await screen.findAllByTestId('agent-item');
  return { store, request };
}

function item(id: string): HTMLElement {
  const el = screen.getAllByTestId('agent-item').find((li) => within(li).getByTestId('item-id').textContent === id);
  if (el === undefined) throw new Error(`no item ${id}`);
  return el;
}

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
  it('is visible with an empty list and navigates to #/bind', async () => {
    window.location.hash = '#/agents';
    await renderEmpty();
    fireEvent.click(screen.getByRole('button', { name: labels.bindNewAgent }));
    expect(window.location.hash).toBe('#/bind');
  });

  it('is visible with a non-empty list and navigates to #/bind', async () => {
    window.location.hash = '#/agents';
    await setup();
    fireEvent.click(screen.getByRole('button', { name: labels.bindNewAgent }));
    expect(window.location.hash).toBe('#/bind');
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
  it('lists id, kind, Agent_Did, expiry and derived status', async () => {
    await setup();
    const b1 = item('b1');
    expect(within(b1).getByTestId('item-kind').textContent).toBe('binding');
    expect(within(b1).getByTestId('item-agent').textContent).toBe(AGENT);
    expect(within(b1).getByTestId('item-status').textContent).toBe(text.revocation.statusActive);
    expect(within(item('b2')).getByTestId('item-status').textContent).toBe(text.revocation.statusExpired);
    expect(within(item('m1')).getByTestId('item-kind').textContent).toBe('mandate');
    expect(screen.queryByTestId('policy-notice')).toBeNull();
  });

  it('shows the Policy_Mode notice in Policy_Mode', async () => {
    await setup({ mode: 'policy' });
    expect(await screen.findByTestId('policy-notice')).toBeTruthy();
  });

  it('requests no Passkey check when the dialog is dismissed', async () => {
    const { request, store } = await setup();
    fireEvent.click(within(item('b1')).getByRole('button', { name: labels.revoke }));
    const dialog = screen.getByTestId('revoke-dialog');
    expect(dialog.textContent).toContain('b1');
    expect(dialog.textContent).toContain(AGENT);
    fireEvent.click(within(dialog).getByRole('button', { name: labels.cancel }));
    expect(screen.queryByTestId('revoke-dialog')).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect((await loadRevocationState(store)).state).toBe('ready');
    expect(within(item('b1')).getByTestId('item-status').textContent).toBe(text.revocation.statusActive);
  });

  it('revokes only the chosen credential when the offer is not accepted', async () => {
    const { request } = await setup();
    fireEvent.click(within(item('b1')).getByRole('button', { name: labels.revoke }));
    const dialog = screen.getByTestId('revoke-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: labels.revoke }));
    await waitFor(() => expect(within(item('b1')).getByTestId('item-status').textContent).toBe(text.revocation.statusRevoked));
    expect(request).toHaveBeenCalledWith(['revoke']);
    expect(within(item('m1')).getByTestId('item-status').textContent).toBe(text.revocation.statusActive);
    expect(screen.getByTestId('revocation-list-text').textContent).toContain('b1');
  });

  it('also revokes the same agent mandates only when the offer is accepted', async () => {
    await setup();
    fireEvent.click(within(item('b1')).getByRole('button', { name: labels.revoke }));
    const dialog = screen.getByTestId('revoke-dialog');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: text.revocation.alsoMandates }));
    fireEvent.click(within(dialog).getByRole('button', { name: labels.revoke }));
    await waitFor(() => expect(within(item('m1')).getByTestId('item-status').textContent).toBe(text.revocation.statusRevoked));
    expect(within(item('m2')).getByTestId('item-status').textContent).toBe(text.revocation.statusActive);
  });

  it('keeps the list unchanged and shows an error when the Passkey check fails', async () => {
    await setup({ result: { ok: false, reason: 'cancelled' } });
    fireEvent.click(within(item('b1')).getByRole('button', { name: labels.revoke }));
    fireEvent.click(within(screen.getByTestId('revoke-dialog')).getByRole('button', { name: labels.revoke }));
    expect((await screen.findByRole('alert')).textContent).toBe(errors.unlock.notApproved);
    expect(within(item('b1')).getByTestId('item-status').textContent).toBe(text.revocation.statusActive);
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
