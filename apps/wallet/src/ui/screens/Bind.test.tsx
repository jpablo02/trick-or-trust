import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import type { OwnerKeyRecord, StoredPerson } from '../../store/types.js';
import { generateTestKey } from '../../testing/keys.js';
import { bindScreen, errors, labels, text } from '../messages.js';
import { Bind, shortenDid } from './Bind.js';

const issue = vi.fn();
vi.mock('../../flows/binding.js', async (importActual) => ({
  ...(await importActual<typeof import('../../flows/binding.js')>()),
  issueOwnerBinding: (...args: unknown[]) => issue(...args),
}));

const ISSUER = 'https://registry.example';
const NOW = Date.UTC(2026, 5, 1);

async function setup(mode: 'prf' | 'policy', withPerson = true) {
  const store = new MemoryKeyStore();
  const owner = await generateTestKey();
  const agent = await generateTestKey();
  store.getOwner = async () => ({ mode, did: owner.did, createdAt: NOW }) as unknown as OwnerKeyRecord;
  if (withPerson) {
    const p: StoredPerson = { id: 'p1', issuer: ISSUER, name: 'Victor Frankenstein', expiresAt: NOW + 1e9, token: 't' };
    await store.replacePerson(ISSUER, p);
  }
  const key = await generateTestKey();
  const services: AppServices = {
    store,
    ledger: {} as AppServices['ledger'],
    gate: {} as AppServices['gate'],
    port: {} as AppServices['port'],
    clock: () => NOW,
    fetch: (() => Promise.reject(new Error('no network'))) as typeof fetch,
    config: loadWalletConfig({ VITE_REGISTRY_ORIGIN: ISSUER, VITE_REGISTRY_DID: key.did }),
    refreshHosts: async () => undefined,
  };
  render(
    <AppProvider services={services}>
      <Bind />
    </AppProvider>,
  );
  return { owner, agent };
}

async function toConfirm(agentDid: string): Promise<void> {
  fireEvent.change(await screen.findByLabelText(bindScreen.agentField), { target: { value: agentDid } });
  fireEvent.click(screen.getByRole('button', { name: bindScreen.next }));
}

beforeEach(() => issue.mockReset());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Bind screen', () => {
  it('shows the confirmation with the short DID, owner name and 30 days preselected', async () => {
    const { agent } = await setup('prf');
    await toConfirm(agent.did);
    expect(screen.getByText(bindScreen.confirmTitle)).toBeTruthy();
    expect(screen.getByTestId('bind-agent').textContent).toBe(shortenDid(agent.did));
    expect(screen.getByTestId('bind-agent').textContent).not.toBe(agent.did);
    expect(screen.getByTestId('bind-owner').textContent).toBe('Victor Frankenstein');
    for (const days of [1, 7, 30] as const) {
      expect(screen.getByLabelText(bindScreen.validityOption[days])).toBeTruthy();
    }
    expect((screen.getByLabelText(bindScreen.validityOption[30]) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('button', { name: labels.bind })).toBeTruthy();
    expect(screen.getByRole('button', { name: labels.cancel })).toBeTruthy();
    expect(screen.queryByTestId('policy-notice')).toBeNull();
  });

  it('shows the Policy_Mode notice only in policy mode', async () => {
    await setup('policy');
    expect(await screen.findByTestId('policy-notice')).toBeTruthy();
  });

  it('rejects an invalid DID, the owner own key, and a missing person credential', async () => {
    const { owner } = await setup('prf');
    await toConfirm('not-a-did');
    expect((await screen.findByRole('alert')).textContent).toBe(errors.binding.invalidRequest);
    await toConfirm(owner.did);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(bindScreen.ownKey));
    expect(screen.queryByTestId('bind-confirm')).toBeNull();
  });

  it('blocks the binding when there is no person credential', async () => {
    const { agent } = await setup('prf', false);
    await toConfirm(agent.did);
    expect((await screen.findByRole('alert')).textContent).toBe(errors.binding.noPerson);
  });

  it('cancel returns to the input without signing', async () => {
    const { agent } = await setup('prf');
    await toConfirm(agent.did);
    fireEvent.click(screen.getByRole('button', { name: labels.cancel }));
    expect(await screen.findByLabelText(bindScreen.agentField)).toBeTruthy();
    expect(issue).not.toHaveBeenCalled();
  });

  it('issues with the chosen validity, then offers Copy and Share', async () => {
    const { agent } = await setup('prf');
    issue.mockResolvedValue({ ok: true, value: { id: 'b1', agentDid: agent.did, expiresAt: 1, credential: 'cred.jwt', createdAt: 1 } });
    const writeText = vi.fn().mockResolvedValue(undefined);
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText }, share });
    await toConfirm(agent.did);
    fireEvent.click(screen.getByLabelText(bindScreen.validityOption[7]));
    fireEvent.click(screen.getByRole('button', { name: labels.bind }));
    expect((await screen.findByTestId('bind-done')).textContent).toContain(text.binding.done);
    expect(issue.mock.calls[0]?.[0]).toEqual({ agentDid: agent.did, validityDays: 7 });

    fireEvent.click(screen.getByRole('button', { name: bindScreen.copy }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('cred.jwt'));
    fireEvent.click(screen.getByRole('button', { name: bindScreen.share }));
    await waitFor(() => expect(share).toHaveBeenCalledWith({ text: 'cred.jwt' }));
  });

  it('shows a mapped error and keeps the confirmation when signing is not approved', async () => {
    const { agent } = await setup('prf');
    issue.mockResolvedValue({ ok: false, error: { code: 'not_confirmed', reason: 'cancelled' } });
    await toConfirm(agent.did);
    fireEvent.click(screen.getByRole('button', { name: labels.bind }));
    expect((await screen.findByRole('alert')).textContent).toBe(errors.unlock.notApproved);
    expect(screen.getByTestId('bind-confirm')).toBeTruthy();
  });
});
