import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { formatUsdc, ownerFingerprint } from '@trick-or-trust/seal';
import { decodeConnectPayload } from '@trick-or-trust/guard/wire';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BINDING_ID, MANDATE_ID, connectRig, connectText, renderConnect } from '../../testing/connect-screen.js';
import { DAY_MS, PAY_NOW, PAY_RELAY } from '../../testing/payment-mandate.js';
import { bindScreen, connectUi, guardUi, labels, paymentUi } from '../messages.js';
import { clearPendingConnect } from '../pending-connect.js';

const deliverSpy = vi.fn();
vi.mock('../../flows/connect.js', async (importActual) => {
  const actual = await importActual<typeof import('../../flows/connect.js')>();
  return {
    ...actual,
    deliverConnect: (...args: Parameters<typeof actual.deliverConnect>) => {
      deliverSpy(...args);
      return actual.deliverConnect(...args);
    },
  };
});

beforeEach(() => {
  deliverSpy.mockClear();
  clearPendingConnect();
});
afterEach(cleanup);

const PER_DAY = `${formatUsdc(200_000)} USDC`;
const connectButton = (maxPerDay = PER_DAY): HTMLButtonElement =>
  screen.getByRole('button', { name: connectUi.connectButton(maxPerDay) }) as HTMLButtonElement;

async function ready(over: Parameters<typeof connectText>[0] = {}) {
  const rig = await connectRig();
  const text = await connectText(over);
  renderConnect(rig, text);
  await screen.findByTestId('connect-limits');
  return { rig, text };
}

describe('Connect screen layout', () => {
  it('shows title, large fingerprint, limits card with Edit, share switch and the button, top to bottom', async () => {
    const { text } = await ready();
    const decoded = decodeConnectPayload(text);
    if (!decoded.ok) throw new Error('payload');
    const fp = await ownerFingerprint(decoded.value.did);
    if (!fp.ok) throw new Error('fingerprint');

    const title = screen.getByRole('heading', { name: connectUi.whosKnocking });
    const fingerprint = screen.getByTestId('connect-fingerprint');
    const card = screen.getByTestId('connect-limits');
    const share = screen.getByRole('switch', { name: connectUi.shareName });
    const button = connectButton();
    expect(fingerprint.textContent).toBe(fp.value);
    expect(within(card).getByRole('button', { name: connectUi.edit })).toBeTruthy();
    expect(screen.getByTestId('connect-counterparty').textContent).toBe(decoded.value.counterparty);
    expect(screen.getByTestId('connect-max-payment').textContent).toBe(`${formatUsdc(50_000)} USDC`);
    expect(screen.getByTestId('connect-max-day').textContent).toBe(PER_DAY);
    expect(screen.getByTestId('connect-days').textContent).toBe(connectUi.days('30'));

    const follows = (a: Node, b: Node): boolean => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(title, fingerprint)).toBe(true);
    expect(follows(fingerprint, card)).toBe(true);
    expect(follows(card, share)).toBe(true);
    expect(follows(share, button)).toBe(true);
    expect(button.disabled).toBe(false);
    expect((share as HTMLInputElement).checked).toBe(true);
  });

  it('shows no "I checked" box', async () => {
    await ready();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    expect(document.body.textContent ?? '').not.toMatch(/I checked/i);
  });
});

describe('Edit flow', () => {
  it('opens the fields with the proposed values and saving updates the card and the button', async () => {
    await ready();
    fireEvent.click(screen.getByRole('button', { name: connectUi.edit }));
    const form = await screen.findByTestId('connect-form');
    const field = (name: string): HTMLInputElement => form.querySelector(`input[name="${name}"]`) as HTMLInputElement;
    expect(field('counterparty').value).toBe('https://shop.example');
    expect(field('maxAmountPerPayment').value).toBe(formatUsdc(50_000));
    expect(field('maxAmountPerDay').value).toBe(formatUsdc(200_000));
    const pressed = (n: number): string | null => screen.getByTestId(`connect-validity-${n}`).getAttribute('aria-pressed');
    expect([pressed(7), pressed(30), pressed(90)]).toEqual(['false', 'true', 'false']);
    expect(form.querySelector('input[name="notAfter"], input[name="notBefore"], input[name="validityDays"]')).toBeNull();

    fireEvent.change(field('maxAmountPerDay'), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('button', { name: connectUi.saveLimits }));
    await waitFor(() => expect(screen.queryByTestId('connect-form')).toBeNull());
    expect(screen.getByTestId('connect-max-day').textContent).toBe('0.5 USDC');
    expect(connectButton('0.5 USDC').disabled).toBe(false);
  });

  it('keeps the form open and names the field when the Owner saves an invalid value', async () => {
    await ready();
    fireEvent.click(screen.getByRole('button', { name: connectUi.edit }));
    const form = await screen.findByTestId('connect-form');
    fireEvent.change(form.querySelector('input[name="maxAmountPerDay"]') as HTMLInputElement, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: connectUi.saveLimits }));
    expect((await screen.findByTestId('connect-form-invalid')).textContent).toContain(paymentUi.maxPerDay);
    expect(screen.getByTestId('connect-form')).toBeTruthy();
  });
});

describe('Limits sheet', () => {
  it('Edit opens the sheet with its backdrop and hides the limits list', async () => {
    await ready();
    expect(document.querySelector('.sheet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: connectUi.edit }));
    const form = await screen.findByTestId('connect-form');
    expect(form.closest('.sheet')).not.toBeNull();
    expect(document.querySelector('.sheet-backdrop')).not.toBeNull();
  });

  it('a duration button sets aria-pressed="true" and the others false', async () => {
    await ready();
    fireEvent.click(screen.getByRole('button', { name: connectUi.edit }));
    await screen.findByTestId('connect-form');
    fireEvent.click(screen.getByTestId('connect-validity-90'));
    const pressed = (n: number): string | null => screen.getByTestId(`connect-validity-${n}`).getAttribute('aria-pressed');
    expect([pressed(7), pressed(30), pressed(90)]).toEqual(['false', 'false', 'true']);
  });

  it('Cancel closes the sheet and keeps the previous values', async () => {
    await ready();
    fireEvent.click(screen.getByRole('button', { name: connectUi.edit }));
    const form = await screen.findByTestId('connect-form');
    fireEvent.change(form.querySelector('input[name="maxAmountPerDay"]') as HTMLInputElement, { target: { value: '0.5' } });
    fireEvent.click(screen.getByTestId('connect-validity-90'));
    fireEvent.click(screen.getByRole('button', { name: labels.cancel }));
    await waitFor(() => expect(screen.queryByTestId('connect-form')).toBeNull());
    expect(document.querySelector('.sheet')).toBeNull();
    expect(screen.getByTestId('connect-max-day').textContent).toBe(PER_DAY);
    expect(screen.getByTestId('connect-days').textContent).toBe(connectUi.days('30'));
    expect(connectButton().disabled).toBe(false);
  });

  it('an invalid value shows the same message as before and keeps the sheet open', async () => {
    await ready();
    fireEvent.click(screen.getByRole('button', { name: connectUi.edit }));
    const form = await screen.findByTestId('connect-form');
    fireEvent.change(form.querySelector('input[name="maxAmountPerPayment"]') as HTMLInputElement, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: connectUi.saveLimits }));
    expect((await screen.findByTestId('connect-form-invalid')).textContent).toBe(
      connectUi.invalidFields(paymentUi.maxPerPayment),
    );
    expect(screen.getByTestId('connect-form').closest('.sheet')).not.toBeNull();
  });
});

describe('Removed wording', () => {
  it('never renders "Alerts on for this agent"', async () => {
    const PUSH_ID = 'C'.repeat(43);
    const fields = { pushId: PUSH_ID, vapidKey: 'A'.repeat(87), pushSecret: 'A'.repeat(43) };
    const rig = await connectRig();
    const alerts = {
      notification: { current: () => 'granted' as const, request: async () => 'granted' as const },
      push: { subscribe: async () => ({ endpoint: 'https://push.example/x', keys: { p256dh: 'a', auth: 'b' } }) },
    };
    renderConnect(rig, await connectText(fields), alerts);
    await screen.findByTestId('connect-limits');
    const gone = (): void => expect(document.body.textContent ?? '').not.toContain('Alerts on for this agent');
    gone();
    fireEvent.click(screen.getByRole('button', { name: connectUi.edit }));
    await screen.findByTestId('connect-form');
    gone();
    fireEvent.click(screen.getByRole('button', { name: labels.cancel }));
    fireEvent.click(connectButton());
    await screen.findByTestId('connect-done');
    gone();
  });
});

describe('Validity choice', () => {
  it('a QR with days=45 disables Connect and names validity; picking 30 enables it and both credentials last 30 days', async () => {
    const { rig } = await ready({ days: '45' });
    expect(connectButton().disabled).toBe(true);
    expect(screen.getByTestId('connect-invalid').textContent).toContain(connectUi.validity);
    fireEvent.click(screen.getByRole('button', { name: connectUi.edit }));
    await screen.findByTestId('connect-form');
    for (const n of [7, 30, 90]) {
      expect(screen.getByTestId(`connect-validity-${n}`).getAttribute('aria-pressed')).toBe('false');
    }
    fireEvent.click(screen.getByTestId('connect-validity-30'));
    expect(screen.getByTestId('connect-validity-30').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: connectUi.saveLimits }));
    await waitFor(() => expect(screen.queryByTestId('connect-form')).toBeNull());
    expect(screen.getByTestId('connect-days').textContent).toBe(connectUi.days('30'));
    expect(connectButton().disabled).toBe(false);
    fireEvent.click(connectButton());
    await screen.findByTestId('connect-done');
    const [binding] = await rig.store.listBindings();
    const [mandate] = await rig.store.listMandates();
    expect(binding?.expiresAt).toBe(PAY_NOW + 30 * DAY_MS);
    expect(mandate?.expiresAt).toBe(PAY_NOW + 30 * DAY_MS);
    expect(mandate?.limits.notBefore).toBe(PAY_NOW);
  });

  it('saving without a validity choice keeps the form open and names validity', async () => {
    await ready({ days: '45' });
    fireEvent.click(screen.getByRole('button', { name: connectUi.edit }));
    await screen.findByTestId('connect-form');
    fireEvent.click(screen.getByRole('button', { name: connectUi.saveLimits }));
    expect((await screen.findByTestId('connect-form-invalid')).textContent).toContain(connectUi.validity);
  });
});

describe('Connect screen allowed hosts', () => {
  // The services built by createServices expose the built-in and manual hosts through hostList().
  it('accepts the built-in Relay when the manual host list is empty', async () => {
    const rig = await connectRig({ hosts: [] });
    rig.services.hostList = () => new Set([PAY_RELAY]);
    renderConnect(rig, await connectText());
    await screen.findByTestId('connect-limits');
    expect(screen.queryByTestId('connect-blocked')).toBeNull();
  });
  it('rejects a Relay that is neither built in nor on the manual list', async () => {
    const rig = await connectRig({ hosts: [] });
    rig.services.hostList = () => new Set([PAY_RELAY]);
    renderConnect(rig, await connectText({ relay: 'https://evil.example' }));
    expect((await screen.findByTestId('connect-blocked')).textContent).toBe(paymentUi.hostNotAllowed);
    expect(rig.fetchFn).not.toHaveBeenCalled();
  });
});

describe('Connect screen blocked states', () => {
  const expectBlocked = (message: string, rig: Awaited<ReturnType<typeof connectRig>>): void => {
    expect(screen.getByTestId('connect-blocked').textContent).toBe(message);
    expect((screen.getByRole('button', { name: connectUi.connectButton('–') }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(rig.request).not.toHaveBeenCalled();
    expect(rig.fetchFn).not.toHaveBeenCalled();
    expect(deliverSpy).not.toHaveBeenCalled();
  };

  it('host not allowed', async () => {
    const rig = await connectRig({ hosts: ['https://other.example'] });
    renderConnect(rig, await connectText());
    await screen.findByTestId('connect-blocked');
    expectBlocked(paymentUi.hostNotAllowed, rig);
  });

  it('the agent key is the Owner key', async () => {
    const rig = await connectRig();
    const owner = await rig.store.getOwner();
    expect(owner).toBeDefined();
    renderConnect(rig, await connectText({ did: rig.did }));
    await screen.findByTestId('connect-blocked');
    expectBlocked(bindScreen.ownKey, rig);
  });

  it('no Owner key', async () => {
    const rig = await connectRig({ owner: false });
    renderConnect(rig, await connectText());
    await screen.findByTestId('connect-blocked');
    expectBlocked(guardUi.noOwnerKey, rig);
  });

  it('no person credential', async () => {
    const rig = await connectRig({ person: false });
    renderConnect(rig, await connectText());
    await screen.findByTestId('connect-blocked');
    expectBlocked(connectUi.needPerson, rig);
  });

  it('unreadable payload', async () => {
    const rig = await connectRig();
    renderConnect(rig, 'trickortrust://connect?v=1');
    await screen.findByTestId('connect-blocked');
    expectBlocked(guardUi.qrNotValid, rig);
  });
});

describe('Connect, partial failure and success', () => {
  it('shows what arrived and "Try again" posts only the Mandate_Offer again', async () => {
    const { rig } = await ready();
    rig.relayStatus[MANDATE_ID] = 500;
    fireEvent.click(connectButton());
    expect((await screen.findByText(connectUi.connectedLimitsMissing)).getAttribute('role')).toBe('alert');
    expect(rig.posted).toEqual([BINDING_ID, MANDATE_ID]);
    expect(await rig.store.listBindings()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: connectUi.edit })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();

    rig.relayStatus[MANDATE_ID] = 202;
    fireEvent.click(screen.getByRole('button', { name: connectUi.tryAgain }));
    await screen.findByTestId('connect-done');
    expect(rig.posted).toEqual([BINDING_ID, MANDATE_ID, MANDATE_ID]);
    expect(rig.request).toHaveBeenLastCalledWith(['mandate']);
    expect(await rig.store.listBindings()).toHaveLength(1);
    expect(await rig.store.listMandates()).toHaveLength(1);
  });

  it.each([404, 409])('binding post %i says the QR expired and signs nothing for the mandate', async (status) => {
    const { rig } = await ready();
    rig.relayStatus[BINDING_ID] = status;
    fireEvent.click(connectButton());
    expect((await screen.findByText(connectUi.qrExpired)).textContent).toBe(connectUi.qrExpired);
    expect(screen.queryByText(guardUi.bindingRejected)).toBeNull();
    expect(screen.queryByTestId('connect-done')).toBeNull();
    expect(rig.posted).toEqual([BINDING_ID]);
    expect(await rig.store.listBindings()).toEqual([]);
    expect(await rig.store.listMandates()).toEqual([]);
  });

  it('binding post 500 keeps the old rejected text', async () => {
    const { rig } = await ready();
    rig.relayStatus[BINDING_ID] = 500;
    fireEvent.click(connectButton());
    await screen.findByText(guardUi.bindingRejected);
    expect(screen.queryByText(connectUi.qrExpired)).toBeNull();
    expect(rig.posted).toEqual([BINDING_ID]);
    expect(await rig.store.listMandates()).toEqual([]);
  });

  it('tells the Owner what to run when the Mandate_Offer is gone', async () => {
    const { rig } = await ready();
    rig.relayStatus[MANDATE_ID] = 500;
    fireEvent.click(connectButton());
    await screen.findByText(connectUi.connectedLimitsMissing);
    rig.relayStatus[MANDATE_ID] = 404;
    fireEvent.click(screen.getByRole('button', { name: connectUi.tryAgain }));
    expect((await screen.findByText(connectUi.offerGone)).textContent).toContain('ttt-pay mandate receive');
    expect(screen.queryByTestId('connect-done')).toBeNull();
  });

  it('stores both credentials and shows the Last check screen without a sentence above the Ghost', async () => {
    const { rig, text } = await ready();
    const decoded = decodeConnectPayload(text);
    if (!decoded.ok) throw new Error('payload');
    fireEvent.click(connectButton());
    const done = await screen.findByTestId('connect-done');
    expect(screen.getByRole('heading', { name: connectUi.lastCheckTitle })).toBeTruthy();
    expect(screen.queryByText(/Sent! Now type/)).toBeNull();
    expect(within(done).getByText(connectUi.stepConnectedHelp)).toBeTruthy();
    expect(rig.posted).toEqual([BINDING_ID, MANDATE_ID]);
    expect(rig.request).toHaveBeenCalledTimes(1);
    expect(rig.request).toHaveBeenCalledWith(['binding', 'mandate']);
    expect(await rig.store.listBindings()).toHaveLength(1);
    expect(await rig.store.listMandates()).toHaveLength(1);
    expect(PAY_RELAY).toBe(decoded.value.relay);
  });
});

describe('Share my name', () => {
  it.each([
    ['left ON', false, true],
    ['turned OFF', true, false],
  ])('reaches the mandate delivery as sharePerson when %s', async (_n, toggle, expected) => {
    const { rig } = await ready();
    if (toggle) fireEvent.click(screen.getByRole('switch', { name: connectUi.shareName }));
    expect((screen.getByRole('switch', { name: connectUi.shareName }) as HTMLInputElement).checked).toBe(expected);
    fireEvent.click(connectButton());
    await screen.findByTestId('connect-done');
    expect(deliverSpy).toHaveBeenCalledTimes(1);
    expect(deliverSpy.mock.calls[0]?.[2]).toMatchObject({ sharePerson: expected });
    expect(rig.posted).toEqual([BINDING_ID, MANDATE_ID]);
  });
});

describe('Turn on alerts', () => {
  const PUSH_ID = 'C'.repeat(43);
  const pushFields = { pushId: PUSH_ID, vapidKey: 'A'.repeat(87), pushSecret: 'A'.repeat(43) };
  const alertsButton = (): HTMLElement | null => screen.queryByRole('button', { name: connectUi.turnOnAlerts });

  function ports(initial: 'granted' | 'denied' | 'default', answer: 'granted' | 'denied', subscribe?: () => Promise<unknown>) {
    let state = initial;
    const request = vi.fn(async () => {
      state = answer;
      return answer;
    });
    const sub = vi.fn(subscribe ?? (async () => ({ endpoint: 'https://push.example/x', keys: { p256dh: 'a', auth: 'b' } })));
    return { request, sub, alerts: { notification: { current: () => state, request }, push: { subscribe: sub } } };
  }

  async function open(over: Parameters<typeof connectText>[0], alerts: ReturnType<typeof ports>['alerts']) {
    const rig = await connectRig();
    renderConnect(rig, await connectText(over), alerts);
    await screen.findByTestId('connect-limits');
    return rig;
  }

  it('is shown only with push fields and permission not granted', async () => {
    await open(pushFields, ports('default', 'granted').alerts);
    expect(alertsButton()).not.toBeNull();
    const a = alertsButton() as HTMLElement;
    const connect = connectButton();
    expect(Boolean(a.compareDocumentPosition(connect) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    cleanup();

    await open(pushFields, ports('granted', 'granted').alerts);
    expect(alertsButton()).toBeNull();
    cleanup();

    await open({}, ports('default', 'granted').alerts);
    expect(alertsButton()).toBeNull();
  });

  it('tapping it requests permission and hides the button once granted', async () => {
    const p = ports('default', 'granted');
    await open(pushFields, p.alerts);
    fireEvent.click(alertsButton() as HTMLElement);
    await waitFor(() => expect(alertsButton()).toBeNull());
    expect(p.request).toHaveBeenCalledTimes(1);
  });

  it('keeps the button when permission is denied', async () => {
    const p = ports('default', 'denied');
    await open(pushFields, p.alerts);
    fireEvent.click(alertsButton() as HTMLElement);
    await waitFor(() => expect(p.request).toHaveBeenCalled());
    expect(alertsButton()).not.toBeNull();
  });

  it('subscribes and posts to the push offer after a granted connect', async () => {
    const p = ports('default', 'granted');
    const rig = await open(pushFields, p.alerts);
    fireEvent.click(alertsButton() as HTMLElement);
    await waitFor(() => expect(alertsButton()).toBeNull());
    fireEvent.click(connectButton());
    await screen.findByTestId('connect-done');
    await waitFor(() => expect(rig.posted).toContain(PUSH_ID));
    expect(p.sub).toHaveBeenCalledTimes(1);
  });

  it('connects after permission was denied and still posts the encrypted none', async () => {
    const p = ports('default', 'denied');
    const rig = await open(pushFields, p.alerts);
    fireEvent.click(alertsButton() as HTMLElement);
    await waitFor(() => expect(p.request).toHaveBeenCalled());
    fireEvent.click(connectButton());
    await screen.findByTestId('connect-done');
    await waitFor(() => expect(rig.posted).toContain(PUSH_ID));
    expect(p.sub).not.toHaveBeenCalled();
  });

  it('connects when the subscribe call throws', async () => {
    const p = ports('granted', 'granted', async () => {
      throw new Error('boom');
    });
    await open(pushFields, p.alerts);
    fireEvent.click(connectButton());
    await screen.findByTestId('connect-done');
  });

  it('connects when the push offer POST fails', async () => {
    const p = ports('granted', 'granted');
    const rig = await open(pushFields, p.alerts);
    rig.relayStatus[PUSH_ID] = 500;
    fireEvent.click(connectButton());
    await screen.findByTestId('connect-done');
    expect(rig.posted).toContain(PUSH_ID);
  });

  it('does not touch the push offer when the binding is rejected', async () => {
    const p = ports('granted', 'granted');
    const rig = await open(pushFields, p.alerts);
    rig.relayStatus[BINDING_ID] = 404;
    fireEvent.click(connectButton());
    await screen.findByText(connectUi.qrExpired);
    expect(rig.posted).not.toContain(PUSH_ID);
    expect(p.sub).not.toHaveBeenCalled();
  });
});

describe('Connect screen: Last check and Connected (pairing polish)', () => {
  it('after sending, shows the Last check layout with the three steps and the Owner fingerprint, and an All set button', async () => {
    const { rig, text } = await ready();
    const owner = await rig.store.getOwner();
    if (owner === undefined) throw new Error('owner');
    const ownerFp = await ownerFingerprint(owner.did);
    if (!ownerFp.ok) throw new Error('owner fingerprint');
    fireEvent.click(connectButton());
    await screen.findByTestId('connect-done');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(connectUi.lastCheckTitle);
    expect(screen.getByText(connectUi.lastCheckBubble).classList.contains('speech-bubble--waiting')).toBe(true);
    const steps = Array.from(document.querySelectorAll('.connect-steps > li'));
    expect(steps.map((s) => s.textContent?.includes(connectUi.stepSent) || s.textContent?.includes(connectUi.stepCompare) || s.textContent?.includes(connectUi.stepConnected))).toEqual([true, true, true]);
    await waitFor(() => expect(screen.getByTestId('connect-owner-fingerprint').textContent).toBe(ownerFp.value));
    expect(screen.getByText(connectUi.stepConnectedHelp).textContent).toBe('Tap All set when your PC says Connected.');
    expect(screen.getByText(connectUi.whyStep)).toBeTruthy();
    expect(screen.getByText(connectUi.confirmedLine).classList.contains('connect-label')).toBe(true);
    expect(screen.getByRole('button', { name: 'All set' })).toBeTruthy();
    expect(text).toBeTruthy();
  });

  it('pressing All set shows the Connected screen and sends nothing', async () => {
    const { rig } = await ready();
    const shop = screen.getByTestId('connect-counterparty').textContent;
    fireEvent.click(connectButton());
    await screen.findByTestId('connect-done');
    const sent = [...rig.posted];
    const requests = rig.request.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: connectUi.allSet }));
    expect(await screen.findByTestId('connect-summary')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(connectUi.connectedTitle);
    expect(screen.getByRole('heading', { level: 1 }).closest('section')?.classList.contains('connect-screen--connected')).toBe(true);
    expect(screen.queryByTestId('connect-done')).toBeNull();
    expect(screen.queryByRole('button', { name: connectUi.allSet })).toBeNull();
    expect(screen.getByTestId('summary-per-day').textContent).toBe(PER_DAY);
    expect(screen.getByTestId('summary-shop').textContent).toBe(shop);
    expect(screen.getByTestId('summary-per-payment').textContent).toMatch(/ USDC$/);
    expect(screen.getByTestId('summary-until').textContent).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(screen.getByText(connectUi.summaryLimitsNote)).toBeTruthy();
    expect(rig.posted).toEqual(sent);
    expect(rig.request.mock.calls.length).toBe(requests);
  });

  it('shows the Go to Home button and the See my agents link on the Connected screen, and both only navigate', async () => {
    const { rig } = await ready();
    fireEvent.click(connectButton());
    await screen.findByTestId('connect-done');
    const sent = [...rig.posted];
    const requests = rig.request.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: connectUi.allSet }));
    const link = await screen.findByRole('link', { name: connectUi.seeAgents });
    expect(link.getAttribute('href')).toBe('#/agents');
    fireEvent.click(screen.getByRole('button', { name: connectUi.goHome }));
    expect(window.location.hash).toBe('#/identity');
    expect(rig.posted).toEqual(sent);
    expect(rig.request.mock.calls.length).toBe(requests);
  });
});
