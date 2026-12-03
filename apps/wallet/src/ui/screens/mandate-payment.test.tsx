import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeMandatePayload } from '@trick-or-trust/guard/wire';
import { PAYMENT_ACTION, PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { mandateFieldsFor } from '../../flows/mandate.js';
import type { MandateField } from '../../flows/mandate.js';
import {
  DAY_MS,
  PAY_NOW,
  PAY_OFFER_ID,
  PAY_PAYER,
  PAY_RELAY,
  newAgentDid,
  paymentRig,
} from '../../testing/payment-mandate.js';
import { approvalsUi, guardUi, paymentUi } from '../messages.js';
import { clearPendingMandate, setPendingMandate } from '../pending-mandate.js';
import {
  MandateFields,
  MandateForm,
  NO_CONFIRMATIONS,
  amountForms,
  paymentValues,
  toLocalInput,
  toMandateInput,
  type FieldConfirmations,
  type MandateFormValues,
} from './MandateForm.js';
afterEach(() => {
  cleanup();
  clearPendingMandate();
});
function Harness({ initial }: { initial: MandateFormValues }) {
  const [values, setValues] = useState(initial);
  const [confirmations, setConfirmations] = useState<FieldConfirmations>(NO_CONFIRMATIONS);
  const keyOf: Record<MandateField, keyof MandateFormValues> = {
    action: 'action',
    counterparty: 'counterparty',
    maxDurationMinutes: 'maxDuration',
    notBefore: 'notBefore',
    notAfter: 'notAfter',
    maxAmountPerPayment: 'maxPerPayment',
    maxAmountPerDay: 'maxPerDay',
    payerAddress: 'payerAddress',
  };
  return (
    <MandateFields
      idPrefix="t"
      values={values}
      onChange={(f, v) => {
        setValues((s) => ({ ...s, [keyOf[f]]: v }));
        setConfirmations((c) => ({ ...c, [f]: false }));
      }}
      confirmations={confirmations}
      onConfirm={(f, checked) => setConfirmations((c) => ({ ...c, [f]: checked }))}
      invalid={[]}
      unbound={false}
      unboundConfirmed={false}
      onUnboundConfirm={() => undefined}
      hideUnbound
      fixedAction
    />
  );
}
const box = (field: string, label: string): HTMLInputElement =>
  screen.getByRole('checkbox', { name: `${label}: ${approvalsUi.confirmField}` }) as HTMLInputElement;
describe('MandateFields for a payment mandate', () => {
  it('shows the seven payment fields, no duration, the fixed network and asset, and the payer in full', () => {
    render(<Harness initial={paymentValues(PAY_PAYER)} />);
    const fields = within(screen.getByTestId('mandate-fields'));
    for (const f of mandateFieldsFor(PAYMENT_ACTION)) {
      expect(document.querySelector(`input[name="${f}"]`), f).not.toBeNull();
    }
    expect(document.querySelector('input[name="maxDurationMinutes"]')).toBeNull();
    expect((document.querySelector('input[name="action"]') as HTMLInputElement).readOnly).toBe(true);
    expect((document.querySelector('input[name="action"]') as HTMLInputElement).value).toBe(PAYMENT_ACTION);
    expect(fields.getByTestId('mandate-network').textContent).toBe(
      `${paymentUi.networkLabel}: ${paymentUi.networkValue} (${PAYMENT_NETWORK})`,
    );
    expect(fields.getByTestId('mandate-asset').textContent).toContain(PAYMENT_ASSET);
    expect(fields.getByTestId('mandate-asset').textContent).toContain(paymentUi.assetValue);
    expect(fields.getByTestId('mandate-payer').textContent).toBe(PAY_PAYER);
    expect(fields.getByTestId('payment-test-only').textContent).toBe(paymentUi.testOnly);
  });
  it('shows an amount in both forms as the Owner types, and nothing for text that is not an amount', () => {
    render(<Harness initial={paymentValues(PAY_PAYER)} />);
    const input = document.querySelector('input[name="maxAmountPerPayment"]') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '0.05' } });
    expect(screen.getByTestId('amount-forms-maxAmountPerPayment').textContent).toBe('0.05 USDC (50000 base units)');
    for (const bad of ['', '0', '-1', '1e3', '0.0000001', '1000.000001', ' ', 'abc']) {
      fireEvent.change(input, { target: { value: bad } });
      expect(screen.queryByTestId('amount-forms-maxAmountPerPayment'), bad).toBeNull();
    }
    expect(amountForms('1000')).toBe('1000 USDC (1000000000 base units)');
  });
  it('shows the canonical origin of the shop and refuses text that is not a web address', () => {
    render(<Harness initial={paymentValues(PAY_PAYER)} />);
    const input = document.querySelector('input[name="counterparty"]') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'HTTPS://Shop.Example:443/menu?x=1' } });
    expect(screen.getByTestId('mandate-origin').textContent).toBe(`${paymentUi.originLabel}: https://shop.example`);
    for (const bad of ['shop.example', 'ftp://shop.example', 'https://user:pw@shop.example']) {
      fireEvent.change(input, { target: { value: bad } });
      expect(screen.queryByTestId('mandate-origin'), bad).toBeNull();
      expect(screen.getByTestId('mandate-origin-invalid').textContent).toBe(paymentUi.originInvalid);
    }
  });
  it('clears the confirmation of a field when the Owner edits it, and only that field', () => {
    render(<Harness initial={paymentValues(PAY_PAYER)} />);
    const perDay = box('maxAmountPerDay', paymentUi.maxPerDay);
    const payer = box('payerAddress', paymentUi.payerLabel);
    fireEvent.click(perDay);
    fireEvent.click(payer);
    expect(perDay.checked).toBe(true);
    fireEvent.change(document.querySelector('input[name="maxAmountPerDay"]') as HTMLInputElement, { target: { value: '0.2' } });
    expect(perDay.checked).toBe(false);
    expect(payer.checked).toBe(true);
  });
  it('keeps the five-field list for an action mandate', () => {
    render(<Harness initial={{ ...paymentValues(''), action: 'book' }} />);
    expect(document.querySelector('input[name="maxDurationMinutes"]')).not.toBeNull();
    expect(document.querySelector('input[name="maxAmountPerPayment"]')).toBeNull();
    expect(screen.queryByTestId('mandate-network')).toBeNull();
  });
});
describe('toMandateInput for a payment mandate', () => {
  it('converts USDC text with parseUsdc, uses the canonical origin and sends no duration', () => {
    const v: MandateFormValues = {
      ...paymentValues(PAY_PAYER),
      counterparty: 'https://Shop.Example/x',
      maxPerPayment: '0.05',
      maxPerDay: '0.2',
      notBefore: toLocalInput(PAY_NOW),
      notAfter: toLocalInput(PAY_NOW + DAY_MS),
      maxDuration: '60',
    };
    const input = toMandateInput(v) as unknown as Record<string, unknown>;
    expect(input['counterparty']).toBe('https://shop.example');
    expect(input['maxAmountPerPayment']).toBe(50_000);
    expect(input['maxAmountPerDay']).toBe(200_000);
    expect(input['payerAddress']).toBe(PAY_PAYER);
    expect(Object.keys(input)).not.toContain('maxDurationMinutes');
    expect(toMandateInput({ ...v, maxPerPayment: 'x' })).toMatchObject({ maxAmountPerPayment: Number.NaN });
  });
});
async function offerScreen(
  opts: { relayStatus?: number; bound?: boolean; hostOk?: boolean; builtIn?: string[] } = {},
) {
  const rig = await paymentRig();
  const agent = await newAgentDid();
  if (opts.bound !== false) {
    await rig.store.putBinding({ id: 'b1', agentDid: agent, expiresAt: PAY_NOW + DAY_MS, credential: 'x', createdAt: 0 });
  }
  if (opts.hostOk !== false) await rig.store.setHosts([PAY_RELAY]);
  const builtIn = opts.builtIn;
  const fetchFn = vi.fn(async () => new Response(null, { status: opts.relayStatus ?? 202 }));
  const services: AppServices = {
    store: rig.store,
    ledger: rig.ledger,
    gate: rig.gate,
    port: {} as never,
    clock: rig.clock,
    fetch: fetchFn as unknown as typeof fetch,
    config: loadWalletConfig({}),
    refreshHosts: async () => {},
    ...(builtIn !== undefined ? { hostList: () => new Set(builtIn) } : {}),
  };
  setPendingMandate(encodeMandatePayload({ did: agent, relay: PAY_RELAY, id: PAY_OFFER_ID, payer: PAY_PAYER }));
  render(
    <AppProvider services={services}>
      <MandateForm />
    </AppProvider>,
  );
  return { rig, agent, fetchFn };
}
async function fillAndConfirmAll(): Promise<void> {
  const set = (name: string, value: string) =>
    fireEvent.change(document.querySelector(`input[name="${name}"]`) as HTMLInputElement, { target: { value } });
  set('counterparty', 'https://shop.example/menu');
  set('maxAmountPerPayment', '0.05');
  set('maxAmountPerDay', '0.2');
  set('notBefore', toLocalInput(PAY_NOW));
  set('notAfter', toLocalInput(PAY_NOW + 7 * DAY_MS));
  for (const el of Array.from(document.querySelectorAll('input[type="checkbox"]'))) fireEvent.click(el);
}
describe('the allowed hosts of the mandate offer', () => {
  // The services built by createServices expose the built-in and manual hosts through hostList().
  it('accepts the built-in Relay when the manual host list is empty', async () => {
    await offerScreen({ hostOk: false, builtIn: [PAY_RELAY] });
    await screen.findByTestId('mandate-offer-review');
    expect(screen.queryByText(paymentUi.hostNotAllowed)).toBeNull();
  });
  it('refuses a Relay that is neither built in nor on the manual list', async () => {
    await offerScreen({ hostOk: false, builtIn: ['https://other.example'] });
    await screen.findByText(paymentUi.hostNotAllowed);
    expect(screen.queryByTestId('mandate-offer-review')).toBeNull();
  });
});

describe('the mandate offer on the Mandate screen', () => {
  it('opens the form for a bound agent on an allowed host, with the payer from the offer', async () => {
    await offerScreen();
    await screen.findByTestId('mandate-offer-review');
    expect(screen.getByTestId('mandate-payer').textContent).toBe(PAY_PAYER);
    expect((document.querySelector('input[name="payerAddress"]') as HTMLInputElement).value).toBe(PAY_PAYER);
  });
  it('signs only after every field is confirmed, edits clear a confirmation, and 202 stores the mandate', async () => {
    const { rig, fetchFn } = await offerScreen();
    await screen.findByTestId('mandate-offer-review');
    const sign = screen.getByRole('button', { name: paymentUi.sign }) as HTMLButtonElement;
    expect(sign.disabled).toBe(true);
    await fillAndConfirmAll();
    expect(sign.disabled).toBe(false);
    // an edit clears its confirmation and blocks signing again
    fireEvent.change(document.querySelector('input[name="maxAmountPerDay"]') as HTMLInputElement, { target: { value: '0.3' } });
    expect(sign.disabled).toBe(true);
    fireEvent.click(box('maxAmountPerDay', paymentUi.maxPerDay));
    expect(sign.disabled).toBe(false);
    fireEvent.click(sign);
    await screen.findByTestId('mandate-delivered');
    expect(rig.request).toHaveBeenCalledWith(['mandate']);
    const stored = await rig.store.listMandates();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.limits).toMatchObject({
      action: PAYMENT_ACTION,
      counterparty: 'https://shop.example',
      maxAmountPerPayment: 50_000,
      maxAmountPerDay: 300_000,
      payerAddress: PAY_PAYER,
    });
    expect(Object.keys(stored[0]?.limits ?? {})).not.toContain('maxDurationMinutes');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it('removes the mandate and says so when the Relay refuses', async () => {
    const { rig } = await offerScreen({ relayStatus: 409 });
    await screen.findByTestId('mandate-offer-review');
    await fillAndConfirmAll();
    fireEvent.click(screen.getByRole('button', { name: paymentUi.sign }));
    await screen.findByText(paymentUi.rejected);
    expect(await rig.store.listMandates()).toEqual([]);
  });
  it('shows the unbound-agent message and no form for an agent this Wallet has not bound', async () => {
    await offerScreen({ bound: false });
    await screen.findByText(paymentUi.notBound);
    expect(screen.queryByTestId('mandate-offer-review')).toBeNull();
  });
  it('refuses a Relay that is not an allowed host', async () => {
    await offerScreen({ hostOk: false });
    await screen.findByText(paymentUi.hostNotAllowed);
    expect(screen.queryByTestId('mandate-offer-review')).toBeNull();
  });
  it('refuses a broken text', async () => {
    const rig = await paymentRig();
    const services = {
      store: rig.store,
      ledger: rig.ledger,
      gate: rig.gate,
      port: {} as never,
      clock: rig.clock,
      fetch: vi.fn() as never,
      config: loadWalletConfig({}),
      refreshHosts: async () => {},
    } as AppServices;
    render(
      <AppProvider services={services}>
        <MandateForm />
      </AppProvider>,
    );
    fireEvent.change(screen.getByLabelText(paymentUi.offerField), { target: { value: 'trickortrust://mandate?v=1' } });
    fireEvent.click(screen.getByRole('button', { name: paymentUi.offerNext }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(guardUi.qrNotValid));
  });
});
