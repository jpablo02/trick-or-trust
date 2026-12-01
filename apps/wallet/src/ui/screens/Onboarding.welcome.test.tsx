import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App.js';
import { makeUiRig } from '../../testing/ui-rig.js';
import { labels, pwaUi, text } from '../messages.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

/** Offers the browser install prompt to the page, as Chromium does when the app can be installed. */
function offerInstall(prompt: () => Promise<void> = async () => undefined): void {
  const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void> };
  Object.assign(event, { prompt });
  act(() => {
    window.dispatchEvent(event);
  });
}

/** Renders the whole app with no Owner, so the first-run setup screen is the one shown. */
async function renderFirstRun(label: string): Promise<HTMLElement> {
  window.location.hash = '';
  const rig = makeUiRig(true, label);
  const { container } = render(<App services={rig.services} />);
  await screen.findByTestId('screen-onboarding');
  return container;
}

afterEach(() => {
  cleanup();
  window.location.hash = '';
  // Clears the install prompt the test offered, so the next test starts without one.
  act(() => {
    window.dispatchEvent(new Event('appinstalled'));
  });
});

describe('first-run welcome layout (wallet-ghost-polish 12.1)', () => {
  it('shows the idle Ghost at the top of the first-run view', async () => {
    const container = await renderFirstRun('welcome-ghost');
    const ghost = container.querySelector('.welcome-ghost');
    expect(ghost).not.toBeNull();
    expect(ghost?.classList.contains('ghost--idle')).toBe(true);
    expect(ghost?.querySelector('.ghost-aura')).not.toBeNull();
    expect(ghost?.querySelector('[data-face="idle"]')).not.toBeNull();
  });

  it('shows the speech cloud with the bodyguard line in the same header row as the Ghost', async () => {
    const container = await renderFirstRun('welcome-cloud');
    const cloud = screen.getByText("Hi boss! I'm your agent's bodyguard.");
    expect(cloud.textContent).toBe("Hi boss! I'm your agent's bodyguard.");
    expect(cloud.textContent).toBe(text.setup.bubble);
    expect(cloud.classList.contains('home-ghost-bubble')).toBe(true);
    expect(container.querySelector('.welcome-ghost')?.parentElement).toBe(cloud.parentElement);
  });

  it('shows the wordmark with "or" in the accent color and the slogan below it', async () => {
    await renderFirstRun('welcome-wordmark');
    const wordmark = document.querySelector('.home-wordmark');
    expect(wordmark?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Trick or Trust');
    expect(wordmark?.querySelector('.home-wordmark-accent')?.textContent).toBe('or');
    const slogan = screen.getByText('Give your Kiro agent superpowers.');
    expect(slogan.classList.contains('home-slogan')).toBe(true);
  });

  it('shows "Create my key" as a full-width primary button with a decorative fingerprint icon', async () => {
    await renderFirstRun('welcome-button');
    const button = screen.getByRole('button', { name: labels.startSetup });
    expect(button.classList.contains('welcome-create')).toBe(true);
    expect(button.classList.contains('btn-primary')).toBe(true);
    const icon = button.querySelector('svg');
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(icon?.querySelectorAll('path').length).toBe(3);
  });

  it('leaves a demo card slot with a gap directly above the button', async () => {
    await renderFirstRun('welcome-slot');
    const slot = screen.getByTestId('welcome-demo-slot');
    expect(slot.nextElementSibling).toBe(screen.getByRole('button', { name: labels.startSetup }));
  });

  it('places the demo card slot after the slogan and before the button, so it can center between them', async () => {
    await renderFirstRun('welcome-slot-order');
    const slogan = screen.getByText('Give your Kiro agent superpowers.');
    const slot = screen.getByTestId('welcome-demo-slot');
    const button = screen.getByRole('button', { name: labels.startSetup });
    expect(slogan.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(slot.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows only "Your key never leaves this phone" when the browser cannot install the app', async () => {
    await renderFirstRun('welcome-note-plain');
    // The first part is always shown. Without install, the line has no "Install the app" part.
    const note = screen.getByTestId('welcome-note').textContent ?? '';
    expect(note).toContain('Your key never leaves this phone');
    expect(note).not.toContain(text.setup.installAction);
    expect(screen.queryByRole('button', { name: text.setup.installAction })).toBeNull();
  });

  it('adds a middle dot and "Install the app" in the accent color when the browser can install the app', async () => {
    await renderFirstRun('welcome-note-install');
    offerInstall();
    const action = await screen.findByRole('button', { name: 'Install the app' });
    expect(screen.getByTestId('welcome-note').textContent).toBe('Your key never leaves this phone \u00B7 Install the app');
    expect(action.classList.contains('welcome-install')).toBe(true);
  });

  it('calls the existing install prompt from the "Install the app" action', async () => {
    await renderFirstRun('welcome-note-call');
    const prompt = vi.fn(async () => undefined);
    offerInstall(prompt);
    fireEvent.click(await screen.findByRole('button', { name: 'Install the app' }));
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it('places the "How it feels" demo card inside the slot above the button, and hides it from assistive technology', async () => {
    await renderFirstRun('welcome-demo-card');
    const slot = screen.getByTestId('welcome-demo-slot');
    const card = slot.querySelector('.demo-card');
    expect(card).not.toBeNull();
    expect(card?.getAttribute('aria-hidden')).toBe('true');
    expect(card?.textContent).toContain('HOW IT FEELS');
    expect(slot.nextElementSibling).toBe(screen.getByRole('button', { name: labels.startSetup }));
  });

  it('does not render the large Install button on the first-run screen, even when the app can be installed', async () => {
    await renderFirstRun('welcome-no-large');
    offerInstall();
    await screen.findByRole('button', { name: 'Install the app' });
    expect(screen.queryByTestId('install-button')).toBeNull();
    expect(screen.queryByRole('button', { name: pwaUi.install })).toBeNull();
  });
});

describe('welcome view title and intro (wallet-ghost-polish 12.1)', () => {
  it('hides the intro line on the welcome view and keeps the title as the page heading for screen readers', async () => {
    await renderFirstRun('welcome-no-title');
    expect(screen.queryByText(text.setup.intro)).toBeNull();
    expect(screen.getByTestId('screen-onboarding').classList.contains('welcome-idle')).toBe(true);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(text.setup.title);
  });
});

/** Starts the setup and keeps it running: the passkey create call never returns, so the waiting look stays on screen. */
async function renderRunningSetup(label: string): Promise<HTMLElement> {
  window.location.hash = '';
  const rig = makeUiRig(true, label);
  const create = rig.double.create.bind(rig.double);
  const neverReleased = new Promise<void>(() => undefined);
  rig.double.create = async (opts) => {
    await neverReleased;
    return create(opts);
  };
  const { container } = render(<App services={rig.services} />);
  await screen.findByTestId('screen-onboarding');
  fireEvent.click(screen.getByRole('button', { name: labels.startSetup }));
  await screen.findByText(text.setup.registering);
  return container;
}

/** Runs the whole setup to its done step, where the Continue button and the notice are shown. */
async function renderDoneSetup(label: string): Promise<HTMLElement> {
  window.location.hash = '';
  const rig = makeUiRig(true, label);
  const { container } = render(<App services={rig.services} />);
  await screen.findByTestId('screen-onboarding');
  fireEvent.click(screen.getByRole('button', { name: labels.startSetup }));
  await screen.findByRole('button', { name: labels.continue });
  return container;
}

describe('setup waiting look (wallet-ghost-polish 12.3)', () => {
  it('shows the Ghost in its waiting look, with the orange aura and the "o" mouth', async () => {
    const container = await renderRunningSetup('setup-waiting-ghost');
    const ghost = container.querySelector('.welcome-ghost');
    expect(ghost?.classList.contains('ghost--waiting')).toBe(true);
    expect(ghost?.classList.contains('ghost--idle')).toBe(false);
    expect(ghost?.querySelector('[data-face="waiting"]')).not.toBeNull();
    expect(ghost?.querySelector('.ghost-aura')).not.toBeNull();
  });

  it('shows "Touch the sensor, boss." in the same speech cloud as the welcome view', async () => {
    const container = await renderRunningSetup('setup-waiting-bubble');
    const cloud = screen.getByText('Touch the sensor, boss.');
    expect(cloud.textContent).toBe(text.setup.bubbleWaiting);
    expect(cloud.classList.contains('home-ghost-bubble')).toBe(true);
    expect(container.querySelector('.welcome-ghost')?.parentElement).toBe(cloud.parentElement);
  });

  it('hides the demo card slot and the Create button without removing them from the page', async () => {
    const container = await renderRunningSetup('setup-waiting-hidden');
    const slot = screen.getByTestId('welcome-demo-slot');
    expect(slot.classList.contains('welcome-hidden')).toBe(true);
    expect(slot.querySelector('.demo-card')).not.toBeNull();
    const button = screen.getByRole('button', { name: new RegExp(labels.startSetup) });
    expect(button.classList.contains('welcome-hidden')).toBe(true);
    expect(button.classList.contains('welcome-create')).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector('.welcome-note')).not.toBeNull();
  });

  it('shows the status text centered under the slogan, with three pulsing dots that are hidden from assistive technology', async () => {
    const container = await renderRunningSetup('setup-waiting-status');
    const status = screen.getByRole('status');
    expect(status.textContent).toBe(text.setup.registering);
    expect(status.classList.contains('welcome-status')).toBe(true);
    expect(status.previousElementSibling?.classList.contains('home-slogan')).toBe(true);
    const dots = container.querySelector('.welcome-dots');
    expect(status.nextElementSibling).toBe(dots);
    expect(dots?.getAttribute('aria-hidden')).toBe('true');
    expect(dots?.querySelectorAll('.welcome-dot').length).toBe(3);
  });
});

describe('setup done look (wallet-ghost-polish 12.3)', () => {
  it('shows the Ghost in its approved look, with happy eyes and the green aura', async () => {
    const container = await renderDoneSetup('setup-done-ghost');
    const ghost = container.querySelector('.welcome-ghost');
    expect(ghost?.classList.contains('ghost--approved')).toBe(true);
    expect(ghost?.querySelector('[data-face="approved"]')).not.toBeNull();
  });

  it('shows "Key\'s safe. Let\'s get to work." in the speech cloud', async () => {
    const container = await renderDoneSetup('setup-done-bubble');
    const cloud = screen.getByText("Key's safe. Let's get to work.");
    expect(cloud.textContent).toBe("Key's safe. Let's get to work.");
    expect(cloud.classList.contains('home-ghost-bubble')).toBe(true);
    expect(container.querySelector('.welcome-ghost')?.parentElement).toBe(cloud.parentElement);
  });

  it('shows the done text centered under the slogan', async () => {
    await renderDoneSetup('setup-done-text');
    const status = screen.getByRole('status');
    expect(status.textContent).toBe(text.setup.done);
    expect(status.classList.contains('welcome-status')).toBe(true);
    expect(status.previousElementSibling?.classList.contains('home-slogan')).toBe(true);
  });

  it('keeps the Continue button, full width, and no demo card or Create button', async () => {
    const container = await renderDoneSetup('setup-done-continue');
    const button = screen.getByRole('button', { name: labels.continue });
    expect(button.classList.contains('welcome-continue')).toBe(true);
    expect(container.querySelector('.demo-card')).toBeNull();
    expect(screen.queryByRole('button', { name: labels.startSetup })).toBeNull();
  });
});
