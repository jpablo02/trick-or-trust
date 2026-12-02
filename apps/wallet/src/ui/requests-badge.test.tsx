import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import { makeUiRig, setUpOwner, type UiRig } from '../testing/ui-rig.js';
import { addIncomingChallenge, clearIncomingChallenges, removeIncomingChallenge } from './challenge-inbox.js';
import { labels } from './messages.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

const NOW = Date.parse('2026-12-03T12:00:00.000Z');
const RELAY = 'https://relay.example';
const ID = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';

async function renderApp(): Promise<UiRig> {
  const rig = makeUiRig(true, 'requests-badge');
  await setUpOwner(rig);
  rig.services.clock = () => NOW;
  window.location.hash = '#/identity';
  render(<App services={rig.services} />);
  await screen.findByTestId('screen-identity');
  return rig;
}

function announce(nonce: string, expiresAt = NOW + 600_000): void {
  addIncomingChallenge({
    challenge: { nonce, audience: 'Clinic', purpose: 'Visit the clinic', expiresAt },
    relay: { origin: RELAY, id: ID },
  });
}

const badge = (): HTMLElement | null => screen.queryByTestId('requests-tab-badge');

beforeEach(() => {
  clearIncomingChallenges();
});

afterEach(() => {
  cleanup();
  clearIncomingChallenges();
  window.location.hash = '';
});

describe('Requests tab badge', () => {
  it('shows no badge when no request waits, and the tab keeps its name', async () => {
    await renderApp();

    expect(badge()).toBeNull();
    expect(screen.getByRole('button', { name: labels.nav.approvals })).toBeTruthy();
  });

  it('shows the number of waiting requests on the Requests tab', async () => {
    await renderApp();

    act(() => announce('n-1'));
    await waitFor(() => expect(badge()?.textContent).toBe('1'));
    expect(badge()?.closest('button')?.textContent).toContain(labels.nav.approvals);

    act(() => announce('n-2'));
    await waitFor(() => expect(badge()?.textContent).toBe('2'));
  });

  it('keeps the tab accessible name unchanged by the badge', async () => {
    await renderApp();
    act(() => announce('n-1'));

    await waitFor(() => expect(badge()).not.toBeNull());
    expect(screen.getByRole('button', { name: labels.nav.approvals })).toBeTruthy();
  });

  it('hides the badge when the last request is answered', async () => {
    await renderApp();
    act(() => announce('n-1'));
    await waitFor(() => expect(badge()).not.toBeNull());

    act(() => removeIncomingChallenge('n-1'));

    await waitFor(() => expect(badge()).toBeNull());
  });

  it('does not count a request that has already expired', async () => {
    await renderApp();

    act(() => announce('n-old', NOW - 1));

    expect(badge()).toBeNull();
  });

  it('caps the number at 99+', async () => {
    await renderApp();
    act(() => {
      for (let i = 0; i < 100; i += 1) announce(`n-${i}`);
    });

    await waitFor(() => expect(badge()?.textContent).toBe('99+'));
  });
});
