import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { JSX } from 'react';
import { ownerFingerprint, type Did } from '@trick-or-trust/seal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { BASE_SEPOLIA_EXPLORER_ORIGIN } from '../../hosts.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import { createWebAuthnDouble, deterministicPrf, type WebAuthnDouble } from '../../testing/webauthn-double.js';
import { createUnlockGate } from '../../unlock/gate.js';
import { GrantLedger } from '../../unlock/grant-ledger.js';
import { runSetup } from '../../flows/setup.js';
import { errors, explanations, labels, text } from '../messages.js';
import { generateTestKey } from '../../testing/keys.js';
import { Credentials } from './Credentials.js';
import { parseRoute } from '../router.js';
import { Identity } from './Identity.js';
import { Onboarding } from './Onboarding.js';
import { Settings } from './Settings.js';
import { addIncomingChallenge, clearIncomingChallenges } from '../challenge-inbox.js';
import { parseApprovalLink } from '@trick-or-trust/guard/wire';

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

  it('labels the DID as the owner DID', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Identity />);
    await screen.findByTestId('owner-did');
    expect(screen.getByText(text.identity.didLabel).textContent).toBe('Your DID (owner)');
  });

  it('shows the owner fingerprint row', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Identity />);
    // The test id sits on the fingerprint value; the Owner row around it is labelled with the owner label.
    const value = await screen.findByTestId('owner-fingerprint');
    const row = value.closest('.identity-fingerprint-card');
    expect(row?.getAttribute('aria-label')).toBe(text.home.ownerLabel);
    expect(value.textContent?.length ?? 0).toBeGreaterThan(0);
  });

  it('shows the full Owner fingerprint in the Owner row under the Ghost', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    const owner = await rig.store.getOwner();
    const expected = await ownerFingerprint(owner?.did as Did);
    if (!expected.ok) throw new Error('the owner DID has no fingerprint');
    renderScreen(rig, <Identity />);
    const value = await screen.findByTestId('owner-fingerprint');
    const row = value.closest('.identity-fingerprint-card');
    expect(row).not.toBeNull();
    expect(value.classList.contains('fingerprint-display')).toBe(true);
    expect(value.textContent).toBe(expected.value);
    expect(row?.getAttribute('aria-label')).toBe(text.home.ownerLabel);
    const ghost = document.querySelector('.ghost--idle');
    const order = ghost?.compareDocumentPosition(value) ?? 0;
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
  });

  it('keeps the Owner fingerprint card outside the Technical details', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Identity />);
    const card = await screen.findByTestId('owner-fingerprint');
    const details = screen.getByTestId('identity-technical-details') as HTMLDetailsElement;
    expect(details.contains(card)).toBe(false);
  });

  it('collapses the DID in a closed Technical details section', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Identity />);
    const did = await screen.findByTestId('owner-did');
    const details = screen.getByTestId('identity-technical-details') as HTMLDetailsElement;
    expect(details.tagName).toBe('DETAILS');
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toBe(text.agents.technicalDetails);
    expect(details.contains(did)).toBe(true);
  });

  it('keeps the Copy button inside the Technical details section', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Identity />);
    await screen.findByTestId('owner-did');
    const details = screen.getByTestId('identity-technical-details') as HTMLDetailsElement;
    const copyButton = screen.getByRole('button', { name: labels.copy });
    expect(details.contains(copyButton)).toBe(true);
  });

  it('renders the DID with a class and no inline style attribute', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Identity />);
    const did = await screen.findByTestId('owner-did');
    expect(did.hasAttribute('style')).toBe(false);
    expect(did.classList.contains('identity-did')).toBe(true);
  });

  it('shows the idle Ghost above the DID when ready', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Identity />);
    const did = await screen.findByTestId('owner-did');
    const ghost = document.querySelector('.ghost--idle');
    expect(ghost?.querySelector('[data-face="idle"]')).not.toBeNull();
    const order = ghost?.compareDocumentPosition(did) ?? 0;
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
  });

  it('shows the idle Ghost above the Policy_Mode notice', async () => {
    const rig = makeRig(false);
    await setUpOwner(rig);
    renderScreen(rig, <Identity />);
    const notice = await screen.findByTestId('policy-notice');
    const ghost = document.querySelector('.ghost--idle');
    expect(ghost).not.toBeNull();
    const order = ghost?.compareDocumentPosition(notice) ?? 0;
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
  });

  it('shows no Ghost while the owner is loading', () => {
    const rig = makeRig(true);
    vi.spyOn(rig.store, 'getOwner').mockReturnValue(new Promise<undefined>(() => {}));
    renderScreen(rig, <Identity />);
    expect(screen.getByText(text.progress.working)).toBeTruthy();
    expect(document.querySelector('.ghost')).toBeNull();
  });

  it('shows no Ghost on the error state', async () => {
    renderScreen(makeRig(true), <Identity />);
    expect((await screen.findByRole('alert')).textContent).toBe(errors.unlock.keyMissing);
    expect(document.querySelector('.ghost')).toBeNull();
  });

  describe('Copy', () => {
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    afterEach(() => {
      if (original !== undefined) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    });

    it('copies the DID and announces success with role=status', async () => {
      const writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      const rig = makeRig(true);
      await setUpOwner(rig);
      const owner = await rig.store.getOwner();
      renderScreen(rig, <Identity />);
      fireEvent.click(await screen.findByRole('button', { name: labels.copy }));
      const status = await screen.findByText(text.identity.copied);
      expect(status.getAttribute('role')).toBe('status');
      expect(writeText).toHaveBeenCalledWith(owner?.did);
    });

    it('announces failure with role=alert when the clipboard rejects', async () => {
      const writeText = vi.fn(async () => {
        throw new Error('denied');
      });
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      const rig = makeRig(true);
      await setUpOwner(rig);
      renderScreen(rig, <Identity />);
      fireEvent.click(await screen.findByRole('button', { name: labels.copy }));
      const alert = await screen.findByText(errors.identity.copyFailed);
      expect(alert.getAttribute('role')).toBe('alert');
      expect(screen.queryByText(text.identity.copied)).toBeNull();
    });
  });
});

describe('Credentials issuer', () => {
  async function renderWithPerson(issuer: string, registryDid: string | undefined): Promise<void> {
    const rig = makeRig(false);
    if (registryDid !== undefined) {
      rig.services.config = loadWalletConfig({ VITE_REGISTRY_ORIGIN: 'https://registry.example', VITE_REGISTRY_DID: registryDid });
    }
    await rig.store.replacePerson(issuer, {
      id: 'p1',
      issuer,
      name: 'Ada',
      expiresAt: Date.now() + 86_400_000,
      token: 't',
    });
    renderScreen(rig, <Credentials />);
  }

  it('shows "Issued by" the Registry when the issuer equals the configured Registry DID', async () => {
    const key = await generateTestKey();
    await renderWithPerson(key.did, key.did);
    expect((await screen.findByTestId('issuer-label')).textContent).toBe(text.credentials.issuedByRegistry);
  });

  it('shows an unknown issuer when the issuer differs or the config is invalid', async () => {
    const key = await generateTestKey();
    const other = await generateTestKey();
    await renderWithPerson(key.did, other.did);
    expect((await screen.findByTestId('issuer-label')).textContent).toBe(text.credentials.issuedByUnknown);
    cleanup();
    await renderWithPerson(key.did, undefined);
    expect((await screen.findByTestId('issuer-label')).textContent).toBe(text.credentials.issuedByUnknown);
  });

  it('keeps the issuer DID inside a closed details element', async () => {
    const key = await generateTestKey();
    await renderWithPerson(key.did, key.did);
    const summary = await screen.findByTestId('issuer-label');
    const details = summary.closest('details');
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details?.querySelector('code')?.textContent).toBe(key.did);
  });
});

describe('Settings', () => {
  it('shows the active mode and no PrfLossNotice in PRF_Mode, only the lose-this-phone warning in the Security card', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    await waitFor(() => expect(screen.getByTestId('unlock-mode').textContent).toBe(labels.unlockMode.prf));
    expect(screen.queryByTestId('prf-loss-notice')).toBeNull();
    expect(screen.getByText(text.settings.lossWarning).classList.contains('settings-warning')).toBe(true);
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
    await waitFor(() => expect(screen.getByTestId('host-list').textContent).not.toContain('https://clinic.example'));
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




describe('Settings layout (wallet-ghost-polish 10.6)', () => {
  const HOST_A = 'https://clinic.example';
  const HOST_B = 'https://lab.example';
  const countOf = (s: string | null | undefined, part: string): number => (s ?? '').split(part).length - 1;

  it('shows the PRF unlock mode once on the screen, inside the Security card', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    await waitFor(() => expect(screen.getByTestId('unlock-mode').textContent).toBe(labels.unlockMode.prf));
    const security = screen.getByTestId('settings-security');
    expect(security.contains(screen.getByTestId('unlock-mode'))).toBe(true);
    const screenText = screen.getByTestId('screen-settings').textContent;
    expect(countOf(screenText, labels.unlockMode.prf)).toBe(1);
    expect(countOf(security.textContent, labels.unlockMode.prf)).toBe(1);
  });

  it('shows the Policy_Mode unlock mode once on the screen, inside the Security card', async () => {
    const rig = makeRig(false);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    await waitFor(() => expect(screen.getByTestId('unlock-mode').textContent).toBe(labels.unlockMode.policy));
    const security = screen.getByTestId('settings-security');
    expect(security.contains(screen.getByTestId('unlock-mode'))).toBe(true);
    expect(countOf(screen.getByTestId('screen-settings').textContent, labels.unlockMode.policy)).toBe(1);
  });

  it('puts the warning box inside the Security card', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    const notice = await screen.findByText(text.settings.lossWarning);
    expect(screen.getByTestId('settings-security').contains(notice)).toBe(true);
    expect(screen.getByTestId('settings-hosts').contains(notice)).toBe(false);
  });

  it('makes Test unlock a card button inside the Security card', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    await waitFor(() => expect(screen.getByTestId('unlock-mode').textContent).toBe(labels.unlockMode.prf));
    const test = within(screen.getByTestId('settings-security')).getByRole('button', { name: labels.testUnlock });
    expect(test.classList.contains('card-button')).toBe(true);
  });

  it('shows each host as a row with a Remove text action on the right', async () => {
    const rig = makeRig(false);
    await rig.store.setHosts([HOST_A, HOST_B]);
    renderScreen(rig, <Settings />);
    const list = await screen.findByTestId('host-list');
    const storedRows = (): HTMLElement[] => within(list).getAllByRole('listitem').filter((li) => li.querySelector('button') !== null);
    await waitFor(() => expect(storedRows().length).toBe(2));
    const rows = storedRows();
    for (const [i, host] of [HOST_A, HOST_B].entries()) {
      const row = rows[i] as HTMLElement;
      expect(row.classList.contains('host-row')).toBe(true);
      expect(row.querySelector('.host-text')?.textContent).toBe(host);
      const remove = row.lastElementChild as HTMLElement;
      expect(remove.tagName).toBe('BUTTON');
      expect(remove.textContent).toBe('Remove');
      expect(remove.classList.contains('host-remove')).toBe(true);
      expect(remove.classList.contains('card-button')).toBe(false);
      expect(remove.getAttribute('aria-label')).toBe(`${labels.removeHost}: ${host}`);
    }
  });

  it('puts the host label above its input inside the Allowed hosts card', async () => {
    const rig = makeRig(false);
    renderScreen(rig, <Settings />);
    const hostsCard = screen.getByTestId('settings-hosts');
    const input = await within(hostsCard).findByLabelText(labels.hostField);
    const label = input.closest('label') as HTMLLabelElement;
    expect(label.classList.contains('field')).toBe(true);
    expect(label.firstChild?.textContent).toBe(labels.hostField);
    expect(label.querySelector('input')).toBe(input);
  });

  it('puts Add host as a card button below the host rows, inside the Allowed hosts card', async () => {
    const rig = makeRig(false);
    await rig.store.setHosts([HOST_A]);
    renderScreen(rig, <Settings />);
    const hostsCard = screen.getByTestId('settings-hosts');
    await waitFor(() => expect(within(hostsCard).getAllByRole('listitem').filter((li) => li.querySelector('button') !== null).length).toBe(1));
    const add = within(hostsCard).getByRole('button', { name: labels.addHost });
    const list = screen.getByTestId('host-list');
    expect(add.classList.contains('card-button')).toBe(true);
    expect(list.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
  });

  it('places the Security and Allowed hosts cards in one stack, each titled with a card title', () => {
    const rig = makeRig(false);
    renderScreen(rig, <Settings />);
    const security = screen.getByTestId('settings-security');
    const hostsCard = screen.getByTestId('settings-hosts');
    expect(security.classList.contains('card-v2')).toBe(true);
    expect(hostsCard.classList.contains('card-v2')).toBe(true);
    expect(security.parentElement).toBe(hostsCard.parentElement);
    expect(security.parentElement?.classList.contains('settings-stack')).toBe(true);
    expect(security.querySelector('.agent-title')?.textContent).toBe(text.settings.lockedTitle);
    expect(hostsCard.querySelector('.agent-title')?.textContent).toBe(text.settings.hosts);
  });
});

describe('Delete all Wallet data card (wallet-ghost-polish 11.2)', () => {
  it('puts Delete all Wallet data in its own card after the Allowed hosts card, as the last card on the screen', () => {
    const rig = makeRig(false);
    renderScreen(rig, <Settings />);
    const hostsCard = screen.getByTestId('settings-hosts');
    const deleteCard = screen.getByTestId('settings-delete');
    expect(deleteCard.classList.contains('card-v2')).toBe(true);
    expect(within(deleteCard).getByRole('heading', { name: text.settings.resetTitle })).toBeTruthy();
    expect(deleteCard.parentElement).toBe(hostsCard.parentElement);
    expect(hostsCard.compareDocumentPosition(deleteCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
    expect(deleteCard.parentElement?.lastElementChild).toBe(deleteCard);
  });

  it('gives the Delete card title the same class as the Security title', () => {
    const rig = makeRig(false);
    renderScreen(rig, <Settings />);
    const securityTitle = within(screen.getByTestId('settings-security')).getByRole('heading', {
      name: text.settings.lockedTitle,
    });
    const deleteTitle = within(screen.getByTestId('settings-delete')).getByRole('heading', {
      name: text.settings.resetTitle,
    });
    expect(deleteTitle.classList.contains('agent-title')).toBe(true);
    expect(deleteTitle.className).toBe(securityTitle.className);
  });

  it('makes Reset the Wallet a card button with the danger outline class, inside the Delete card after its text', async () => {
    const rig = makeRig(false);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    const reset = await screen.findByRole('button', { name: labels.reset });
    expect(reset.textContent).toBe(labels.reset);
    expect(reset.classList.contains('card-button')).toBe(true);
    expect(reset.classList.contains('button-danger-outline')).toBe(true);
    const card = screen.getByTestId('settings-delete');
    const body = within(card).getByText(text.settings.resetBody);
    expect(reset.parentElement).toBe(card);
    expect(card.children[0]?.tagName).toBe('H2');
    expect(card.children[1]).toBe(body);
    expect(card.children[2]).toBe(reset);
  });

  it('opens the confirmation inside the Delete card, shows the card text once, and keeps data on cancel', async () => {
    const rig = makeRig(false);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    fireEvent.click(await screen.findByRole('button', { name: labels.reset }));
    const card = screen.getByTestId('settings-delete');
    expect(within(card).getByTestId('reset-confirm')).toBeTruthy();
    expect(within(card).getAllByText(text.settings.resetConfirm)).toHaveLength(1);
    fireEvent.click(within(card).getByRole('button', { name: labels.cancel }));
    expect((await within(card).findByTestId('reset-message')).textContent).toBe(errors.reset.nothingDeleted);
    expect(within(card).getByText(text.settings.resetBody)).toBeTruthy();
    expect(await rig.store.getOwner()).toBeDefined();
  });

  it('shows the confirmation right after the card text and hides Reset while it is open', async () => {
    const rig = makeRig(false);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    fireEvent.click(await screen.findByRole('button', { name: labels.reset }));
    const card = screen.getByTestId('settings-delete');
    const dialog = within(card).getByTestId('reset-confirm');
    expect(card.children[0]?.tagName).toBe('H2');
    expect(card.children[1]).toBe(dialog);
    expect(within(card).queryByRole('button', { name: labels.reset })).toBeNull();
  });

  it('puts the confirm and cancel buttons full width in one confirm-actions column', async () => {
    const rig = makeRig(false);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    fireEvent.click(await screen.findByRole('button', { name: labels.reset }));
    const confirm = screen.getByRole('button', { name: labels.confirmReset });
    const cancel = screen.getByRole('button', { name: labels.cancel });
    const column = confirm.parentElement as HTMLElement;
    expect(column.classList.contains('confirm-actions')).toBe(true);
    expect(cancel.parentElement).toBe(column);
    expect(confirm.classList.contains('card-button')).toBe(true);
    expect(cancel.classList.contains('card-button')).toBe(true);
    expect(confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
  });
});

describe('Home header (wallet-ghost-polish 8.1)', () => {
  it('shows the Ghost speech bubble as a button, with "Tap me" in the accent span', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Identity />);

    await screen.findByTestId('owner-did');
    const bubble = screen.getByRole('button', { name: 'Want to know more? Tap me' });
    expect(bubble.tagName).toBe('BUTTON');
    expect(bubble.textContent).toBe('Want to know more? Tap me');
    expect(bubble.querySelector('.home-ghost-bubble-accent')?.textContent).toBe(text.home.bubbleAction);
    expect(bubble.hasAttribute('style')).toBe(false);
  });

  it('navigates to the explain route when the bubble is clicked', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Identity />);

    fireEvent.click(await screen.findByRole('button', { name: 'Want to know more? Tap me' }));
    expect(parseRoute(window.location.hash)).toBe('explain');
    expect(window.location.hash).toBe('#/explain');
  });

  it('shows the wordmark as the page heading and the slogan under it', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Identity />);

    await screen.findByTestId('owner-did');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(text.appName);
    expect(screen.getByText(text.home.slogan).tagName).toBe('P');
  });
});

describe('Home status card (wallet-ghost-polish 8.2)', () => {
  const RELAY = 'https://relay.example';
  const RELAY_ID = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';

  const pending = (nonce: string, expiresAt = Date.now() + 600_000) => ({
    nonce,
    audience: 'Clinic',
    purpose: 'Visit',
    expiresAt,
  });

  beforeEach(() => clearIncomingChallenges());
  afterEach(() => clearIncomingChallenges());

  it('shows the All quiet card with a gray dot and the idle Ghost when nothing waits', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Identity />);

    const card = await screen.findByTestId('home-status');
    expect(card.getAttribute('data-state')).toBe('quiet');
    expect(card.classList.contains('home-status--waiting')).toBe(false);
    expect(card.querySelector('.home-status-dot--quiet')).not.toBeNull();
    expect(screen.getByText(text.home.quietTitle).textContent).toBe('All quiet');
    expect(screen.getByText(text.home.quietLine).textContent).toBe('Nothing is waiting for your signature.');
    expect(screen.queryByRole('button', { name: text.home.review })).toBeNull();
    expect(document.querySelector('.ghost--idle')).not.toBeNull();
    expect(document.querySelector('.ghost--waiting')).toBeNull();
  });

  it('shows one waiting request with an orange card, a Review button and the waiting Ghost', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    addIncomingChallenge({ challenge: pending('n-home-one') });
    renderScreen(rig, <Identity />);

    const card = await screen.findByTestId('home-status');
    expect(card.getAttribute('data-state')).toBe('waiting');
    expect(card.classList.contains('home-status--waiting')).toBe(true);
    expect(card.querySelector('.home-status-dot--waiting')).not.toBeNull();
    expect(screen.getByText('1 request waiting').tagName).toBe('P');
    expect(screen.getByText('Your agent wants to run a command.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Review' }).classList.contains('btn-video-primary')).toBe(true);
    expect(document.querySelector('.ghost--waiting')).not.toBeNull();
    expect(document.querySelector('.ghost--idle')).toBeNull();
  });

  it('uses the plural title for two waiting requests', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    addIncomingChallenge({ challenge: pending('n-home-a') });
    addIncomingChallenge({ challenge: pending('n-home-b') });
    renderScreen(rig, <Identity />);

    await screen.findByTestId('home-status');
    expect(screen.getByText('2 requests waiting')).toBeTruthy();
    expect(screen.queryByText('1 request waiting')).toBeNull();
  });

  it('does not count a request whose time has run out', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    addIncomingChallenge({ challenge: pending('n-home-old', Date.now() - 1_000) });
    renderScreen(rig, <Identity />);

    const card = await screen.findByTestId('home-status');
    expect(card.getAttribute('data-state')).toBe('quiet');
    expect(document.querySelector('.ghost--waiting')).toBeNull();
  });

  it('opens the approval route for a request that came through a relay when Review is clicked', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    addIncomingChallenge({ challenge: pending('n-home-relay'), relay: { origin: RELAY, id: RELAY_ID } });
    renderScreen(rig, <Identity />);

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    expect(parseRoute(window.location.hash)).toBe('approve');
    expect(parseApprovalLink(window.location.hash)).toEqual({ ok: true, value: { relay: RELAY, id: RELAY_ID } });
  });

  it('opens the Requests tab when Review is clicked on a request without a relay', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    addIncomingChallenge({ challenge: pending('n-home-qr') });
    renderScreen(rig, <Identity />);

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    expect(window.location.hash).toBe('#/challenges');
  });

  it('counts only the pending request when the store holds an approved and a denied one', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    const now = Date.now();
    await rig.store.putChallenge({ nonce: 'n-home-approved', audience: 'Clinic', purpose: 'Visit', expiresAt: now + 600_000, state: 'approved', decidedAt: now });
    await rig.store.putChallenge({ nonce: 'n-home-denied', audience: 'Clinic', purpose: 'Visit', expiresAt: now + 600_000, state: 'denied', decidedAt: now });
    await rig.store.putChallenge({ nonce: 'n-home-open', audience: 'Clinic', purpose: 'Visit', expiresAt: now + 600_000, state: 'pending' });
    addIncomingChallenge({ challenge: pending('n-home-approved') });
    addIncomingChallenge({ challenge: pending('n-home-denied') });
    addIncomingChallenge({ challenge: pending('n-home-open'), relay: { origin: RELAY, id: RELAY_ID } });
    renderScreen(rig, <Identity />);

    const card = await screen.findByTestId('home-status');
    expect(card.getAttribute('data-state')).toBe('waiting');
    expect(screen.getByText('1 request waiting')).toBeTruthy();
    expect(screen.queryByText('3 requests waiting')).toBeNull();

    // Review opens the pending request, the one with a relay, not the decided ones.
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(parseApprovalLink(window.location.hash)).toEqual({ ok: true, value: { relay: RELAY, id: RELAY_ID } });
  });

  it.each(['approved', 'denied'] as const)(
    'shows All quiet when the only request is already %s but not closed',
    async (state) => {
      const rig = makeRig(true);
      await setUpOwner(rig);
      const now = Date.now();
      await rig.store.putChallenge({ nonce: `n-home-${state}`, audience: 'Clinic', purpose: 'Visit', expiresAt: now + 600_000, state, decidedAt: now });
      addIncomingChallenge({ challenge: pending(`n-home-${state}`) });
      renderScreen(rig, <Identity />);

      const card = await screen.findByTestId('home-status');
      expect(card.getAttribute('data-state')).toBe('quiet');
      expect(screen.getByText(text.home.quietTitle).textContent).toBe('All quiet');
      expect(screen.queryByRole('button', { name: text.home.review })).toBeNull();
      expect(document.querySelector('.ghost--waiting')).toBeNull();
    },
  );
});

describe('Settings screen: wallet polish (groups, built-in places)', () => {
  it('shows the subtitle, the three groups in order, and the loss warning in the Security card', async () => {
    const rig = makeRig(true);
    await setUpOwner(rig);
    renderScreen(rig, <Settings />);
    expect(await screen.findByText(text.settings.subtitle)).toBeTruthy();
    const groups = Array.from(document.querySelectorAll('.section-label')).map((p) => p.textContent);
    expect(groups).toEqual([text.settings.groupSecurity, text.settings.groupPlaces, text.settings.groupDanger]);
    const warning = screen.getByText(text.settings.lossWarning);
    expect(warning.classList.contains('settings-warning')).toBe(true);
    expect(screen.getByTestId('settings-security').contains(warning)).toBe(true);
  });

  it('lists the Registry, the Relay and the explorer of this deployment as built in, with no Remove action', async () => {
    const rig = makeRig(false);
    const registryDid = (await generateTestKey()).did;
    rig.services.config = loadWalletConfig({
      VITE_REGISTRY_ORIGIN: 'https://registry.example',
      VITE_REGISTRY_DID: registryDid,
      VITE_DEMO_HOSTS: 'https://relay.example',
    });
    renderScreen(rig, <Settings />);
    const rows = await screen.findAllByTestId('host-builtin');
    expect(rows.map((r) => r.querySelector('.host-name')?.textContent)).toEqual([
      text.settings.registryName,
      text.settings.relayName,
      text.settings.explorerName,
    ]);
    expect(rows.map((r) => r.querySelector('.host-text')?.textContent)).toEqual([
      'https://registry.example',
      'https://relay.example',
      BASE_SEPOLIA_EXPLORER_ORIGIN,
    ]);
    for (const row of rows) {
      expect(within(row).getByText(text.settings.builtIn).classList.contains('pill')).toBe(true);
      expect(row.querySelector('button')).toBeNull();
    }
  });

  it('gives the add button the dashed class, with the "Add another place" label', async () => {
    const rig = makeRig(false);
    renderScreen(rig, <Settings />);
    const add = within(screen.getByTestId('settings-hosts')).getByRole('button', { name: 'Add another place' });
    expect(add.classList.contains('button-dashed')).toBe(true);
    expect(add.classList.contains('card-button')).toBe(true);
  });
});
