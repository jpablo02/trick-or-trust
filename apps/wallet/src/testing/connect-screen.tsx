import { render } from '@testing-library/react';
import { encodeConnectPayload } from '@trick-or-trust/guard/wire';
import type { ConnectPayload } from '@trick-or-trust/guard/wire';
import { vi } from 'vitest';
import { AppProvider } from '../app-context.js';
import type { AppServices } from '../app-context.js';
import { loadWalletConfig } from '../config.js';
import type { StoredPerson } from '../store/types.js';
import { PAY_NOW, PAY_PAYER, PAY_RELAY, PAY_SHOP, DAY_MS, newAgentDid, paymentRig } from './payment-mandate.js';
import { generateTestKey } from './keys.js';
import { Connect } from '../ui/screens/Connect.js';
import type { AlertPorts } from '../ui/screens/Connect.js';

/** Shared setup for the Connect screen tests: a real Owner key, a real grant ledger, a recorded fetch. */
export const CONNECT_ISSUER = 'https://registry.example';
export const BINDING_ID = 'A'.repeat(43);
export const MANDATE_ID = 'B'.repeat(43);

export const person = (i: number, expiresAt: number): StoredPerson => ({
  id: `p${i}`,
  issuer: `https://registry${i}.example`,
  name: 'Ada',
  expiresAt,
  token: 'not-a-real-token',
});

export const validPerson = (i = 0): StoredPerson => person(i, PAY_NOW + 365 * DAY_MS);

export type ConnectRig = Awaited<ReturnType<typeof paymentRig>> & {
  services: AppServices;
  posted: string[];
  /** Status the fake Relay answers for each offer id; 202 by default. */
  relayStatus: { [offerId: string]: number };
  fetchFn: ReturnType<typeof vi.fn>;
};

export async function connectRig(opts: { owner?: boolean; hosts?: string[]; person?: boolean } = {}): Promise<ConnectRig> {
  const rig = await paymentRig();
  if (opts.owner === false) rig.store.getOwner = async () => undefined;
  await rig.store.setHosts(opts.hosts ?? [PAY_RELAY]);
  if (opts.person !== false) {
    const p = validPerson();
    await rig.store.replacePerson(p.issuer, p);
  }
  const posted: string[] = [];
  const relayStatus: { [offerId: string]: number } = {};
  const fetchFn = vi.fn(async (url: string) => {
    const id = url.split('/')[5] ?? '';
    posted.push(id);
    return new Response(null, { status: relayStatus[id] ?? 202 });
  });
  const key = await generateTestKey();
  const services: AppServices = {
    store: rig.store,
    ledger: rig.ledger,
    gate: rig.gate,
    port: {} as AppServices['port'],
    clock: rig.clock,
    fetch: fetchFn as unknown as typeof fetch,
    config: loadWalletConfig({ VITE_REGISTRY_ORIGIN: CONNECT_ISSUER, VITE_REGISTRY_DID: key.did }),
    refreshHosts: async () => undefined,
  };
  return { ...rig, services, posted, relayStatus, fetchFn };
}

export async function connectText(over: Partial<ConnectPayload> = {}): Promise<string> {
  return encodeConnectPayload({
    did: await newAgentDid(),
    relay: PAY_RELAY,
    bindingId: BINDING_ID,
    mandateId: MANDATE_ID,
    payer: PAY_PAYER,
    counterparty: PAY_SHOP,
    maxPerPayment: '50000',
    maxPerDay: '200000',
    days: '30',
    ...over,
  });
}

export function renderConnect(rig: ConnectRig, payload: string, alerts?: AlertPorts): void {
  render(
    <AppProvider services={rig.services}>
      <Connect payload={payload} {...(alerts !== undefined ? { alerts } : {})} />
    </AppProvider>,
  );
}
