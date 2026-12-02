import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider } from '../../app-context.js';
import { addIncomingChallenge, clearIncomingChallenges, removeIncomingChallenge } from '../challenge-inbox.js';
import { makeUiRig, setUpOwner, type UiRig } from '../../testing/ui-rig.js';
import { text } from '../messages.js';
import { Identity } from './Identity.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

const RELAY = 'https://relay.example';
const ID = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
const BUBBLE_IDLE = `${text.home.bubble} ${text.home.bubbleAction}`;

/** Clock the test moves by hand. The screen reads it for the expiry check. */
let now = 0;

/** A request that waits for the Owner, as the announcement lists it. */
function announce(nonce: string, expiresAt = now + 600_000): void {
  addIncomingChallenge({
    challenge: { nonce, audience: 'Clinic', purpose: 'Visit the clinic', expiresAt },
    relay: { origin: RELAY, id: ID },
  });
}

async function renderHome(): Promise<UiRig> {
  const rig = makeUiRig(true, 'identity-request');
  await setUpOwner(rig);
  rig.services.clock = () => now;
  render(
    <AppProvider services={rig.services}>
      <Identity />
    </AppProvider>,
  );
  await screen.findByTestId('owner-fingerprint');
  return rig;
}

beforeEach(() => {
  now = Date.parse('2026-12-03T12:00:00.000Z');
  window.location.hash = '';
  clearIncomingChallenges();
});

afterEach(() => {
  cleanup();
  clearIncomingChallenges();
});

describe('Home: a request waits', () => {
  it('changes the speech bubble to "New request, boss." and the Ghost to its waiting face', async () => {
    await renderHome();
    expect(screen.getByTestId('home-ghost-bubble').textContent).toBe(BUBBLE_IDLE);

    act(() => announce('n-1'));

    const bubble = screen.getByTestId('home-ghost-bubble');
    expect(bubble.textContent).toBe(text.home.requestBubble);
    expect(bubble.classList.contains('home-ghost-bubble--request')).toBe(true);
    expect(document.querySelector('[data-face="waiting"]')).not.toBeNull();
  });

  it('shows "1 request waiting" with "Your agent needs your OK." and the Review button in the status card', async () => {
    await renderHome();
    act(() => announce('n-1'));

    const status = screen.getByTestId('home-status');
    expect(status.getAttribute('data-state')).toBe('waiting');
    expect(status.textContent).toContain(text.home.waitingOne);
    expect(status.textContent).toContain('Your agent needs your OK.');
    expect(screen.getByRole('button', { name: text.home.review })).toBeTruthy();
  });

  it('opens the request when the bubble is tapped', async () => {
    await renderHome();
    act(() => announce('n-1'));

    fireEvent.click(screen.getByTestId('home-ghost-bubble'));
    expect(window.location.hash.startsWith('#/approve?')).toBe(true);
    expect(window.location.hash).toContain(`id=${ID}`);
  });

  it('counts two requests in the status card and still opens the first one from the bubble', async () => {
    await renderHome();
    act(() => {
      announce('n-1');
      announce('n-2');
    });

    expect(screen.getByTestId('home-status').textContent).toContain(text.home.waitingMany.replace('N', '2'));
    expect(screen.getByTestId('home-ghost-bubble').textContent).toBe(text.home.requestBubble);
  });
});

describe('Home: the bubble goes back', () => {
  it('returns to "Want to know more? Tap me" when the request is answered', async () => {
    await renderHome();
    act(() => announce('n-1'));
    expect(screen.getByTestId('home-ghost-bubble').textContent).toBe(text.home.requestBubble);

    act(() => removeIncomingChallenge('n-1'));

    expect(screen.getByTestId('home-ghost-bubble').textContent).toBe(BUBBLE_IDLE);
    expect(screen.getByTestId('home-status').getAttribute('data-state')).toBe('quiet');
  });

  it('returns to the idle bubble when the store already records the request as decided', async () => {
    const rig = await renderHome();
    await rig.store.putChallenge({ nonce: 'n-1', audience: 'Clinic', purpose: 'Visit', expiresAt: now + 600_000, state: 'denied' });
    act(() => announce('n-1'));

    await vi.waitFor(() => expect(screen.getByTestId('home-ghost-bubble').textContent).toBe(BUBBLE_IDLE));
  });

  it('returns to the idle bubble when the request expires while it waits', async () => {
    await renderHome();
    act(() => announce('n-1', now + 1_500));
    expect(screen.getByTestId('home-ghost-bubble').textContent).toBe(text.home.requestBubble);

    now += 2_000;

    await vi.waitFor(() => expect(screen.getByTestId('home-ghost-bubble').textContent).toBe(BUBBLE_IDLE), { timeout: 3_000 });
  });
});

describe('Home request announcement: stylesheet check', () => {
  // jsdom does not run animations, so these checks read the rules that theme.css gives the bubble and the dot.
  const css = readFileSync(join(process.cwd(), 'src', 'ui', 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  const rule = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[{}])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  };

  it('gives the bubble a violet fill, an accent border and a pulsing glow of about 24 px over 1.6 s', () => {
    const bubble = rule('.home-ghost-bubble--request');
    expect(bubble).toMatch(/background\s*:\s*#2a1a3a/);
    expect(bubble).toMatch(/border\s*:\s*1\.5px solid var\(--color-accent\)/);
    expect(bubble).toMatch(/animation\s*:\s*home-bubble-glow\s+1\.6s/);
    expect(css).toMatch(/@keyframes home-bubble-glow\s*\{[\s\S]*?24px/);
  });

  it('keeps the bubble still with reduced motion', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.home-ghost-bubble--request\s*\{\s*animation:\s*none;/);
  });

  it('keeps the status dot pulsing only without reduced motion', () => {
    expect(rule('.home-status-dot--waiting')).toMatch(/animation\s*:\s*home-status-pulse/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^@]*?\.home-status-dot--waiting\s*\{\s*animation:\s*none/);
  });
});
