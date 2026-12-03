import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { encodeBindPayload } from '@trick-or-trust/guard/wire';
import { ownerFingerprint } from '@trick-or-trust/seal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import type { OwnerKeyRecord } from '../../store/types.js';
import { generateTestKey } from '../../testing/keys.js';
import { bindScreen, errors, guardUi, labels } from '../messages.js';
import { clearPendingBind, peekPendingBind, setPendingBind } from '../pending-bind.js';
import { Bind } from './Bind.js';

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

const deliver = vi.fn();
vi.mock('../../flows/bind-agent.js', async (importActual) => ({
  ...(await importActual<typeof import('../../flows/bind-agent.js')>()),
  deliverBinding: (...args: unknown[]) => deliver(...args),
}));

const ISSUER = 'https://registry.example';
const RELAY = 'https://relay.example';
const NOW = Date.UTC(2026, 5, 1);
const OFFER_ID = 'A'.repeat(43);

async function setup(
  mode: 'prf' | 'policy',
  opts: { withOwner?: boolean; hosts?: string[]; withPerson?: boolean; personExpiresAt?: number; builtIn?: string[] } = {},
) {
  const builtIn = opts.builtIn;
  const store = new MemoryKeyStore();
  const owner = await generateTestKey();
  const agent = await generateTestKey();
  if (opts.withOwner !== false) {
    store.getOwner = async () => ({ mode, did: owner.did, createdAt: NOW }) as unknown as OwnerKeyRecord;
  }
  await store.setHosts(opts.hosts ?? [RELAY]);
  if (opts.withPerson !== false) {
    await store.replacePerson(ISSUER, { id: 'p1', issuer: ISSUER, name: 'Ada', expiresAt: opts.personExpiresAt ?? NOW + 86_400_000, token: 't' });
  }
  const key = await generateTestKey();
  const fetchSpy = vi.fn(() => Promise.reject(new Error('no network')));
  const services: AppServices = {
    store,
    ledger: {} as AppServices['ledger'],
    gate: {} as AppServices['gate'],
    port: {} as AppServices['port'],
    clock: () => NOW,
    fetch: fetchSpy as unknown as typeof fetch,
    config: loadWalletConfig({ VITE_REGISTRY_ORIGIN: ISSUER, VITE_REGISTRY_DID: key.did }),
    refreshHosts: async () => undefined,
    ...(builtIn !== undefined ? { hostList: () => new Set([...builtIn, ...(opts.hosts ?? [RELAY])]) } : {}),
  };
  render(
    <AppProvider services={services}>
      <Bind />
    </AppProvider>,
  );
  return { owner, agent, fetchSpy };
}

const payloadFor = (did: string, relay = RELAY): string => encodeBindPayload({ did, relay, id: OFFER_ID });

async function submit(text: string): Promise<void> {
  fireEvent.change(await screen.findByLabelText(bindScreen.agentField), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: bindScreen.next }));
}

beforeEach(() => {
  deliver.mockReset();
  clearPendingBind();
  camera.codes = undefined;
});
afterEach(() => cleanup());

describe('Bind screen allowed hosts', () => {
  // The services built by createServices expose the built-in and manual hosts through hostList().
  it('accepts the built-in Relay when the manual host list is empty', async () => {
    const { agent } = await setup('prf', { hosts: [], builtIn: [RELAY] });
    await submit(payloadFor(agent.did));
    expect(await screen.findByTestId('bind-confirm')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('rejects a Relay that is neither built in nor on the manual list', async () => {
    const { agent } = await setup('prf', { hosts: [], builtIn: [RELAY] });
    await submit(payloadFor(agent.did, 'https://evil.example'));
    expect((await screen.findByRole('alert')).textContent).toBe(guardUi.host_not_allowed);
    expect(screen.queryByTestId('bind-confirm')).toBeNull();
  });
});

describe('Bind screen', () => {
  it('shows the Agent_Did, the own Owner fingerprint and the 30-day lifetime', async () => {
    const { owner, agent } = await setup('prf');
    await submit(payloadFor(agent.did));
    expect(await screen.findByTestId('bind-confirm')).toBeTruthy();
    expect(screen.getByTestId('bind-agent').textContent).toBe(agent.did);
    const fp = await ownerFingerprint(owner.did);
    expect(fp.ok && screen.getByTestId('bind-fingerprint').textContent).toBe(fp.ok ? fp.value : '');
    expect(screen.getByTestId('bind-lifetime').textContent).toContain(bindScreen.validityOption[30]);
    expect(screen.getByRole('button', { name: labels.bind })).toBeTruthy();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('shows the Policy_Mode notice only in policy mode', async () => {
    await setup('policy');
    expect(await screen.findByTestId('policy-notice')).toBeTruthy();
  });

  it.each([
    ['not a payload', 'not-a-payload'],
    ['a payload that is too long', 'x'.repeat(5000)],
  ])('shows the QR-not-valid message for %s and does not deliver', async (_n, input) => {
    await setup('prf');
    await submit(input);
    expect((await screen.findByRole('alert')).textContent).toBe(guardUi.qrNotValid);
    expect(screen.queryByTestId('bind-confirm')).toBeNull();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('rejects a Relay host that is not on the allow-list', async () => {
    const { agent } = await setup('prf');
    await submit(payloadFor(agent.did, 'https://evil.example'));
    expect((await screen.findByRole('alert')).textContent).toBe(guardUi.host_not_allowed);
    expect(screen.queryByTestId('bind-confirm')).toBeNull();
  });

  it('rejects the owner own key', async () => {
    const { owner } = await setup('prf');
    await submit(payloadFor(owner.did));
    expect((await screen.findByRole('alert')).textContent).toBe(bindScreen.ownKey);
  });

  it('asks for an owner key when there is none', async () => {
    await setup('prf', { withOwner: false });
    expect((await screen.findByRole('alert')).textContent).toBe(guardUi.noOwnerKey);
    expect(screen.queryByLabelText(bindScreen.agentField)).toBeNull();
  });

  it('blocks the binding when there is no person credential', async () => {
    const { agent, fetchSpy } = await setup('prf', { withPerson: false });
    await submit(payloadFor(agent.did));
    expect((await screen.findByRole('alert')).textContent).toBe(errors.binding.noPerson);
    expect(screen.queryByTestId('bind-confirm')).toBeNull();
    expect(deliver).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['only an expired person credential', NOW - 1],
    ['a person credential expiring exactly now', NOW],
  ])('%s -> no_person message, nothing delivered', async (_n, personExpiresAt) => {
    const { agent, fetchSpy } = await setup('prf', { personExpiresAt });
    await submit(payloadFor(agent.did));
    expect((await screen.findByRole('alert')).textContent).toBe(errors.binding.noPerson);
    expect(screen.queryByTestId('bind-confirm')).toBeNull();
    expect(deliver).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('still shows the confirmation when the person credential expires one millisecond from now', async () => {
    const { agent } = await setup('prf', { personExpiresAt: NOW + 1 });
    await submit(payloadFor(agent.did));
    expect(await screen.findByTestId('bind-confirm')).toBeTruthy();
  });

  it('cancel returns to the input without delivering', async () => {
    const { agent } = await setup('prf');
    await submit(payloadFor(agent.did));
    fireEvent.click(await screen.findByRole('button', { name: labels.cancel }));
    expect(await screen.findByLabelText(bindScreen.agentField)).toBeTruthy();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('delivers the 30-day offer and shows the delivered message', async () => {
    const { agent } = await setup('prf');
    deliver.mockImplementation(async (...args: unknown[]) => {
      (args[1] as { recordDelivered?: (b: unknown) => void } | undefined)?.recordDelivered?.({});
      return { ok: true, value: {} };
    });
    await submit(payloadFor(agent.did));
    fireEvent.click(await screen.findByRole('button', { name: labels.bind }));
    expect((await screen.findByTestId('bind-done')).textContent).toContain(guardUi.bindingDelivered);
    expect(deliver.mock.calls[0]?.[0]).toMatchObject({
      agentDid: agent.did,
      relayOrigin: RELAY,
      offerId: OFFER_ID,
      validityDays: 30,
    });
  });

  it.each([
    ['unlock not approved', { code: 'not_signed', cause: { code: 'not_confirmed', reason: 'cancelled' } }, guardUi.bindingNotSigned],
    ['Relay rejection', { code: 'relay_rejected', status: 400 }, guardUi.bindingRejected],
    ['Relay unreachable', { code: 'relay_unreachable' }, guardUi.bindingUnreachable],
    ['blocked host', { code: 'host_not_allowed' }, guardUi.host_not_allowed],
  ])('shows the matching message on %s and keeps the confirmation', async (_n, error, message) => {
    const { agent } = await setup('prf');
    deliver.mockResolvedValue({ ok: false, error });
    await submit(payloadFor(agent.did));
    fireEvent.click(await screen.findByRole('button', { name: labels.bind }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(message));
    expect(screen.queryByTestId('bind-done')).toBeNull();
    expect(screen.getByTestId('bind-confirm')).toBeTruthy();
  });

  it('shows both fingerprint labels and the check line, with the agent fingerprint from the agent DID', async () => {
    const { owner, agent } = await setup('prf');
    await submit(payloadFor(agent.did));
    const review = await screen.findByTestId('bind-confirm');
    expect(review.textContent).toContain(bindScreen.agentFingerprint);
    expect(review.textContent).toContain(bindScreen.fingerprint);
    expect(review.textContent).toContain(bindScreen.checkAgentFingerprint);
    const agentFp = await ownerFingerprint(agent.did);
    const ownerFp = await ownerFingerprint(owner.did);
    expect(agentFp.ok && ownerFp.ok).toBe(true);
    expect(screen.getByTestId('bind-agent-fingerprint').textContent).toBe(agentFp.ok ? agentFp.value : '');
    expect(screen.getByTestId('bind-fingerprint').textContent).toBe(ownerFp.ok ? ownerFp.value : '');
    expect(screen.getByTestId('bind-agent-fingerprint').textContent).not.toBe(screen.getByTestId('bind-fingerprint').textContent);
  });

  it('shows the not-valid message and no review when the agent DID is not a valid did:jwk', async () => {
    await setup('prf');
    await submit(payloadFor('did:jwk:!!!not-base64'));
    expect((await screen.findByRole('alert')).textContent).toBe(guardUi.qrNotValid);
    expect(screen.queryByTestId('bind-confirm')).toBeNull();
    expect(screen.queryByRole('button', { name: labels.bind })).toBeNull();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('prefills the pending Bind_Text, shows the review, clears it and waits for the Bind press', async () => {
    const agent = await generateTestKey();
    setPendingBind(payloadFor(agent.did));
    await setup('prf', { });
    expect(await screen.findByTestId('bind-confirm')).toBeTruthy();
    await waitFor(() => expect(peekPendingBind()).toBeUndefined());
    expect(deliver).not.toHaveBeenCalled();
  });

  it('prefills the field when the pending text fails a check, and still clears it', async () => {
    setPendingBind(payloadFor((await generateTestKey()).did, 'https://evil.example'));
    await setup('prf');
    expect((await screen.findByRole('alert')).textContent).toBe(guardUi.host_not_allowed);
    expect((screen.getByLabelText(bindScreen.agentField) as HTMLInputElement).value).toContain('evil.example');
    expect(peekPendingBind()).toBeUndefined();
  });

  it('opens the review for a Bind_Text read by the camera', async () => {
    const agent = await generateTestKey();
    camera.codes = [payloadFor(agent.did)];
    await setup('prf');
    expect(await screen.findByTestId('bind-confirm')).toBeTruthy();
    expect(screen.getByTestId('bind-agent').textContent).toBe(agent.did);
  });
});