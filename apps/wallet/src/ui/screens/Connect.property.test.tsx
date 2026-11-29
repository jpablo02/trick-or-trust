import { cleanup, fireEvent, screen } from '@testing-library/react';
import { decodeConnectPayload } from '@trick-or-trust/guard/wire';
import fc from 'fast-check';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { proposedLimitsFrom, validateConnectForm } from '../../flows/connect.js';
import type { ConnectField } from '../../flows/connect.js';
import { connectRig, connectText, person, renderConnect } from '../../testing/connect-screen.js';
import type { ConnectRig } from '../../testing/connect-screen.js';
import { PAY_NOW, newAgentDid } from '../../testing/payment-mandate.js';
import { connectUi, paymentUi } from '../messages.js';
import { clearPendingConnect } from '../pending-connect.js';

// The delivery is replaced by a quick refusal: these properties are about what the screen hands to it.
const deliverSpy = vi.fn();
vi.mock('../../flows/connect.js', async (importActual) => {
  const actual = await importActual<typeof import('../../flows/connect.js')>();
  return {
    ...actual,
    deliverConnect: async (...args: unknown[]) => {
      deliverSpy(...args);
      return { ok: false, error: { code: 'unlock_denied', reason: 'cancelled' }, bindingDelivered: false };
    },
  };
});

const RUNS = 100;
let agentDid: string;
let rig: ConnectRig;

beforeAll(async () => {
  agentDid = await newAgentDid();
  rig = await connectRig({ person: false });
});
beforeEach(() => {
  deliverSpy.mockClear();
  rig.request.mockClear();
  rig.fetchFn.mockClear();
  clearPendingConnect();
});
afterEach(cleanup);

async function setPersons(deltas: readonly number[]): Promise<void> {
  for (const p of await rig.store.listPersons()) await rig.store.deletePerson(p.id);
  for (const [i, delta] of deltas.entries()) {
    const p = person(i, PAY_NOW + delta);
    await rig.store.replacePerson(p.issuer, p);
  }
}

const FIELD_LABEL: Partial<Record<ConnectField, string>> = {
  maxAmountPerPayment: paymentUi.maxPerPayment,
  maxAmountPerDay: paymentUi.maxPerDay,
  validity: connectUi.validity,
};

describe('Connect screen properties', () => {
  // Feature: one-qr-connect, Property 14: Share-my-name reflects exactly the Wallet's unexpired person credentials
  it('Property 14: the switch is shown iff an unexpired person credential exists, and nothing is signed otherwise', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: -5000, max: 5000 }), { maxLength: 4 }),
        fc.boolean(),
        async (deltas, shareOn) => {
          deliverSpy.mockClear();
          rig.request.mockClear();
          await setPersons(deltas);
          const hasUnexpired = deltas.some((d) => d > 0);
          renderConnect(rig, await connectText({ did: agentDid }));
          try {
            if (hasUnexpired) {
              await screen.findByTestId('connect-limits');
              const sw = screen.getByRole('switch', { name: connectUi.shareName }) as HTMLInputElement;
              expect(sw.checked).toBe(true);
              if (!shareOn) fireEvent.click(sw);
              const button = screen.getByRole('button', { name: /^Connect · up to/ }) as HTMLButtonElement;
              expect(button.disabled).toBe(false);
              fireEvent.click(button);
              await screen.findByRole('alert');
              expect(deliverSpy).toHaveBeenCalledTimes(1);
              expect((deliverSpy.mock.calls[0]?.[2] as { sharePerson: boolean }).sharePerson).toBe(shareOn);
            } else {
              expect((await screen.findByTestId('connect-blocked')).textContent).toBe(connectUi.needPerson);
              expect(screen.queryByRole('switch')).toBeNull();
              expect((screen.getByRole('button', { name: /^Connect · up to/ }) as HTMLButtonElement).disabled).toBe(true);
              expect(deliverSpy).not.toHaveBeenCalled();
              expect(rig.request).not.toHaveBeenCalled();
              expect(rig.fetchFn).not.toHaveBeenCalled();
            }
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: RUNS },
    );
  }, 120_000);

  // Feature: one-qr-connect, Property 11: Proposed limits are validated exactly as if typed
  it('Property 11 (screen half): invalid limits disable Connect and name the field; valid limits enable it', async () => {
    await setPersons([1000]);
    const amount = fc.constantFrom('0', '1', '1000', '50000', '200000', '1000000000', '1000000001');
    const days = fc.constantFrom('0', '1', '7', '30', '45', '90', '91', '999');
    await fc.assert(
      fc.asyncProperty(amount, amount, days, async (maxPerPayment, maxPerDay, daysText) => {
        deliverSpy.mockClear();
        rig.request.mockClear();
        const text = await connectText({ did: agentDid, maxPerPayment, maxPerDay, days: daysText });
        const decoded = decodeConnectPayload(text);
        if (!decoded.ok) throw new Error('payload');
        const dayCount = Number(daysText);
        const validDays = [7, 30, 90].includes(dayCount);
        const checked = validateConnectForm(proposedLimitsFrom(decoded.value, PAY_NOW), PAY_NOW, validDays ? dayCount : Number.NaN);
        const expected = !validDays
          ? [connectUi.validity]
          : checked.ok
            ? []
            : checked.error.fields.map((f) => FIELD_LABEL[f] ?? f);

        renderConnect(rig, text);
        try {
          await screen.findByTestId('connect-limits');
          const button = screen.getByRole('button', { name: /^Connect · up to/ }) as HTMLButtonElement;
          if (expected.length === 0) {
            expect(button.disabled).toBe(false);
            expect(screen.queryByTestId('connect-invalid')).toBeNull();
          } else {
            expect(button.disabled).toBe(true);
            expect(screen.getByTestId('connect-invalid').textContent).toBe(connectUi.invalidFields(expected.join(', ')));
            fireEvent.click(button);
          }
          expect(deliverSpy).not.toHaveBeenCalled();
          expect(rig.request).not.toHaveBeenCalled();
        } finally {
          cleanup();
        }
      }),
      { numRuns: RUNS },
    );
  }, 120_000);
});
