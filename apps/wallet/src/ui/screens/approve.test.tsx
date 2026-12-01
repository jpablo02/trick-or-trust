import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jwkToDid, ownerFingerprint } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import { buildApprovalLink } from '@trick-or-trust/guard/wire';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { HostNotAllowedError } from '../../hosts.js';
import { runSetup } from '../../flows/setup.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import { createWebAuthnDouble, deterministicPrf, type WebAuthnDouble } from '../../testing/webauthn-double.js';
import { createUnlockGate } from '../../unlock/gate.js';
import { GrantLedger } from '../../unlock/grant-ledger.js';
import { clearIncomingChallenges, listIncomingChallenges } from '../challenge-inbox.js';
import { approvalsUi, ghostBubble, guardApproval, guardUi, labels, text } from '../messages.js';
import type { ReactElement } from 'react';
import { useRoute } from '../router.js';
import { receiveChallenge } from '../../flows/challenge.js';
import { Approve, relayFetchMessage, secondsLeft } from './Approve.js';
import { GuardApproval } from './GuardApproval.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

const ID = 'A'.repeat(43);
const RELAY = 'https://relay.test';
const T0 = 1_000_000;

/** Under jsdom, TextEncoder bytes fail the global instanceof check. Re-wrapping keeps the check strict. */
function realmSafe(inner: WebAuthnDouble): WebAuthnDouble {
  const wrap = (b: Uint8Array): Uint8Array => new Uint8Array(b);
  const originalGet = inner.get.bind(inner);
  inner.get = async (opts) => {
    const r = await originalGet(opts);
    return { ...r, credentialId: wrap(r.credentialId), clientDataJSON: wrap(r.clientDataJSON), authenticatorData: wrap(r.authenticatorData) };
  };
  return inner;
}

async function newAgentDid(): Promise<string> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

interface ChallengeSpec {
  nonce?: string;
  audience?: string;
  purpose?: string;
  ttlMs?: number;
}

type PostAnswer = number | Error | Promise<number>;

interface Rig {
  services: AppServices;
  store: MemoryKeyStore;
  double: WebAuthnDouble;
  fetchFn: ReturnType<typeof vi.fn>;
  posts: RequestInit[];
  audience: string;
  advance: (ms: number) => void;
  setChallenge: (spec: ChallengeSpec) => void;
  /** Answers for the next POSTs, in order. Default 202. */
  answers: PostAnswer[];
  /** Runs inside the next POST before it answers. */
  onPost: { fn?: () => void };
}

async function makeRig(spec: ChallengeSpec = {}): Promise<Rig> {
  const store = new MemoryKeyStore();
  const double = realmSafe(
    createWebAuthnDouble({
      origin: window.location.origin,
      rpId: window.location.hostname,
      prfOutput: deterministicPrf('approve'),
    }),
  );
  let offset = 0;
  const clock = (): number => T0 + offset;
  const ledger = new GrantLedger();
  const gate = createUnlockGate({ port: double, store, ledger, clock, origin: window.location.origin });
  const audience = await newAgentDid();
  let current: Required<ChallengeSpec> = {
    nonce: 'nonce-approve-1',
    audience,
    purpose: 'Book a visit',
    ttlMs: 90_500,
    ...spec,
  } as Required<ChallengeSpec>;
  const posts: RequestInit[] = [];
  const answers: PostAnswer[] = [];
  const onPost: { fn?: () => void } = {};
  const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(init);
      onPost.fn?.();
      const a = answers.shift() ?? 202;
      if (a instanceof Error) throw a;
      return new Response(null, { status: await a });
    }
    return new Response(
      JSON.stringify({
        challenge: {
          nonce: current.nonce,
          audience: current.audience,
          purpose: current.purpose,
          expiresAt: clock() + current.ttlMs,
        },
      }),
      { status: 200 },
    );
  });
  const services: AppServices = {
    store,
    ledger,
    gate,
    port: double,
    clock,
    fetch: fetchFn as unknown as typeof fetch,
    config: loadWalletConfig({}),
    refreshHosts: async () => {},
  };
  const setup = await runSetup({ port: double, store, clock, origin: window.location.origin, rpId: window.location.hostname });
  expect(setup).toMatchObject({ ok: true });
  return {
    services,
    store,
    double,
    fetchFn,
    posts,
    audience,
    answers,
    onPost,
    advance: (ms) => (offset += ms),
    setChallenge: (s) => (current = { ...current, ...s } as Required<ChallengeSpec>),
  };
}

const link = (relay = RELAY, id = ID): string => new URL(buildApprovalLink('https://wallet.test/', { relay, id })).hash;

function open(rig: Rig, hash: string = link()): void {
  window.location.hash = hash;
  render(
    <AppProvider services={rig.services}>
      <Approve />
    </AppProvider>,
  );
}

async function ready(rig: Rig): Promise<void> {
  open(rig);
  await screen.findByTestId('approve-purpose');
  // Wait for the audience fingerprint so Approve is rendered.
  await waitFor(() => expect(screen.getByTestId('approve-from').textContent).toMatch(/ · .+/));
}

const approveBtn = (): HTMLButtonElement => screen.getByRole('button', { name: labels.approve }) as HTMLButtonElement;
const denyBtn = (): HTMLButtonElement => screen.getByRole('button', { name: labels.deny }) as HTMLButtonElement;
const checkbox = (): HTMLInputElement => screen.getByRole('checkbox') as HTMLInputElement;
const SHORT = `${'a'.repeat(150)} … ${'b'.repeat(90)}`;
const HIDDEN = 'echo \u202Etxt.exe';

beforeEach(() => {
  window.location.hash = '';
});
afterEach(() => {
  cleanup();
  clearIncomingChallenges();
});

function Shell(): ReactElement {
  useRoute();
  return <Approve />;
}

describe('Approve link change', () => {
  it('shows the new request when the hash changes from an old approve link to a new one', async () => {
    const rig = await makeRig({ purpose: 'Old purpose' });
    window.location.hash = link(RELAY, 'A'.repeat(43));
    render(
      <AppProvider services={rig.services}>
        <Shell />
      </AppProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('approve-purpose').textContent).toContain('Old purpose'));
    rig.setChallenge({ purpose: 'New purpose', nonce: 'nonce-approve-2' });
    act(() => {
      window.location.hash = link(RELAY, 'B'.repeat(43));
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await waitFor(() => expect(screen.getByTestId('approve-purpose').textContent).toContain('New purpose'));
  });
});

describe('Approval_Screen layout', () => {
  it('has one h1 and none of the old texts', async () => {
    const rig = await makeRig();
    await ready(rig);
    const h1 = document.querySelectorAll('h1');
    expect(h1).toHaveLength(1);
    expect(h1[0]?.textContent).toBe(guardApproval.heading);
    const body = document.body.textContent ?? '';
    expect(body).not.toContain('Requested action');
    expect(body).not.toContain(approvalsUi.noAction);
    expect(body).not.toContain('Is this really you?');
    expect(rig.fetchFn.mock.calls[0]?.[0]).toBe(`${RELAY}/v1/challenges/${ID}`);
  });

  it('shows the agent fingerprint in From and the full DID in a closed details', async () => {
    const rig = await makeRig();
    await ready(rig);
    const fp = await ownerFingerprint(rig.audience);
    if (!fp.ok) throw new Error('fp');
    expect(screen.getByTestId('approve-from').textContent).toContain(`${guardApproval.yourAgent} · ${fp.value}`);
    const details = document.querySelector('details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain(rig.audience);
  });

  it('shows "unknown fingerprint" and offers no Approve for an audience that is not a valid DID', async () => {
    const rig = await makeRig({ audience: 'Clinic' });
    open(rig);
    await screen.findByTestId('approve-purpose');
    await waitFor(() => expect(screen.getByTestId('approve-from').textContent).toContain(guardApproval.unknownFingerprint));
    expect(screen.queryByRole('button', { name: labels.approve })).toBeNull();
    expect(denyBtn().disabled).toBe(false);
  });

  it('shows Approve and Deny directly and the Deny passkey line linked to Deny', async () => {
    const rig = await makeRig();
    await ready(rig);
    expect(approveBtn().disabled).toBe(false);
    expect(denyBtn().disabled).toBe(false);
    const line = screen.getByText(guardApproval.denyPasskeyLine);
    expect(denyBtn().getAttribute('aria-describedby')).toBe(line.id);
    expect(screen.queryByText(text.challenge.title)).toBeNull();
  });

  it('shows the countdown in whole seconds and ends with the expired message', async () => {
    const rig = await makeRig({ ttlMs: 60_000 });
    await ready(rig);
    expect(screen.getByTestId('approve-countdown').textContent).toContain(`60 ${approvalsUi.seconds}`);
    rig.advance(10_000);
    await waitFor(() => expect(screen.getByTestId('approve-countdown').textContent).toContain('50'));
    rig.advance(50_000);
    expect((await screen.findByTestId('approve-final')).textContent).toContain(guardUi.expired);
    expect(screen.queryByRole('button', { name: labels.approve })).toBeNull();
    expect(screen.queryByRole('button', { name: labels.deny })).toBeNull();
  });
});

describe('Purpose, warnings and text safety', () => {
  it('shows no warning and no checkbox for a plain purpose', async () => {
    const rig = await makeRig();
    await ready(rig);
    expect(screen.getByTestId('approve-purpose').textContent).toBe('Book a visit');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('warns about a shortened purpose', async () => {
    const rig = await makeRig({ purpose: SHORT });
    await ready(rig);
    expect(screen.getByTestId('approve-warn-long').textContent).toBe(guardApproval.warnLong);
    expect(screen.queryByTestId('approve-warn-hidden')).toBeNull();
  });

  it('warns about hidden characters and shows them as escapes', async () => {
    const rig = await makeRig({ purpose: HIDDEN });
    await ready(rig);
    expect(screen.getByTestId('approve-warn-hidden').textContent).toBe(guardApproval.warnHidden);
    expect(screen.queryByTestId('approve-warn-long')).toBeNull();
    const shown = screen.getByTestId('approve-purpose').textContent ?? '';
    expect(shown).toContain('<U+202E>');
    expect(shown).not.toContain('\u202E');
  });

  it('warns when part of the command was redacted, keeps Approve disabled until the box is ticked', async () => {
    const rig = await makeRig({ purpose: 'ttt-pay --max-amount [redacted]0000' });
    await ready(rig);
    expect(screen.getByTestId('approve-warn-redacted').textContent).toBe(guardApproval.warnRedacted);
    expect(approveBtn().disabled).toBe(true);
    fireEvent.click(checkbox());
    expect(approveBtn().disabled).toBe(false);
  });

  it('shows both warnings when both apply', async () => {
    const rig = await makeRig({ purpose: `${SHORT}\u200B` });
    await ready(rig);
    expect(screen.getByTestId('approve-warn-long')).toBeTruthy();
    expect(screen.getByTestId('approve-warn-hidden')).toBeTruthy();
  });

  it('renders HTML in the purpose as text', async () => {
    const rig = await makeRig({ purpose: '<img src=x onerror=alert(1)><b>hi</b>' });
    await ready(rig);
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByTestId('approve-purpose').querySelector('b')).toBeNull();
    expect(screen.getByTestId('approve-purpose').textContent).toBe('<img src=x onerror=alert(1)><b>hi</b>');
  });

  it('collapses "X: X" and keeps "X: Y"', async () => {
    const rig = await makeRig({ purpose: 'echo hola: echo hola' });
    await ready(rig);
    expect(screen.getByTestId('approve-purpose').textContent).toBe('echo hola');
    cleanup();
    const rig2 = await makeRig({ purpose: 'echo: hola', nonce: 'nonce-approve-2' });
    await ready(rig2);
    expect(screen.getByTestId('approve-purpose').textContent).toBe('echo: hola');
  });
});

describe('Acknowledgement checkbox', () => {
  it('starts unticked, disables Approve, keeps Deny enabled', async () => {
    const rig = await makeRig({ purpose: SHORT });
    await ready(rig);
    expect(checkbox().checked).toBe(false);
    expect(approveBtn().disabled).toBe(true);
    expect(denyBtn().disabled).toBe(false);
  });

  it('enables Approve when ticked and disables it again when cleared', async () => {
    const rig = await makeRig({ purpose: HIDDEN });
    await ready(rig);
    fireEvent.click(checkbox());
    expect(approveBtn().disabled).toBe(false);
    fireEvent.click(checkbox());
    expect(approveBtn().disabled).toBe(true);
  });

  it('is a labelled native checkbox that is reachable by keyboard, and Approve points to the hint', async () => {
    const rig = await makeRig({ purpose: SHORT });
    await ready(rig);
    const box = screen.getByRole('checkbox', { name: guardApproval.ackLabel }) as HTMLInputElement;
    expect(box.type).toBe('checkbox');
    expect(box.tabIndex).toBeGreaterThanOrEqual(0);
    box.focus();
    expect(document.activeElement).toBe(box);
    // Space on a native checkbox fires a click, which toggles it.
    fireEvent.click(box);
    expect(box.checked).toBe(true);
    const hint = screen.getByText(guardApproval.ackHint);
    expect(approveBtn().getAttribute('aria-describedby')).toBe(hint.id);
  });

  it('starts unticked again for a new Challenge', async () => {
    const rig = await makeRig({ purpose: SHORT });
    await ready(rig);
    fireEvent.click(checkbox());
    expect(checkbox().checked).toBe(true);
    cleanup();
    rig.setChallenge({ nonce: 'nonce-approve-2' });
    await ready(rig);
    expect(checkbox().checked).toBe(false);
    expect(approveBtn().disabled).toBe(true);
  });
});

describe('Decisions and Final_State', () => {
  it('Approve signs once, posts once and shows the final message with no buttons and no JWS', async () => {
    const rig = await makeRig();
    await ready(rig);
    const before = rig.double.getCalls.length;
    fireEvent.click(approveBtn());
    const final = await screen.findByTestId('approve-final');
    expect(final.textContent).toBe(guardApproval.approvedFinal);
    expect(rig.double.getCalls.length - before).toBe(1);
    expect(rig.posts).toHaveLength(1);
    expect(screen.queryByRole('button', { name: labels.approve })).toBeNull();
    expect(screen.queryByRole('button', { name: labels.deny })).toBeNull();
    expect(screen.queryByTestId('approve-countdown')).toBeNull();
    const jws = JSON.parse(String(rig.posts[0]?.body)).jws as string;
    expect(jws.length).toBeGreaterThan(20);
    expect(document.body.textContent).not.toContain(jws);
    expect(document.body.textContent).not.toContain(jws.split('.')[0]);
    expect(await rig.store.getChallenge('nonce-approve-1')).toMatchObject({ state: 'approved' });
  });

  it('moves focus to the final message', async () => {
    const rig = await makeRig();
    await ready(rig);
    fireEvent.click(approveBtn());
    const final = await screen.findByTestId('approve-final');
    await waitFor(() => expect(document.activeElement).toBe(final));
    expect(final.getAttribute('role')).toBe('status');
  });

  it('Deny asks for one passkey prompt, posts one decline and shows the final message', async () => {
    const rig = await makeRig();
    await ready(rig);
    const before = rig.double.getCalls.length;
    fireEvent.click(denyBtn());
    expect((await screen.findByTestId('approve-final')).textContent).toBe(guardApproval.declinedFinal);
    expect(rig.double.getCalls.length - before).toBe(1);
    expect(rig.posts).toHaveLength(1);
    expect(screen.queryByRole('button', { name: labels.approve })).toBeNull();
    expect(await rig.store.getChallenge('nonce-approve-1')).toMatchObject({ state: 'denied' });
  });

  it('Deny with a failed passkey says the agent was not told and posts nothing', async () => {
    const rig = await makeRig();
    await ready(rig);
    rig.double.settings.outcome = 'cancel';
    fireEvent.click(denyBtn());
    expect((await screen.findByTestId('approve-final')).textContent).toBe(guardApproval.declinedNotTold);
    expect(rig.posts).toHaveLength(0);
    expect(await rig.store.getChallenge('nonce-approve-1')).toMatchObject({ state: 'denied' });
  });

  it('shows the sending state while the post is in flight', async () => {
    const rig = await makeRig();
    let release: (n: number) => void = () => {};
    rig.answers.push(new Promise<number>((r) => (release = r)));
    await ready(rig);
    fireEvent.click(approveBtn());
    expect(await screen.findByText(guardApproval.sending)).toBeTruthy();
    expect(screen.queryByTestId('approve-final')).toBeNull();
    await act(async () => release(202));
    expect((await screen.findByTestId('approve-final')).textContent).toBe(guardApproval.approvedFinal);
  });

  it('keeps the screen decidable when the passkey check is cancelled', async () => {
    const rig = await makeRig();
    await ready(rig);
    rig.double.settings.outcome = 'cancel';
    fireEvent.click(approveBtn());
    expect((await screen.findByTestId('approve-error')).textContent).toBeTruthy();
    expect(rig.posts).toHaveLength(0);
    expect(approveBtn().disabled).toBe(false);
  });
});

describe('Delivery failures', () => {
  it('Retry resends the same signed response without signing again', async () => {
    const rig = await makeRig();
    rig.answers.push(500, 202);
    await ready(rig);
    const before = rig.double.getCalls.length;
    fireEvent.click(approveBtn());
    expect((await screen.findByTestId('relay-delivery')).textContent).toBe(guardUi.approvalNotDelivered);
    expect(screen.queryByTestId('approve-final')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: labels.retry }));
    expect((await screen.findByTestId('approve-final')).textContent).toBe(guardApproval.approvedFinal);
    expect(rig.posts).toHaveLength(2);
    expect(rig.posts[1]?.body).toBe(rig.posts[0]?.body);
    expect(rig.double.getCalls.length - before).toBe(1);
  });

  it('offers Retry after a network error', async () => {
    const rig = await makeRig();
    rig.answers.push(new Error('down'));
    await ready(rig);
    fireEvent.click(approveBtn());
    await screen.findByTestId('relay-delivery');
    expect(screen.getByRole('button', { name: labels.retry })).toBeTruthy();
  });

  it.each([
    [404, guardUi.notFound],
    [400, guardUi.approvalNotDelivered],
    [403, guardUi.approvalNotDelivered],
  ])('offers no Retry after a %i answer', async (status, message) => {
    const rig = await makeRig();
    rig.answers.push(status);
    await ready(rig);
    fireEvent.click(approveBtn());
    const final = await screen.findByTestId('approve-final');
    expect(final.textContent).toBe(message);
    expect(screen.queryByRole('button', { name: labels.retry })).toBeNull();
    expect(screen.getByRole('button', { name: labels.close })).toBeTruthy();
    expect(rig.posts).toHaveLength(1);
  });

  it('offers no Retry when the failure comes after the Challenge expired', async () => {
    const rig = await makeRig({ ttlMs: 30_000 });
    rig.answers.push(503);
    rig.onPost.fn = () => rig.advance(31_000);
    await ready(rig);
    fireEvent.click(approveBtn());
    expect((await screen.findByTestId('approve-final')).textContent).toBe(guardUi.expired);
    expect(screen.queryByRole('button', { name: labels.retry })).toBeNull();
  });
});

describe('Opening the link', () => {
  it('lists nothing and shows the expired message when the Challenge already expired', async () => {
    const rig = await makeRig({ ttlMs: -1 });
    open(rig);
    expect((await screen.findByTestId('approve-expired')).textContent).toContain(guardUi.expired);
    expect(listIncomingChallenges()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: labels.approve })).toBeNull();
  });

  it('sends no request and falls back to the approvals screen for a bad challenge id', async () => {
    const rig = await makeRig();
    open(rig, `#/approve?relay=${encodeURIComponent(RELAY)}&id=short`);
    expect(await screen.findByTestId('screen-challenges')).toBeTruthy();
    expect(rig.fetchFn).not.toHaveBeenCalled();
  });

  it('sends no request and says the host is not allowed for a malformed relay origin', async () => {
    const rig = await makeRig();
    open(rig, `#/approve?relay=${encodeURIComponent('ftp://relay.test')}&id=${ID}`);
    expect(screen.getByTestId('approve-error').textContent).toContain(guardUi.host_not_allowed);
    expect(rig.fetchFn).not.toHaveBeenCalled();
  });

  it('shows host not allowed when the guarded fetch refuses the origin', async () => {
    const rig = await makeRig();
    rig.fetchFn.mockImplementation(async () => {
      throw new HostNotAllowedError('relay.test');
    });
    open(rig);
    expect((await screen.findByTestId('approve-error')).textContent).toContain(guardUi.host_not_allowed);
  });

  it('shows the unreachable message', async () => {
    const rig = await makeRig();
    rig.fetchFn.mockImplementation(async () => {
      throw new Error('down');
    });
    open(rig);
    expect((await screen.findByTestId('approve-error')).textContent).toContain(guardUi.unreachable);
  });

  it('shows the not_found message for a 404 and offers no buttons', async () => {
    const rig = await makeRig();
    rig.fetchFn.mockImplementation(async () => new Response('{}', { status: 404 }));
    open(rig);
    expect((await screen.findByTestId('approve-error')).textContent).toBe(guardUi.notFound);
    expect(screen.queryByRole('button', { name: labels.approve })).toBeNull();
    expect(screen.queryByRole('button', { name: labels.deny })).toBeNull();
  });
});

describe('helpers', () => {
  it('maps relay codes to messages', () => {
    expect(relayFetchMessage('host_not_allowed')).toBe(guardUi.host_not_allowed);
    expect(relayFetchMessage('unreachable')).toBe(guardUi.unreachable);
    expect(relayFetchMessage('not_found')).toBe(guardUi.notFound);
    expect(relayFetchMessage('malformed')).toBe(guardUi.rejected);
  });

  it('rounds up to whole seconds and never goes below zero', () => {
    expect(secondsLeft(10_001, 0)).toBe(11);
    expect(secondsLeft(10_000, 0)).toBe(10);
    expect(secondsLeft(0, 5_000)).toBe(0);
  });
});

describe('Approval sheet moments (wallet-ghost-polish)', () => {
  /** The width attribute of the Time_Bar fill rect, on a 0 to 100 viewBox. */
  const barWidth = (): number => Number(document.querySelector('rect.time-bar-fill')?.getAttribute('width'));

  it('shows the small waiting Ghost in the frame, outside the scrolling sheet, while the request is open', async () => {
    const rig = await makeRig();
    await ready(rig);
    const ghost = document.querySelector('.sheet-frame .sheet-adornments .ghost');
    expect(ghost?.classList.contains('ghost--waiting')).toBe(true);
    expect(ghost?.classList.contains('ghost--small')).toBe(true);
    expect(document.querySelector('.sheet .ghost')).toBeNull();
    expect(document.querySelector('.seal-stamp')).toBeNull();
    expect(document.querySelector('.sheet-shield')).toBeNull();
    expect(document.querySelector('.time-bar')).not.toBeNull();
  });

  it('stays waiting while the approved response is sending and while a failed delivery can be retried', async () => {
    const rig = await makeRig();
    let release: (n: number) => void = () => {};
    rig.answers.push(new Promise<number>((r) => (release = r)));
    await ready(rig);
    fireEvent.click(approveBtn());
    await screen.findByText(guardApproval.sending);
    expect(document.querySelector('.sheet-adornments .ghost--waiting')).not.toBeNull();
    expect(document.querySelector('.ghost--approved')).toBeNull();
    expect(document.querySelector('.seal-stamp')).toBeNull();
    expect(document.querySelector('.sheet--thud')).toBeNull();

    await act(async () => release(500));
    await screen.findByTestId('relay-delivery');
    expect(document.querySelector('.sheet-adornments .ghost--waiting')).not.toBeNull();
    expect(document.querySelector('.ghost--approved')).toBeNull();
    expect(document.querySelector('.seal-stamp')).toBeNull();
    expect(document.querySelector('.sheet--thud')).toBeNull();
  });

  it('shows the Seal_Stamp with the Owner fingerprint (first two groups) and the approved Ghost only once the response is delivered', async () => {
    const rig = await makeRig();
    await ready(rig);
    const owner = await rig.store.getOwner();
    if (owner === undefined) throw new Error('owner');
    const ownerFp = await ownerFingerprint(owner.did);
    if (!ownerFp.ok) throw new Error('owner fp');
    const ownerTwoGroups = ownerFp.value.split('-').slice(0, 2).join('-');
    const audienceFp = await ownerFingerprint(rig.audience);
    if (!audienceFp.ok) throw new Error('audience fp');
    fireEvent.click(approveBtn());
    await screen.findByTestId('approve-final');
    await waitFor(() => expect(document.querySelector('.seal-slot .seal-stamp')).not.toBeNull());
    const seal = document.querySelector('.seal-slot .seal-stamp') as SVGElement;
    // The seal's second text node is the fingerprint; the first is the fixed word SEALED.
    const sealFingerprint = seal.querySelectorAll('text')[1]?.textContent ?? '';
    expect(sealFingerprint).toBe(ownerTwoGroups);
    expect(sealFingerprint.split('-')).toHaveLength(2);
    expect(seal.textContent).not.toContain(audienceFp.value);
    expect(document.querySelector('.sheet-adornments .ghost--approved')).not.toBeNull();
    expect(document.querySelector('.ghost--waiting')).toBeNull();
    expect(document.querySelector('.sheet.sheet--thud')).not.toBeNull();
    expect(document.querySelector('.sheet-shield')).toBeNull();
  });

  it('shows no Seal_Stamp when the Owner cannot be loaded, and the approval still completes', async () => {
    const rig = await makeRig();
    // The approval screen reads the Owner once on mount. Signing reads it again later and must still work.
    vi.spyOn(rig.store, 'getOwner').mockResolvedValueOnce(undefined);
    await ready(rig);
    fireEvent.click(approveBtn());
    expect((await screen.findByTestId('approve-final')).textContent).toBe(guardApproval.approvedFinal);
    expect(document.querySelector('.sheet-adornments .ghost--approved')).not.toBeNull();
    expect(document.querySelector('.seal-stamp')).toBeNull();
  });

  it('shows no Seal_Stamp and no approved Ghost when the signature does not succeed', async () => {
    const rig = await makeRig();
    await ready(rig);
    rig.double.settings.outcome = 'cancel';
    fireEvent.click(approveBtn());
    await screen.findByTestId('approve-error');
    expect(document.querySelector('.seal-stamp')).toBeNull();
    expect(document.querySelector('.ghost--approved')).toBeNull();
    expect(document.querySelector('.sheet-adornments .ghost--waiting')).not.toBeNull();
  });

  it.each([
    [404, guardUi.notFound],
    [403, guardUi.approvalNotDelivered],
  ])('shows the expired Ghost and no Seal_Stamp after a terminal delivery failure (%i)', async (status, message) => {
    const rig = await makeRig();
    rig.answers.push(status);
    await ready(rig);
    fireEvent.click(approveBtn());
    expect((await screen.findByTestId('approve-final')).textContent).toBe(message);
    expect(document.querySelector('.sheet-adornments .ghost--expired')).not.toBeNull();
    expect(document.querySelector('.seal-stamp')).toBeNull();
    expect(document.querySelector('.ghost--approved')).toBeNull();
  });

  it('shows the expired Ghost when a retryable failure runs past the expiry', async () => {
    const rig = await makeRig({ ttlMs: 30_000 });
    rig.answers.push(503);
    rig.onPost.fn = () => rig.advance(31_000);
    await ready(rig);
    fireEvent.click(approveBtn());
    await screen.findByTestId('approve-final');
    expect(document.querySelector('.sheet-adornments .ghost--expired')).not.toBeNull();
    expect(document.querySelector('.seal-stamp')).toBeNull();
  });

  it('raises the Shield and shows the denied Ghost after the Owner denies', async () => {
    const rig = await makeRig();
    await ready(rig);
    fireEvent.click(denyBtn());
    await screen.findByTestId('approve-final');
    expect(document.querySelector('.sheet-adornments .ghost--denied')).not.toBeNull();
    expect(document.querySelector('.sheet-adornments .sheet-shield .shield')).not.toBeNull();
    expect(document.querySelector('.seal-stamp')).toBeNull();
    expect(document.querySelector('.ghost--approved')).toBeNull();
  });

  it('places the Shield beside the Ghost in the same adornments, outside the sheet, after a denial', async () => {
    const rig = await makeRig();
    await ready(rig);
    fireEvent.click(denyBtn());
    await screen.findByTestId('approve-final');
    const ghostPeek = document.querySelector('.sheet-adornments > .sheet-ghost');
    const shield = document.querySelector('.sheet-adornments > .sheet-shield');
    expect(ghostPeek?.querySelector('.ghost--denied')).not.toBeNull();
    expect(shield?.querySelector('.shield')).not.toBeNull();
    expect(document.querySelector('.sheet .sheet-shield')).toBeNull();
    expect(document.querySelector('.sheet .sheet-ghost')).toBeNull();
  });

  it('shows the expired Ghost, an empty Time_Bar and no Seal_Stamp after the request expires', async () => {
    const rig = await makeRig({ ttlMs: 60_000 });
    await ready(rig);
    rig.advance(60_000);
    await waitFor(() => expect(document.querySelector('.sheet-adornments .ghost--expired')).not.toBeNull());
    expect(document.querySelector('.ghost--expired .ghost-aura')).toBeNull();
    expect(document.querySelector('rect.time-bar-fill')?.getAttribute('width')).toBe('0');
    expect(document.querySelector('.time-bar--low')).not.toBeNull();
    expect(document.querySelector('.seal-stamp')).toBeNull();
  });

  it('turns the Time_Bar red at 20% or less of the lifetime left, and shrinks it as time runs down', async () => {
    const rig = await makeRig({ ttlMs: 60_000 });
    await ready(rig);
    expect(barWidth()).toBe(100);
    expect(document.querySelector('.time-bar--low')).toBeNull();

    rig.advance(40_000);
    await waitFor(() => expect(screen.getByTestId('approve-countdown').textContent).toContain('20'));
    expect(barWidth()).toBeCloseTo((20_000 / 60_000) * 100, 6);
    expect(document.querySelector('.time-bar--low')).toBeNull();

    rig.advance(8_000);
    await waitFor(() => expect(screen.getByTestId('approve-countdown').textContent).toContain('12'));
    expect(barWidth()).toBeCloseTo(20, 6);
    expect(document.querySelector('.time-bar--low')).not.toBeNull();
  });

  it('hides the Time_Bar once the Owner approves', async () => {
    const rig = await makeRig();
    await ready(rig);
    expect(document.querySelector('.time-bar')).not.toBeNull();
    fireEvent.click(approveBtn());
    await screen.findByTestId('approve-final');
    expect(document.querySelector('.time-bar')).toBeNull();
    expect(document.querySelector('rect.time-bar-fill')).toBeNull();
  });

  it('hides the Time_Bar once the Owner denies', async () => {
    const rig = await makeRig();
    await ready(rig);
    fireEvent.click(denyBtn());
    await screen.findByTestId('approve-final');
    expect(document.querySelector('.time-bar')).toBeNull();
    expect(document.querySelector('rect.time-bar-fill')).toBeNull();
  });
});
describe('Lantern and purpose sweep (wallet-ghost-polish 6.2)', () => {
  it('shows the Lantern in the sheet Ghost and the sweep on the command when hidden characters are flagged', async () => {
    const rig = await makeRig({ purpose: HIDDEN });
    await ready(rig);
    expect(document.querySelector('.sheet-frame .sheet-adornments .ghost--lantern')).not.toBeNull();
    expect(document.querySelector('.sheet-adornments .ghost-lantern')).not.toBeNull();
    expect(document.querySelector('.sheet .ghost-lantern')).toBeNull();
    expect(screen.getByTestId('approve-purpose').classList.contains('purpose-sweep')).toBe(true);
  });

  it('shows neither the Lantern nor the sweep for a plain purpose', async () => {
    const rig = await makeRig();
    await ready(rig);
    expect(document.querySelector('.ghost--lantern')).toBeNull();
    expect(document.querySelector('.ghost-lantern')).toBeNull();
    expect(document.querySelector('[data-slot="lantern"]')).toBeNull();
    expect(screen.getByTestId('approve-purpose').classList.contains('purpose-sweep')).toBe(false);
  });

  it.each([
    ['shortened', SHORT],
    ['redacted', 'ttt-pay --max-amount [redacted]0000'],
  ])('shows neither the Lantern nor the sweep for a %s purpose, which has no hidden characters', async (_kind, purpose) => {
    const rig = await makeRig({ purpose });
    await ready(rig);
    expect(document.querySelector('.ghost-lantern')).toBeNull();
    expect(screen.getByTestId('approve-purpose').classList.contains('purpose-sweep')).toBe(false);
  });
});

describe('Speech bubble above the Ghost (wallet-ghost-polish 7.4)', () => {
  const bubble = (): HTMLElement | null => document.querySelector<HTMLElement>('.sheet-adornments .ghost-bubble');

  /**
   * Mounts GuardApproval directly with the random source injected, using the same Challenge the route
   * would receive. Returns a function that re-renders the same props.
   */
  async function mountDirect(rig: Rig, random: () => number): Promise<() => void> {
    const received = await receiveChallenge(
      { nonce: 'nonce-approve-1', audience: rig.audience, purpose: 'Book a visit', expiresAt: rig.services.clock() + 90_500 },
      rig.services,
    );
    if (!received.ok) throw new Error('receive');
    const challenge = received.value;
    const tree = (): ReactElement => (
      <AppProvider services={rig.services}>
        <GuardApproval challenge={challenge} relay={{ origin: RELAY, id: ID }} random={random} />
      </AppProvider>
    );
    const view = render(tree());
    await screen.findByTestId('approve-purpose');
    await waitFor(() => expect(screen.getByTestId('approve-from').textContent).toMatch(/ · .+/));
    return () => view.rerender(tree());
  }

  it('shows one denied line after a denial, as a decorative aria-hidden element with no style attribute', async () => {
    const rig = await makeRig();
    await ready(rig);
    fireEvent.click(denyBtn());
    await screen.findByTestId('approve-final');
    expect(document.querySelectorAll('.ghost-bubble')).toHaveLength(1);
    expect(ghostBubble.denied).toContain(bubble()?.textContent as (typeof ghostBubble.denied)[number]);
    expect(bubble()?.getAttribute('aria-hidden')).toBe('true');
    expect(bubble()?.hasAttribute('style')).toBe(false);
    expect(document.querySelector('.sheet .ghost-bubble')).toBeNull();
    expect(screen.getByTestId('approve-final').textContent).toBe(guardApproval.declinedFinal);
  });

  it('shows no bubble while the approved response is sending or when the delivery can still be retried', async () => {
    const rig = await makeRig();
    let release: (n: number) => void = () => {};
    rig.answers.push(new Promise<number>((r) => (release = r)));
    await ready(rig);
    fireEvent.click(approveBtn());
    await screen.findByText(guardApproval.sending);
    expect(bubble()).toBeNull();
    await act(async () => release(500));
    await screen.findByTestId('relay-delivery');
    expect(bubble()).toBeNull();
  });

  it('shows one delivered line only once the approved response is Delivered', async () => {
    const rig = await makeRig();
    await ready(rig);
    fireEvent.click(approveBtn());
    await screen.findByTestId('approve-final');
    expect(document.querySelectorAll('.ghost-bubble')).toHaveLength(1);
    expect(ghostBubble.delivered).toContain(bubble()?.textContent as (typeof ghostBubble.delivered)[number]);
    expect(bubble()?.getAttribute('aria-hidden')).toBe('true');
    expect(bubble()?.hasAttribute('style')).toBe(false);
    expect(screen.getByTestId('approve-final').textContent).toBe(guardApproval.approvedFinal);
  });

  it('shows no bubble while the request is open and none after it expires without a decision', async () => {
    const rig = await makeRig({ ttlMs: 60_000 });
    await ready(rig);
    expect(bubble()).toBeNull();
    rig.advance(60_000);
    await waitFor(() => expect(document.querySelector('.sheet-adornments .ghost--expired')).not.toBeNull());
    expect(bubble()).toBeNull();
  });

  it('picks the denied line from the injected random source, once, and does not call it during render', async () => {
    const rig = await makeRig();
    const random = vi.fn(() => 0.99);
    await mountDirect(rig, random);
    expect(random).not.toHaveBeenCalled();
    expect(bubble()).toBeNull();
    fireEvent.click(denyBtn());
    await screen.findByTestId('approve-final');
    expect(random).toHaveBeenCalledTimes(1);
    expect(bubble()?.textContent).toBe(ghostBubble.denied[ghostBubble.denied.length - 1]);
  });

  it('picks the delivered line from the injected random source', async () => {
    const rig = await makeRig();
    const random = vi.fn(() => 0);
    await mountDirect(rig, random);
    fireEvent.click(approveBtn());
    await screen.findByTestId('approve-final');
    expect(random).toHaveBeenCalledTimes(1);
    expect(bubble()?.textContent).toBe(ghostBubble.delivered[0]);
  });

  it('keeps the picked line across a re-render instead of picking again', async () => {
    const rig = await makeRig();
    // A second pick would return the other denied line, so a stable line proves no re-pick happened.
    const random = vi.fn().mockReturnValueOnce(0).mockReturnValue(0.99);
    const rerender = await mountDirect(rig, random);
    fireEvent.click(denyBtn());
    await screen.findByTestId('approve-final');
    const first = bubble()?.textContent;
    expect(first).toBe(ghostBubble.denied[0]);
    rerender();
    expect(bubble()?.textContent).toBe(first);
    expect(random).toHaveBeenCalledTimes(1);
  });
});
