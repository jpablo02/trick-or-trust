import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { JSX } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { printOffer, PRE_AUTHORIZED_GRANT, type CredentialOffer } from '../../flows/offer.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import type { StoredPerson } from '../../store/types.js';
import { generateTestKey } from '../../testing/keys.js';
import { CONNECT_PAYLOAD_PREFIX, encodeBindPayload, encodeConnectPayload } from '@trick-or-trust/guard/wire';
import { clearPendingConnect, peekPendingConnect } from '../pending-connect.js';
import { decodeFrame } from '../../qr/scan.js';
import { errors, guardUi, labels, text } from '../messages.js';
import { clearPendingBind, peekPendingBind } from '../pending-bind.js';
import { clearPendingOffer, captureLaunchOffer, peekPendingOffer, readLaunchOffer, setPendingOffer } from '../pending-offer.js';
import { Credentials } from './Credentials.js';
import { OfferReview } from './OfferReview.js';
import { Scan } from './Scan.js';

const camera: { codes: string[] | undefined } = { codes: undefined };
vi.mock('../../qr/scan.js', async (importActual) => ({
  ...(await importActual<typeof import('../../qr/scan.js')>()),
  openCamera: async (...args: unknown[]) => {
    if (camera.codes === undefined) {
      return (await importActual<typeof import('../../qr/scan.js')>()).openCamera(...(args as [HTMLVideoElement]));
    }
    return { getTracks: () => [] } as unknown as MediaStream;
  },
  scanQr: async function* () {
    const codes = camera.codes ?? [];
    camera.codes = undefined;
    for (const code of codes) yield code;
  },
}));

const runIssuance = vi.fn();
vi.mock('../../flows/issuance.js', () => ({ runIssuance: (...args: unknown[]) => runIssuance(...args) }));

const ISSUER = 'https://registry.example';
const NOW = Date.UTC(2026, 5, 1);
const offer: CredentialOffer = {
  credential_issuer: ISSUER,
  credential_configuration_ids: ['PersonCredential'],
  grants: { [PRE_AUTHORIZED_GRANT]: { 'pre-authorized_code': 'code-123' } },
};

const person = (over: Partial<StoredPerson> = {}): StoredPerson => ({
  id: 'p1',
  issuer: ISSUER,
  name: 'Victor Frankenstein',
  expiresAt: NOW + 86_400_000,
  token: 'tok',
  ...over,
});

let fetchCalls = 0;

async function makeServices(store = new MemoryKeyStore()): Promise<AppServices> {
  const key = await generateTestKey();
  const config = loadWalletConfig({ VITE_REGISTRY_ORIGIN: ISSUER, VITE_REGISTRY_DID: key.did });
  return {
    store,
    ledger: {} as AppServices['ledger'],
    gate: {} as AppServices['gate'],
    port: {} as AppServices['port'],
    clock: () => NOW,
    fetch: (() => {
      fetchCalls += 1;
      return Promise.reject(new Error('no network expected'));
    }) as typeof fetch,
    config,
    refreshHosts: async () => undefined,
  };
}

function renderScreen(ui: JSX.Element, services: AppServices): void {
  render(<AppProvider services={services}>{ui}</AppProvider>);
}

beforeEach(() => {
  fetchCalls = 0;
  runIssuance.mockReset();
  clearPendingOffer();
  clearPendingBind();
  camera.codes = undefined;
  window.location.hash = '';
});
afterEach(cleanup);

describe('Credentials screen', () => {
  it('shows name, issuer, expiry as labeled fields without any network request', async () => {
    const store = new MemoryKeyStore();
    await store.replacePerson(ISSUER, person());
    renderScreen(<Credentials />, await makeServices(store));
    expect(await screen.findByText('Victor Frankenstein')).toBeTruthy();
    expect(screen.getByText(text.credentials.name)).toBeTruthy();
    expect(screen.getByText(text.credentials.issuer)).toBeTruthy();
    expect(screen.getByText(text.credentials.expires)).toBeTruthy();
    expect(screen.queryByTestId('expired-label')).toBeNull();
    expect(fetchCalls).toBe(0);
  });

  it('marks an expired credential and keeps it deletable', async () => {
    const store = new MemoryKeyStore();
    await store.replacePerson(ISSUER, person({ expiresAt: NOW - 1 }));
    renderScreen(<Credentials />, await makeServices(store));
    expect((await screen.findByTestId('expired-label')).textContent).toContain('expired');
    expect(screen.getByRole('button', { name: labels.deleteCredential })).toBeTruthy();
  });

  it('keeps the credential when the delete dialog is dismissed, removes it when confirmed', async () => {
    const store = new MemoryKeyStore();
    await store.replacePerson(ISSUER, person());
    renderScreen(<Credentials />, await makeServices(store));
    fireEvent.click(await screen.findByRole('button', { name: labels.deleteCredential }));
    expect(screen.getByTestId('delete-dialog').textContent).toContain('Victor Frankenstein');
    fireEvent.click(screen.getByRole('button', { name: labels.cancel }));
    expect(screen.queryByTestId('delete-dialog')).toBeNull();
    expect((await store.listPersons()).length).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: labels.deleteCredential }));
    fireEvent.click(screen.getByRole('button', { name: labels.confirmDelete }));
    await waitFor(() => expect(screen.queryByTestId('credential')).toBeNull());
    expect(await store.listPersons()).toEqual([]);
  });

  it('keeps the credential and shows an error when deletion fails', async () => {
    const store = new MemoryKeyStore();
    await store.replacePerson(ISSUER, person());
    store.deletePerson = () => Promise.reject(new Error('boom'));
    renderScreen(<Credentials />, await makeServices(store));
    fireEvent.click(await screen.findByRole('button', { name: labels.deleteCredential }));
    fireEvent.click(screen.getByRole('button', { name: labels.confirmDelete }));
    expect((await screen.findByRole('alert')).textContent).toBe(errors.credentials.deleteFailed);
    expect(screen.getByTestId('credential')).toBeTruthy();
  });

  it('shows the empty state with a scan button', async () => {
    renderScreen(<Credentials />, await makeServices());
    expect(await screen.findByTestId('credentials-empty')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: labels.scanQr }));
    expect(window.location.hash).toBe('#/scan');
  });

  it('shows a load error and no empty state when the store cannot be read', async () => {
    const store = new MemoryKeyStore();
    store.listPersons = () => Promise.reject(new Error('boom'));
    renderScreen(<Credentials />, await makeServices(store));
    expect((await screen.findByRole('alert')).textContent).toBe(errors.credentials.loadFailed);
    expect(screen.queryByTestId('credentials-empty')).toBeNull();
  });
});

describe('Scan screen', () => {
  it('keeps the paste field usable when the camera is unavailable and opens a valid offer', async () => {
    renderScreen(<Scan />, await makeServices());
    expect(await screen.findByTestId('camera-denied')).toBeTruthy();
    const link = printOffer(offer);
    fireEvent.change(screen.getByLabelText(labels.linkField), { target: { value: link } });
    fireEvent.click(screen.getByRole('button', { name: labels.openOffer }));
    expect(window.location.hash).toBe('#/offer');
    expect(peekPendingOffer()).toBe(link);
  });

  it('rejects an invalid or oversized link with a message and opens nothing', async () => {
    renderScreen(<Scan />, await makeServices());
    const input = screen.getByLabelText(labels.linkField);
    for (const value of ['hello', `openid-credential-offer://?credential_offer=${'a'.repeat(8200)}`]) {
      fireEvent.change(input, { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: labels.openOffer }));
      expect((await screen.findByRole('alert')).textContent).toBe(errors.offer.invalidOffer);
    }
    expect(peekPendingOffer()).toBeUndefined();
    expect(window.location.hash).toBe('');
  });
});

describe('launch links and QR decoding', () => {
  it('reads an offer from the launch URL and routes to the offer screen', () => {
    const link = printOffer(offer);
    expect(readLaunchOffer(`?offer=${encodeURIComponent(link)}`)).toBe(link);
    expect(readLaunchOffer('?other=1')).toBeUndefined();
    window.history.replaceState(null, '', `/?offer=${encodeURIComponent(link)}`);
    expect(captureLaunchOffer()).toBe(true);
    expect(peekPendingOffer()).toBe(link);
    expect(window.location.hash).toBe('#/offer');
    expect(window.location.search).toBe('');
  });

  it('finds no QR code in an empty frame', () => {
    expect(decodeFrame(new Uint8ClampedArray(40 * 40 * 4), 40, 40)).toBeUndefined();
  });
});

describe('OfferReview screen', () => {
  it('rejects an issuer outside the allowed hosts without calling the issuance', async () => {
    setPendingOffer(printOffer({ ...offer, credential_issuer: 'https://evil.example' }));
    renderScreen(<OfferReview />, await makeServices());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('https://evil.example');
    expect(runIssuance).not.toHaveBeenCalled();
  });

  it('asks before replacing and finishes with a success message', async () => {
    setPendingOffer(printOffer(offer));
    let answer: boolean | undefined;
    runIssuance.mockImplementation(async (_o, _d, hooks: { confirmReplace(): Promise<boolean> }) => {
      answer = await hooks.confirmReplace();
      return { ok: true, credentialId: 'c1' };
    });
    renderScreen(<OfferReview />, await makeServices());
    expect((await screen.findByTestId('offer-issuer')).textContent).toBe(ISSUER);
    fireEvent.click(screen.getByRole('button', { name: labels.getCredential }));
    await screen.findByTestId('replace-dialog');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: labels.replaceCredential }));
    });
    expect((await screen.findByRole('status')).textContent).toBe(text.offer.done);
    expect(answer).toBe(true);
    expect(peekPendingOffer()).toBeUndefined();
  });

  it('keeps the success message when the screen opens again after the offer was issued, and never says the offer is not valid', async () => {
    setPendingOffer(printOffer(offer));
    runIssuance.mockResolvedValue({ ok: true, credentialId: 'c1' });
    const services = await makeServices();
    renderScreen(<OfferReview />, services);
    fireEvent.click(await screen.findByRole('button', { name: labels.getCredential }));
    await screen.findByText(text.offer.done);
    cleanup();
    renderScreen(<OfferReview />, services);
    await screen.findByText(text.offer.done);
    expect(screen.queryByText(errors.offer.invalidOffer)).toBeNull();
  });

  it('shows a mapped message when the issuance fails', async () => {
    setPendingOffer(printOffer(offer));
    runIssuance.mockResolvedValue({ ok: false, stage: 'unlock', code: 'denied', retryable: false });
    renderScreen(<OfferReview />, await makeServices());
    fireEvent.click(await screen.findByRole('button', { name: labels.getCredential }));
    expect((await screen.findByRole('alert')).textContent).toBe(errors.offerFlow.unlockFailed);
  });
});

describe('Scan screen: Bind_Text', () => {
  let bindText = '';
  beforeEach(async () => {
    bindText = encodeBindPayload({ did: (await generateTestKey()).did, relay: 'https://relay.example', id: 'A'.repeat(43) });
  });

  it('routes a pasted Bind_Text to the Bind screen without touching the offer', async () => {
    renderScreen(<Scan />, await makeServices());
    fireEvent.change(screen.getByLabelText(labels.linkField), { target: { value: `  ${bindText}  ` } });
    fireEvent.click(screen.getByRole('button', { name: labels.openOffer }));
    expect(window.location.hash).toBe('#/bind');
    expect(peekPendingBind()).toBe(bindText);
    expect(peekPendingOffer()).toBeUndefined();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('routes a camera-scanned Bind_Text to the Bind screen', async () => {
    camera.codes = [bindText];
    renderScreen(<Scan />, await makeServices());
    await waitFor(() => expect(window.location.hash).toBe('#/bind'));
    expect(peekPendingBind()).toBe(bindText);
  });

  it('shows the not-valid message for a broken Bind_Text and does not navigate', async () => {
    renderScreen(<Scan />, await makeServices());
    fireEvent.change(screen.getByLabelText(labels.linkField), { target: { value: 'trickortrust://bind?v=1' } });
    fireEvent.click(screen.getByRole('button', { name: labels.openOffer }));
    expect((await screen.findByRole('alert')).textContent).toBe(guardUi.qrNotValid);
    expect(window.location.hash).toBe('');
    expect(peekPendingBind()).toBeUndefined();
  });

  it('routes a Connect_Payload to the connect route and keeps its text pending', async () => {
    const connectText = encodeConnectPayload({
      did: (await generateTestKey()).did,
      relay: 'https://relay.example',
      bindingId: 'A'.repeat(43),
      mandateId: 'B'.repeat(43),
      payer: '0x' + 'ab'.repeat(20),
      counterparty: 'https://shop.example',
      maxPerPayment: '20000',
      maxPerDay: '100000',
      days: '30',
    });
    renderScreen(<Scan />, await makeServices());
    fireEvent.change(screen.getByLabelText(labels.linkField), { target: { value: connectText } });
    fireEvent.click(screen.getByRole('button', { name: labels.openOffer }));
    expect(window.location.hash).toBe('#/connect');
    expect(peekPendingConnect()).toBe(connectText);
    expect(screen.queryByRole('alert')).toBeNull();
    clearPendingConnect();
  });

  it('shows the unreadable message for a broken Connect_Payload and signs nothing', async () => {
    renderScreen(<Scan />, await makeServices());
    fireEvent.change(screen.getByLabelText(labels.linkField), { target: { value: `${CONNECT_PAYLOAD_PREFIX}v=1` } });
    fireEvent.click(screen.getByRole('button', { name: labels.openOffer }));
    expect((await screen.findByRole('alert')).textContent).toBe(guardUi.qrNotValid);
    expect(window.location.hash).toBe('');
    expect(peekPendingConnect()).toBeUndefined();
  });

  it('keeps the offer path for a camera-scanned offer link', async () => {
    const link = printOffer(offer);
    camera.codes = [link];
    renderScreen(<Scan />, await makeServices());
    await waitFor(() => expect(window.location.hash).toBe('#/offer'));
    expect(peekPendingOffer()).toBe(link);
    expect(peekPendingBind()).toBeUndefined();
  });
});