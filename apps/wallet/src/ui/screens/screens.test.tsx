import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { JSX } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import { createWebAuthnDouble, deterministicPrf, type WebAuthnDouble } from '../../testing/webauthn-double.js';
import { createUnlockGate } from '../../unlock/gate.js';
import { GrantLedger } from '../../unlock/grant-ledger.js';
import { runSetup } from '../../flows/setup.js';
import { errors, explanations, labels, text } from '../messages.js';
import { Identity } from './Identity.js';
import { Onboarding } from './Onboarding.js';
import { Settings } from './Settings.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

/**
 * Under jsdom, TextEncoder returns Node Uint8Arrays that fail the global instanceof Uint8Array.
 * Re-wrapping the assertion bytes keeps the Assertion_Check strict.
 */
function realmSafe(inner: WebAuthnDouble): WebAuthnDouble {
  const wrap = (b: Uint8Array): Uint8Array => new Uint8Array(b);
  const originalGet = inner.get.bind(inner);
  inner.get = async (opts) => {
    const r = await originalGet(opts);
    return { ...r, credentialId: wrap(r.credentialId), clientDataJSON: wrap(r.clientDataJSON), authenticatorData: wrap(r.authenticatorData) };
  };
  return inner;
}

interface Rig {
  services: AppServices;
  store: MemoryKeyStore;
  double: WebAuthnDouble;
}

function makeRig(prf: boolean): Rig {
  const store = new MemoryKeyStore();
  const double = realmSafe(createWebAuthnDouble({
    origin: window.location.origin,
    rpId: window.location.hostname,
    ...(prf ? { prfOutput: deterministicPrf('screens') } : {}),
  }));
  const ledger = new GrantLedger();
  const clock = (): number => Date.now();
  const gate = createUnlockGate({ port: double, store, ledger, clock, origin: window.location.origin });
  const services: AppServices = {
    store,
    ledger,
    gate,
    port: double,
    clock,
    fetch: globalThis.fetch,
    config: loadWalletConfig({}),
    refreshHosts: async () => {},
  };
  return { services, store, double };
}

async function setUpOwner(rig: Rig): Promise<void> {
  const result = await runSetup({
    port: rig.double,
    store: rig.store,
    clock: rig.services.clock,
    origin: window.location.origin,
    rpId: window.location.hostname,
  });
  expect(result).toMatchObject({ ok: true });
}

function renderScreen(rig: Rig, screenEl: JSX.Element): void {
  render(<AppProvider services={rig.services}>{screenEl}</AppProvider>);
}

beforeEach(() => {
  window.location.hash = '';
});
afterEach(cleanup);

describe('Onboarding', () => {
  it('shows no notice or Continue before setup finishes', async () => {
    renderScreen(makeRig(true), <Onboarding />);
    await screen.findByTestId('screen-onboarding');
    expect(screen.queryByTestId('prf-loss-notice')).toBeNull();
    expect(screen.queryByTestId('policy-notice')).toBeNull();
    expect(screen.queryByRole('button', { name: labels.continue })).toBeNull();
  });

  it('shows the PrfLossNotice before Continue in PRF_Mode', async () => {
    renderScreen(makeRig(true), <Onboarding />);
    fireEvent.click(await screen.findByRole('button', { name: labels.startSetup }));
    expect((await screen.findByTestId('prf-loss-notice')).textContent).toBe(explanations.prfLossNotice);
    expect(screen.queryByTestId('policy-notice')).toBeNull();
    expect(screen.getByRole('button', { name: labels.continue })).toBeTruthy();
  });

  it('shows the Policy_Mode notice before Continue in Policy_Mode', async () => {
    renderScreen(makeRig(false), <Onboarding />);
    fireEvent.click(await screen.findByRole('button', { name: labels.startSetup }));
    expect((await screen.findByTestId('policy-notice')).textContent).toBe(explanations.policyModeNotice);
    expect(screen.queryByTestId('prf-loss-notice')).toBeNull();
    expect(screen.getByRole('button', { name: labels.continue })).toBeTruthy();
  });

  it('reports a failed passkey registration and allows a retry', async () => {
    const rig = makeRig(true);
    rig.double.settings.outcome = 'cancel';
    renderScreen(rig, <Onboarding />);
    fireEvent.click(await screen.findByRole('button', { name: labels.startSetup }));
    expect((await screen.findByRole('alert')).textContent).toBe(errors.setup.passkeyNotRegistered);
    expect(await rig.store.getOwner()).toBeUndefined();
    expect((screen.getByRole('button', { name: labels.startSetup }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('Identity', () => {
  it('shows the full Owner_Did', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    const owner = await rig.store.getOwner();
    renderScreen(rig, <Identity />);
    const did = await screen.findByTestId('owner-did', undefined, { timeout: 1000 });
    expect(did.textContent).toBe(owner?.did);
    expect(did.textContent?.startsWith('did:jwk:')).toBe(true);
    expect(screen.queryByTestId('policy-notice')).toBeNull();
  });

  it('shows the Policy_Mode notice in Policy_Mode', async () => {
    const rig = makeRig(false);
    await setUpOwner(rig);
    renderScreen(rig, <Identity />);
    expect(await screen.findByTestId('policy-notice')).toBeTruthy();
  });
});

describe('Settings', () => {
  it('shows the active mode and the PrfLossNotice in PRF_Mode', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    await waitFor(() => expect(screen.getByTestId('unlock-mode').textContent).toBe(labels.unlockMode.prf));
    expect(screen.getByTestId('prf-loss-notice')).toBeTruthy();
  });

  it('shows the active mode and no PrfLossNotice in Policy_Mode', async () => {
    const rig = makeRig(false);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    await waitFor(() => expect(screen.getByTestId('unlock-mode').textContent).toBe(labels.unlockMode.policy));
    expect(screen.queryByTestId('prf-loss-notice')).toBeNull();
  });

  it('rejects an invalid host with a reason and leaves the stored hosts unchanged', async () => {
    const rig = makeRig(false);
    renderScreen(rig, <Settings />);
    const input = await screen.findByLabelText(labels.hostField);
    fireEvent.change(input, { target: { value: 'https://example.com/path' } });
    fireEvent.click(screen.getByRole('button', { name: labels.addHost }));
    expect((await screen.findByTestId('host-error')).textContent).toBe(errors.host.hasPath);
    expect(await rig.store.getHosts()).toEqual([]);
    fireEvent.change(input, { target: { value: 'http://example.com' } });
    fireEvent.click(screen.getByRole('button', { name: labels.addHost }));
    await waitFor(() => expect(screen.getByTestId('host-error').textContent).toBe(errors.host.schemeNotAllowed));
    expect(await rig.store.getHosts()).toEqual([]);
  });

  it('adds and removes a valid host', async () => {
    const rig = makeRig(false);
    renderScreen(rig, <Settings />);
    const input = await screen.findByLabelText(labels.hostField);
    fireEvent.change(input, { target: { value: 'https://clinic.example' } });
    fireEvent.click(screen.getByRole('button', { name: labels.addHost }));
    await waitFor(() => expect(screen.getByTestId('host-list').textContent).toContain('https://clinic.example'));
    expect(await rig.store.getHosts()).toEqual(['https://clinic.example']);
    fireEvent.click(screen.getByRole('button', { name: `${labels.removeHost}: https://clinic.example` }));
    await waitFor(() => expect(screen.getByTestId('host-list').textContent).toBe(''));
    expect(await rig.store.getHosts()).toEqual([]);
  });

  it('keeps all data when the delete-all confirmation is cancelled', async () => {
    const rig = makeRig(false);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    fireEvent.click(await screen.findByRole('button', { name: labels.reset }));
    expect(screen.getByTestId('reset-confirm')).toBeTruthy();
    expect(await rig.store.getOwner()).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: labels.cancel }));
    expect((await screen.findByTestId('reset-message')).textContent).toBe(errors.reset.nothingDeleted);
    expect(await rig.store.getOwner()).toBeDefined();
  });

  it('deletes everything after confirmation', async () => {
    const rig = makeRig(false);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    fireEvent.click(await screen.findByRole('button', { name: labels.reset }));
    fireEvent.click(screen.getByRole('button', { name: labels.confirmReset }));
    await waitFor(async () => expect(await rig.store.getOwner()).toBeUndefined());
    expect(await rig.store.getPasskey()).toBeUndefined();
    expect((await screen.findByTestId('reset-message')).textContent).toBe(text.settings.deleted);
  });

  it('keeps all data when the removal fails', async () => {
    const rig = makeRig(false);
    await setUpOwner(rig);
    vi.spyOn(rig.store, 'deleteAll').mockRejectedValueOnce(new Error('boom'));
    renderScreen(rig, <Settings />);
    fireEvent.click(await screen.findByRole('button', { name: labels.reset }));
    fireEvent.click(screen.getByRole('button', { name: labels.confirmReset }));
    expect((await screen.findByTestId('reset-message')).textContent).toBe(errors.reset.nothingDeleted);
    expect(await rig.store.getOwner()).toBeDefined();
  });

  it('offers the reset when the PRF output goes missing, and deletes nothing before confirmation', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    await waitFor(() => expect(screen.getByTestId('unlock-mode').textContent).toBe(labels.unlockMode.prf));
    rig.double.settings.prfOutput = undefined;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: labels.testUnlock }));
    });
    expect((await screen.findByTestId('unlock-message')).textContent).toBe(errors.unlock.cannotUnlock);
    expect(await rig.store.getOwner()).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: labels.reset }));
    expect(screen.getByTestId('reset-confirm')).toBeTruthy();
    expect(await rig.store.getOwner()).toBeDefined();
  });
});



