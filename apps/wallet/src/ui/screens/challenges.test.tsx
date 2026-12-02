import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jwkToDid, ownerFingerprint } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { runSetup } from '../../flows/setup.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import { createWebAuthnDouble, deterministicPrf, type WebAuthnDouble } from '../../testing/webauthn-double.js';
import { createUnlockGate } from '../../unlock/gate.js';
import { GrantLedger } from '../../unlock/grant-ledger.js';
import { addIncomingChallenge, clearIncomingChallenges } from '../challenge-inbox.js';
import { approvalsUi, guardUi, labels, text } from '../messages.js';
import { parseRoute } from '../router.js';
import { Challenges } from './Challenges.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

/** Under jsdom, TextEncoder bytes fail the global instanceof check. Re-wrapping keeps the assertion check strict. */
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
  advance: (ms: number) => void;
  now: () => number;
}

async function makeRig(prf: boolean): Promise<Rig> {
  const store = new MemoryKeyStore();
  const double = realmSafe(
    createWebAuthnDouble({
      origin: window.location.origin,
      rpId: window.location.hostname,
      ...(prf ? { prfOutput: deterministicPrf('challenges') } : {}),
    }),
  );
  let offset = 0;
  const base = Date.now();
  const clock = (): number => base + offset;
  const ledger = new GrantLedger();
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
  const setup = await runSetup({
    port: double,
    store,
    clock,
    origin: window.location.origin,
    rpId: window.location.hostname,
  });
  expect(setup).toMatchObject({ ok: true });
  return { services, store, double, advance: (ms) => (offset += ms), now: clock };
}

async function newAgentDid(): Promise<string> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

function show(rig: Rig): void {
  render(
    <AppProvider services={rig.services}>
      <Challenges />
    </AppProvider>,
  );
}

const challengeAt = (rig: Rig, ttlMs: number, nonce = 'nonce-1') => ({
  nonce,
  audience: 'Dr. Frankenstein',
  purpose: 'Book a visit',
  expiresAt: rig.now() + ttlMs,
});

const approveBtn = (): HTMLButtonElement => screen.getByRole('button', { name: labels.approve }) as HTMLButtonElement;
const confirmName = (label: string): string => `${label}: ${approvalsUi.confirmField}`;

beforeEach(() => clearIncomingChallenges());
afterEach(cleanup);

describe('Challenges list', () => {
  it('shows audience, purpose, action, a live countdown, and distinct Approve and Deny labels', async () => {
    const rig = await makeRig(true);
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000), action: 'Book Tuesday' });
    show(rig);
    expect((await screen.findByTestId('challenge-audience')).textContent).toBe('Dr. Frankenstein');
    expect(screen.getByTestId('challenge-purpose').textContent).toBe('Book a visit');
    expect(screen.getByTestId('challenge-action').textContent).toBe('Book Tuesday');
    const first = screen.getByTestId('challenge-countdown').textContent;
    expect(first).toBe(`60 ${approvalsUi.seconds}`);
    rig.advance(5_000);
    await waitFor(() => expect(screen.getByTestId('challenge-countdown').textContent).toBe(`55 ${approvalsUi.seconds}`), {
      timeout: 1000,
    });
    expect(labels.approve).not.toBe(labels.deny);
    expect(screen.getByRole('button', { name: labels.deny })).toBeTruthy();
    expect(approveBtn().disabled).toBe(false);
  });

  it('disables Approve within 1 second of expiry and marks the challenge expired', async () => {
    const rig = await makeRig(true);
    const before = rig.double.getCalls.length;
    addIncomingChallenge({ challenge: challengeAt(rig, 10_000) });
    show(rig);
    await screen.findByTestId('challenge-card');
    rig.advance(10_000);
    await waitFor(() => expect(approveBtn().disabled).toBe(true), { timeout: 1000 });
    await waitFor(async () => expect((await rig.store.getChallenge('nonce-1'))?.state).toBe('expired'));
    expect(rig.double.getCalls.length).toBe(before);
  });

  it('rejects an already decided challenge and does not list it', async () => {
    const rig = await makeRig(true);
    const c = challengeAt(rig, 60_000);
    await rig.store.putChallenge({ ...c, state: 'denied' });
    addIncomingChallenge({ challenge: c });
    show(rig);
    expect((await screen.findByRole('alert')).textContent).toMatch(/already used/);
    expect(screen.queryByTestId('challenge-card')).toBeNull();
  });

  it('approves a plain challenge with one passkey prompt and records it', async () => {
    const rig = await makeRig(true);
    const before = rig.double.getCalls.length;
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000) });
    show(rig);
    await screen.findByTestId('challenge-card');
    fireEvent.click(approveBtn());
    expect((await screen.findByTestId('challenge-response')).textContent).toMatch(/nonce-1|ey/);
    const technical = screen.getByTestId('challenge-technical') as HTMLDetailsElement;
    expect(technical.tagName).toBe('DETAILS');
    expect(technical.open).toBe(false);
    expect(technical.querySelector('summary')?.textContent).toBe('Technical details');
    expect(technical.contains(screen.getByTestId('challenge-response'))).toBe(true);
    expect(rig.double.getCalls.length - before).toBe(1);
    expect((await rig.store.getChallenge('nonce-1'))?.state).toBe('approved');
  });

  it('denies with one passkey prompt (to sign the decline) and records it', async () => {
    const rig = await makeRig(true);
    const before = rig.double.getCalls.length;
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000) });
    show(rig);
    await screen.findByTestId('challenge-card');
    fireEvent.click(screen.getByRole('button', { name: labels.deny }));
    await screen.findByText(text.challenge.denied);
    expect(rig.double.getCalls.length - before).toBe(1);
    expect((await rig.store.getChallenge('nonce-1'))?.state).toBe('denied');
  });

  it('still denies locally when the unlock is cancelled', async () => {
    const rig = await makeRig(true);
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000) });
    show(rig);
    await screen.findByTestId('challenge-card');
    rig.double.settings.outcome = 'cancel';
    fireEvent.click(screen.getByRole('button', { name: labels.deny }));
    await screen.findByText(text.challenge.denied);
    expect((await rig.store.getChallenge('nonce-1'))?.state).toBe('denied');
  });

  it('keeps the challenge pending when the passkey check is cancelled', async () => {
    const rig = await makeRig(true);
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000) });
    show(rig);
    await screen.findByTestId('challenge-card');
    rig.double.settings.outcome = 'cancel';
    fireEvent.click(approveBtn());
    await screen.findByTestId('challenge-error');
    expect((await rig.store.getChallenge('nonce-1'))?.state).toBe('pending');
    expect(approveBtn().disabled).toBe(false);
  });

  it('shows the Policy_Mode notice only in Policy_Mode', async () => {
    const policy = await makeRig(false);
    show(policy);
    await screen.findByTestId('policy-notice');
    cleanup();
    const prf = await makeRig(true);
    show(prf);
    await screen.findByTestId('requests-empty');
    expect(screen.queryByTestId('policy-notice')).toBeNull();
  });
});

describe('Mandate form on the decision screen', () => {
  const prefill = (rig: Rig) => ({
    action: 'book',
    counterparty: 'Dr. Frankenstein',
    maxDurationMinutes: 60,
    notBefore: rig.now() - 120_000,
    notAfter: rig.now() + 3 * 3_600_000,
  });

  it('prefills what the challenge provides, leaves the rest empty and has five fields', async () => {
    const rig = await makeRig(true);
    const agentDid = await newAgentDid();
    addIncomingChallenge({
      challenge: challengeAt(rig, 60_000),
      agentDid,
      mandate: { counterparty: 'Dr. Frankenstein', maxDurationMinutes: 45 },
    });
    show(rig);
    const fields = await screen.findByTestId('mandate-fields');
    expect(within(fields).getAllByRole('checkbox').length).toBeGreaterThanOrEqual(5);
    expect((screen.getByLabelText(approvalsUi.mandateAction) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(text.mandate.counterparty) as HTMLInputElement).value).toBe('Dr. Frankenstein');
    expect((screen.getByLabelText(approvalsUi.mandateDuration) as HTMLInputElement).value).toBe('45');
    expect((screen.getByLabelText(approvalsUi.mandateNotAfter) as HTMLInputElement).value).toBe('');
  });

  it('needs five confirmations plus the unbound-agent one, then signs with one passkey prompt', async () => {
    const rig = await makeRig(true);
    const agentDid = await newAgentDid();
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000), agentDid, mandate: prefill(rig) });
    show(rig);
    await screen.findByTestId('unbound-warning');
    expect(approveBtn().disabled).toBe(true);

    const labelsOf = [
      approvalsUi.mandateAction,
      text.mandate.counterparty,
      approvalsUi.mandateDuration,
      approvalsUi.mandateNotBefore,
      approvalsUi.mandateNotAfter,
    ];
    for (const [i, l] of labelsOf.entries()) {
      fireEvent.click(screen.getByRole('checkbox', { name: confirmName(l) }));
      if (i < 4) expect(approveBtn().disabled).toBe(true);
    }
    // Five confirmations are not enough for an unbound agent.
    expect(approveBtn().disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: approvalsUi.unboundConfirm }));
    expect(approveBtn().disabled).toBe(false);

    const before = rig.double.getCalls.length;
    fireEvent.click(approveBtn());
    await screen.findByText(text.mandate.done);
    expect(rig.double.getCalls.length - before).toBe(1);
    const mandates = await rig.store.listMandates();
    expect(mandates).toHaveLength(1);
    expect(mandates[0]?.agentDid).toBe(agentDid);
    expect((await rig.store.getChallenge('nonce-1'))?.state).toBe('approved');
  });

  it('shows no unbound warning for a bound agent and needs only the five confirmations', async () => {
    const rig = await makeRig(true);
    const agentDid = await newAgentDid();
    await rig.store.putBinding({
      id: 'b1',
      agentDid: agentDid as never,
      expiresAt: rig.now() + 86_400_000,
      credential: 'x',
      createdAt: rig.now(),
    });
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000), agentDid, mandate: prefill(rig) });
    show(rig);
    await screen.findByTestId('mandate-fields');
    await waitFor(() => expect(screen.queryByText(approvalsUi.loadingBindings)).toBeNull());
    expect(screen.queryByTestId('unbound-warning')).toBeNull();
    for (const l of [
      approvalsUi.mandateAction,
      text.mandate.counterparty,
      approvalsUi.mandateDuration,
      approvalsUi.mandateNotBefore,
      approvalsUi.mandateNotAfter,
    ]) {
      fireEvent.click(screen.getByRole('checkbox', { name: confirmName(l) }));
    }
    expect(approveBtn().disabled).toBe(false);
  });

  it('names an invalid duration field and keeps the entered values', async () => {
    const rig = await makeRig(true);
    const agentDid = await newAgentDid();
    await rig.store.putBinding({
      id: 'b1',
      agentDid: agentDid as never,
      expiresAt: rig.now() + 86_400_000,
      credential: 'x',
      createdAt: rig.now(),
    });
    addIncomingChallenge({
      challenge: challengeAt(rig, 60_000),
      agentDid,
      mandate: { ...prefill(rig), maxDurationMinutes: 5000 },
    });
    show(rig);
    await screen.findByTestId('mandate-fields');
    await waitFor(() => expect(screen.queryByText(approvalsUi.loadingBindings)).toBeNull());
    for (const l of [
      approvalsUi.mandateAction,
      text.mandate.counterparty,
      approvalsUi.mandateDuration,
      approvalsUi.mandateNotBefore,
      approvalsUi.mandateNotAfter,
    ]) {
      fireEvent.click(screen.getByRole('checkbox', { name: confirmName(l) }));
    }
    const before = rig.double.getCalls.length;
    await act(async () => {
      fireEvent.click(approveBtn());
    });
    await waitFor(() =>
      expect(screen.getByLabelText(approvalsUi.mandateDuration).getAttribute('aria-invalid')).toBe('true'),
    );
    expect(rig.double.getCalls.length).toBe(before);
    expect((screen.getByLabelText(approvalsUi.mandateDuration) as HTMLInputElement).value).toBe('5000');
    expect(await rig.store.listMandates()).toEqual([]);
  });
});

describe('Posting the signed response to the Relay', () => {
  const relay = { origin: 'https://relay.example', id: 'A'.repeat(43) };
  const reply = (status: number): Response => new Response(null, { status });

  function withFetch(rig: Rig, ...answers: Array<number | Error>): ReturnType<typeof vi.fn> {
    const f = vi.fn(async () => {
      const a = answers.shift() ?? 202;
      if (a instanceof Error) throw a;
      return reply(a);
    });
    rig.services.fetch = f as unknown as typeof fetch;
    return f;
  }

  it('posts the signed response once after approval and shows it was delivered', async () => {
    const rig = await makeRig(true);
    const f = withFetch(rig, 202);
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000), relay });
    show(rig);
    await screen.findByTestId('challenge-card');
    fireEvent.click(approveBtn());
    await screen.findByText(guardUi.approvalDelivered);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${relay.origin}/v1/challenges/${relay.id}/response`);
    expect(JSON.parse(String(init.body)).jws).toEqual(expect.any(String));
  });

  it('posts nothing for a challenge without a relay field', async () => {
    const rig = await makeRig(true);
    const f = withFetch(rig);
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000) });
    show(rig);
    await screen.findByTestId('challenge-card');
    fireEvent.click(approveBtn());
    await screen.findByTestId('challenge-response');
    expect(f).not.toHaveBeenCalled();
    expect(screen.queryByTestId('relay-delivery')).toBeNull();
  });

  it('shows "not delivered" on failure and retries with the same signed response, signing once', async () => {
    const rig = await makeRig(true);
    const f = withFetch(rig, 500, 202);
    const before = rig.double.getCalls.length;
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000), relay });
    show(rig);
    await screen.findByTestId('challenge-card');
    fireEvent.click(approveBtn());
    await screen.findByText(guardUi.approvalNotDelivered);
    expect(screen.getByTestId('challenge-card')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: labels.retry }));
    await screen.findByText(guardUi.approvalDelivered);
    expect(f).toHaveBeenCalledTimes(2);
    expect(f.mock.calls[1]?.[1]).toMatchObject({ body: (f.mock.calls[0]?.[1] as RequestInit).body });
    expect(rig.double.getCalls.length - before).toBe(1);
  });

  it('reports an unreachable Relay as not delivered', async () => {
    const rig = await makeRig(true);
    withFetch(rig, new Error('down'));
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000), relay });
    show(rig);
    await screen.findByTestId('challenge-card');
    fireEvent.click(approveBtn());
    await screen.findByText(guardUi.approvalNotDelivered);
  });

  it('never posts on a cancelled passkey check, including when Deny is pressed afterwards', async () => {
    const rig = await makeRig(true);
    const f = withFetch(rig);
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000), relay });
    show(rig);
    await screen.findByTestId('challenge-card');
    rig.double.settings.outcome = 'cancel';
    fireEvent.click(approveBtn());
    await screen.findByTestId('challenge-error');
    fireEvent.click(screen.getByRole('button', { name: labels.deny }));
    await screen.findByText(text.challenge.denied);
    expect(f).not.toHaveBeenCalled();
    expect((await rig.store.getChallenge('nonce-1'))?.state).toBe('denied');
  });

  it('Deny posts one signed decline to the Relay and shows it was delivered', async () => {
    const rig = await makeRig(true);
    const f = withFetch(rig, 202);
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000), relay });
    show(rig);
    await screen.findByTestId('challenge-card');
    fireEvent.click(screen.getByRole('button', { name: labels.deny }));
    await screen.findByText(text.challenge.denyDelivered);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${relay.origin}/v1/challenges/${relay.id}/response`);
    const jws = JSON.parse(String(init.body)).jws as string;
    const header = JSON.parse(atob(jws.split('.')[0]!.replace(/-/g, '+').replace(/_/g, '/')));
    expect(header.typ).toBe('ttt-challenge-decline+jws');
    expect((await rig.store.getChallenge('nonce-1'))?.state).toBe('denied');
  });

  it('a failed decline delivery keeps the local denial, and Retry resends the same body without signing again', async () => {
    const rig = await makeRig(true);
    const f = withFetch(rig, 500, 202);
    const before = rig.double.getCalls.length;
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000), relay });
    show(rig);
    await screen.findByTestId('challenge-card');
    fireEvent.click(screen.getByRole('button', { name: labels.deny }));
    await screen.findByRole('alert');
    expect((await rig.store.getChallenge('nonce-1'))?.state).toBe('denied');
    fireEvent.click(screen.getByRole('button', { name: labels.retry }));
    await screen.findByText(text.challenge.denyDelivered);
    expect(f).toHaveBeenCalledTimes(2);
    expect(f.mock.calls[1]?.[1]).toMatchObject({ body: (f.mock.calls[0]?.[1] as RequestInit).body });
    expect(rig.double.getCalls.length - before).toBe(1);
    expect((await rig.store.getChallenge('nonce-1'))?.state).toBe('denied');
  });

  it('a 409 on the decline leaves the local denial in place', async () => {
    const rig = await makeRig(true);
    withFetch(rig, 409);
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000), relay });
    show(rig);
    await screen.findByTestId('challenge-card');
    fireEvent.click(screen.getByRole('button', { name: labels.deny }));
    await screen.findByRole('alert');
    expect((await rig.store.getChallenge('nonce-1'))?.state).toBe('denied');
    expect(screen.getByText(text.challenge.denied)).toBeTruthy();
  });

  it('never signs or posts once the challenge expired', async () => {
    const rig = await makeRig(true);
    const f = withFetch(rig);
    const before = rig.double.getCalls.length;
    addIncomingChallenge({ challenge: challengeAt(rig, 10_000), relay });
    show(rig);
    await screen.findByTestId('challenge-card');
    rig.advance(10_000);
    await waitFor(() => expect(approveBtn().disabled).toBe(true), { timeout: 1000 });
    expect(f).not.toHaveBeenCalled();
    expect(rig.double.getCalls.length).toBe(before);
  });
});

describe('Requests screen (wallet-ghost-polish 10.4)', () => {
  const relay = { origin: 'https://relay.example', id: 'A'.repeat(43) };

  afterEach(() => {
    window.location.hash = '';
  });

  it('shows the title Requests and the subtitle above the list', async () => {
    const rig = await makeRig(true);
    show(rig);
    const title = await screen.findByRole('heading', { level: 1 });
    expect(title.textContent).toBe(text.requests.title);
    expect(text.requests.title).toBe('Requests');
    expect(screen.getByText('Approvals your agent is waiting for.')).toBeTruthy();
  });

  it('shows the idle Ghost with "All clear, boss.", the title, the line and WHAT LANDS HERE when nothing waits', async () => {
    const rig = await makeRig(true);
    show(rig);
    const empty = await screen.findByTestId('requests-empty');
    expect(within(empty).getByText('All clear, boss.').classList.contains('speech-bubble--waiting')).toBe(true);
    expect(within(empty).getByRole('heading', { name: 'Nothing to approve' })).toBeTruthy();
    expect(within(empty).getByText('When your agent needs a yes, it lands here and buzzes this phone.')).toBeTruthy();
    const ghost = empty.querySelector('.ghost');
    expect(ghost?.classList.contains('ghost--idle')).toBe(true);
    expect(ghost?.getAttribute('aria-hidden')).toBe('true');
    const what = within(empty).getByText(text.requests.whatTitle).closest('.card-v2');
    expect(what?.querySelectorAll('li').length).toBe(3);
  });

  it('hides RECENTLY when there is no decision yet', async () => {
    const rig = await makeRig(true);
    show(rig);
    await screen.findByTestId('requests-empty');
    expect(screen.queryByText(text.requests.recentTitle)).toBeNull();
  });

  it('shows RECENTLY with the decision just made, once the card is closed', async () => {
    const rig = await makeRig(true);
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000) });
    show(rig);
    fireEvent.click(await screen.findByRole('button', { name: labels.deny }));
    await screen.findByText(text.challenge.denied);
    fireEvent.click(screen.getByRole('button', { name: labels.close }));
    const empty = await screen.findByTestId('requests-empty');
    const recent = await within(empty).findByText(text.requests.recentTitle);
    const card = recent.closest('.card-v2');
    // "Book a visit" is not a payment purpose, so the line shows only the label, never the raw purpose.
    expect(card?.textContent).toContain(text.requests.recentDenied);
    expect(card?.textContent).not.toContain('Book a visit');
    expect(card?.querySelector('.requests-recent-mark')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows a payment decision in RECENTLY as the label, amount and shop, never the raw purpose', async () => {
    const rig = await makeRig(true);
    const purpose =
      'ttt-pay/2 s=https://library.pablodrum.xyz p=0x1111111111111111111111111111111111111111 a=30000 t=0x036CbD53842c5426634e7929541eC2318f3dCF7e n=eip155:84532 r=over_payment_limit k=abc';
    await rig.store.putChallenge({ ...challengeAt(rig, 60_000, 'paid-1'), purpose, state: 'pending' });
    await rig.store.recordChallengeOutcome('paid-1', 'denied', rig.now(), {
      at: rig.now(),
      kind: 'denied',
      audience: 'Dr. Frankenstein',
      purpose,
    });
    show(rig);
    const recent = await screen.findByText(text.requests.recentTitle);
    const card = recent.closest('.card-v2') as HTMLElement;
    expect(within(card).getByText(`${text.requests.recentDenied} 0.03 USDC \u00B7 library.pablodrum.xyz`)).toBeTruthy();
    expect(card.textContent).not.toContain('ttt-pay');
    expect(card.textContent).not.toContain('p=0x');
  });
  it('shows the orange count pill and the "One for you, boss." bubble for one request, and the first card has the orange border', async () => {
    const rig = await makeRig(true);
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000) });
    show(rig);
    expect((await screen.findByTestId('requests-count')).textContent).toBe('1 waiting');
    expect(screen.getByText(text.requests.bubbleOne)).toBeTruthy();
    expect((await screen.findByTestId('challenge-card')).classList.contains('request-card--first')).toBe(true);
    expect(screen.queryByTestId('requests-banner')).toBeNull();
  });

  it('gives a payment request the x402 PAYMENT tag and the time bar, and a command request the COMMAND tag', async () => {
    const rig = await makeRig(true);
    const agentDid = await newAgentDid();
    addIncomingChallenge({
      challenge: challengeAt(rig, 60_000),
      agentDid,
      action: 'Pay the shop',
      mandate: { counterparty: 'https://shop.example', maxDurationMinutes: 60 },
    });
    show(rig);
    await screen.findByTestId('challenge-card');
    expect(screen.getByText(text.requests.paymentTag).classList.contains('request-tag')).toBe(true);
    expect(screen.getByTestId('approve-time-bar')).toBeTruthy();
    cleanup();
    clearIncomingChallenges();
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000, 'nonce-2'), action: 'git push' });
    show(rig);
    expect((await screen.findByText(text.requests.commandTag)).classList.contains('request-tag')).toBe(true);
  });

  it('shows a banner for a request that arrives while the screen is open, and the banner opens it', async () => {
    const rig = await makeRig(true);
    show(rig);
    await screen.findByTestId('requests-empty');
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000) });
    const banner = await screen.findByTestId('requests-banner');
    expect(within(banner).getByText(text.requests.newBubble)).toBeTruthy();
    await screen.findByTestId('challenge-card');
    fireEvent.click(within(banner).getByRole('button', { name: text.requests.newBubble }));
    expect(screen.queryByTestId('requests-banner')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('challenge-card'));
  });

  it('shows a pending card with the short agent fingerprint, the time left and the Open action', async () => {
    const rig = await makeRig(true);
    const agentDid = await newAgentDid();
    const fp = await ownerFingerprint(agentDid);
    if (!fp.ok) throw new Error('fingerprint');
    const short = fp.value.split('-').slice(0, 2).join('-');
    addIncomingChallenge({ challenge: challengeAt(rig, 270_000), agentDid });
    show(rig);
    const card = await screen.findByTestId('challenge-card');
    expect(screen.queryByTestId('requests-empty')).toBeNull();

    await waitFor(() => expect(screen.getByTestId('request-agent').textContent).toBe(`Agent ${short}`));
    expect(card.textContent).not.toContain(fp.value);
    expect(screen.getByTestId('request-time-left').textContent).toBe('4 min left');
    expect(within(card).getByRole('button', { name: labels.openRequest })).toBeTruthy();
  });

  it('counts the time left down with the clock', async () => {
    const rig = await makeRig(true);
    addIncomingChallenge({ challenge: challengeAt(rig, 270_000) });
    show(rig);
    await screen.findByTestId('request-time-left');
    rig.advance(60_000);
    await waitFor(() => expect(screen.getByTestId('request-time-left').textContent).toBe('3 min left'), {
      timeout: 1000,
    });
  });

  it('Open navigates to the approval route for a request that came through a Relay', async () => {
    const rig = await makeRig(true);
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000), relay });
    show(rig);
    fireEvent.click(await screen.findByRole('button', { name: labels.openRequest }));
    expect(window.location.hash.startsWith('#/approve?')).toBe(true);
    expect(parseRoute(window.location.hash)).toBe('approve');
  });

  it('Open moves focus to the request when it has no approval link, and does not leave the screen', async () => {
    const rig = await makeRig(true);
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000) });
    show(rig);
    fireEvent.click(await screen.findByRole('button', { name: labels.openRequest }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: text.challenge.title }));
    expect(window.location.hash).toBe('');
  });

  it('keeps every action on the card and gives each one the card-button class', async () => {
    const rig = await makeRig(true);
    addIncomingChallenge({ challenge: challengeAt(rig, 60_000) });
    show(rig);
    const card = await screen.findByTestId('challenge-card');
    const buttons = within(card).getAllByRole('button');
    const names = buttons.map((b) => b.textContent);
    expect(names).toEqual(expect.arrayContaining([labels.openRequest, labels.approve, labels.deny]));
    for (const b of buttons) expect(b.classList.contains('card-button'), b.textContent ?? '').toBe(true);
  });
});
