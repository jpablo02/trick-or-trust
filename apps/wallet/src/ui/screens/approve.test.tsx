import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApprovalLink } from '@trick-or-trust/guard/wire';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { HostNotAllowedError } from '../../hosts.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import { clearIncomingChallenges, listIncomingChallenges } from '../challenge-inbox.js';
import { approvalsUi, guardUi } from '../messages.js';
import { Approve, relayFetchMessage, secondsLeft } from './Approve.js';

const ID = 'A'.repeat(43);
const RELAY = 'https://relay.test';

interface Rig {
  services: AppServices;
  fetchFn: ReturnType<typeof vi.fn>;
  setNow: (n: number) => void;
}

function makeRig(fetchImpl: (url: string) => Promise<Response>): Rig {
  let now = 1_000_000;
  const fetchFn = vi.fn(fetchImpl);
  const services = {
    store: new MemoryKeyStore(),
    clock: () => now,
    fetch: fetchFn as unknown as typeof fetch,
    config: loadWalletConfig({}),
    refreshHosts: async () => {},
  } as unknown as AppServices;
  return { services, fetchFn, setNow: (n) => (now = n) };
}

const challengeBody = (expiresAt: number): Response =>
  new Response(
    JSON.stringify({ challenge: { nonce: 'nonce-approve-1', audience: 'Clinic', purpose: 'Book a visit', expiresAt } }),
    { status: 200 },
  );

function open(rig: Rig, hash: string): void {
  window.location.hash = hash;
  render(
    <AppProvider services={rig.services}>
      <Approve />
    </AppProvider>,
  );
}

const link = (relay = RELAY, id = ID): string => new URL(buildApprovalLink('https://wallet.test/', { relay, id })).hash;

beforeEach(() => {
  window.location.hash = '';
});
afterEach(() => {
  cleanup();
  clearIncomingChallenges();
});

describe('Approve screen', () => {
  it('fetches the challenge, lists it with the relay field and shows purpose, audience and whole seconds', async () => {
    const rig = makeRig(async () => challengeBody(1_000_000 + 90_500));
    open(rig, link());
    expect((await screen.findByTestId('approve-purpose')).textContent).toContain('Book a visit');
    expect((screen.getByTestId('approve-audience')).textContent).toContain('Clinic');
    expect((screen.getByTestId('approve-countdown')).textContent).toContain(`91 ${approvalsUi.seconds}`);
    expect(rig.fetchFn).toHaveBeenCalledTimes(1);
    expect(rig.fetchFn.mock.calls[0]?.[0]).toBe(`${RELAY}/v1/challenges/${ID}`);
    expect(listIncomingChallenges()[0]?.relay).toEqual({ origin: RELAY, id: ID });
  });

  it('updates the countdown as the clock advances', async () => {
    const rig = makeRig(async () => challengeBody(1_000_000 + 60_000));
    open(rig, link());
    await screen.findByTestId('approve-countdown');
    expect((screen.getByTestId('approve-countdown')).textContent).toContain('60');
    rig.setNow(1_000_000 + 10_000);
    await waitFor(() => expect((screen.getByTestId('approve-countdown')).textContent).toContain('50'));
    rig.setNow(1_000_000 + 60_000);
    expect((await screen.findByTestId('approve-expired')).textContent).toContain(guardUi.expired);
  });

  it('shows a timed-out message and lists nothing when the challenge is already expired', async () => {
    const rig = makeRig(async () => challengeBody(1_000_000 - 1));
    open(rig, link());
    expect((await screen.findByTestId('approve-expired')).textContent).toContain(guardUi.expired);
    expect(listIncomingChallenges()).toHaveLength(0);
  });

  it('sends no request and leaves the screen unchanged for a bad challenge id', async () => {
    const rig = makeRig(async () => challengeBody(2_000_000));
    open(rig, `#/approve?relay=${encodeURIComponent(RELAY)}&id=short`);
    expect(await screen.findByTestId('screen-challenges')).toBeTruthy();
    expect(rig.fetchFn).not.toHaveBeenCalled();
    expect(listIncomingChallenges()).toHaveLength(0);
  });

  it('sends no request and says the host is not allowed for a malformed relay origin', () => {
    const rig = makeRig(async () => challengeBody(2_000_000));
    open(rig, `#/approve?relay=${encodeURIComponent('ftp://relay.test')}&id=${ID}`);
    expect((screen.getByTestId('approve-error')).textContent).toContain(guardUi.host_not_allowed);
    expect(rig.fetchFn).not.toHaveBeenCalled();
  });

  it('shows host not allowed when the guarded fetch refuses the origin', async () => {
    const rig = makeRig(async () => {
      throw new HostNotAllowedError('relay.test');
    });
    open(rig, link());
    expect((await screen.findByTestId('approve-error')).textContent).toContain(guardUi.host_not_allowed);
    expect(listIncomingChallenges()).toHaveLength(0);
  });

  it('shows unreachable and rejected messages', async () => {
    const down = makeRig(async () => {
      throw new Error('down');
    });
    open(down, link());
    expect((await screen.findByTestId('approve-error')).textContent).toContain(guardUi.unreachable);
    cleanup();
    const nope = makeRig(async () => new Response('{}', { status: 404 }));
    open(nope, link());
    expect((await screen.findByTestId('approve-error')).textContent).toContain(guardUi.rejected);
  });
});

describe('helpers', () => {
  it('maps relay codes to messages', () => {
    expect(relayFetchMessage('host_not_allowed')).toBe(guardUi.host_not_allowed);
    expect(relayFetchMessage('unreachable')).toBe(guardUi.unreachable);
    expect(relayFetchMessage('malformed')).toBe(guardUi.rejected);
  });

  it('rounds up to whole seconds and never goes below zero', () => {
    expect(secondsLeft(10_001, 0)).toBe(11);
    expect(secondsLeft(10_000, 0)).toBe(10);
    expect(secondsLeft(0, 5_000)).toBe(0);
  });
});
