import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { makeUiRig, setUpOwner } from './testing/ui-rig.js';
import { labels } from './ui/messages.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

afterEach(() => {
  cleanup();
  window.location.hash = '';
});

describe('tab bar', () => {
  it('renders exactly five tabs in order, the current one marked aria-current="page"', async () => {
    const rig = makeUiRig(true);
    await setUpOwner(rig);
    window.location.hash = '#/agents';
    const { container } = render(<App services={rig.services} />);

    await waitFor(() => expect(container.querySelector('nav.tab-bar')).not.toBeNull());
    const tabs = [...container.querySelectorAll('nav.tab-bar > button.tab')];
    expect(tabs.map((t) => t.textContent)).toEqual(['Home', labels.nav.scan, 'Requests', 'Agents', 'Settings']);
    expect(container.querySelectorAll('nav.tab-bar button')).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Agents' }).getAttribute('aria-current')).toBe('page');
    expect(tabs.filter((t) => t.getAttribute('aria-current') === 'page')).toHaveLength(1);
  });

  it('marks the Home tab as current on the What I do page, and no other tab (wallet-ghost-polish 9.5)', async () => {
    const rig = makeUiRig(true, 'app-explain-current-tab');
    await setUpOwner(rig);
    window.location.hash = '#/explain';
    const { container } = render(<App services={rig.services} />);

    await screen.findByTestId('screen-explain');
    const tabs = [...container.querySelectorAll('nav.tab-bar > button.tab')];
    expect(tabs.map((t) => t.textContent)).toEqual(['Home', labels.nav.scan, 'Requests', 'Agents', 'Settings']);

    const home = screen.getByRole('button', { name: 'Home' });
    expect(home.getAttribute('aria-current')).toBe('page');
    expect(home.classList.contains('active')).toBe(true);
    expect(tabs.filter((t) => t.getAttribute('aria-current') === 'page')).toHaveLength(1);
    for (const tab of tabs.slice(1)) {
      expect(tab.getAttribute('aria-current')).toBeNull();
      expect(tab.classList.contains('active')).toBe(false);
    }
  });

  it('labels the first tab Home and opens the Home screen from it (wallet-ghost-polish 8.1)', async () => {
    const rig = makeUiRig(true);
    await setUpOwner(rig);
    window.location.hash = '#/settings';
    const { container } = render(<App services={rig.services} />);

    await waitFor(() => expect(container.querySelector('nav.tab-bar')).not.toBeNull());
    const home = screen.getByRole('button', { name: 'Home' });
    expect(home.textContent).toBe('Home');
    fireEvent.click(home);
    expect(window.location.hash).toBe('#/identity');
    expect(await screen.findByTestId('screen-identity')).toBeTruthy();
  });
});

describe('tab bar icons (wallet-ghost-polish 9.6)', () => {
  async function renderTabsOn(hash: string, id: string): Promise<HTMLElement> {
    const rig = makeUiRig(true, id);
    await setUpOwner(rig);
    window.location.hash = hash;
    const { container } = render(<App services={rig.services} />);
    await waitFor(() => expect(container.querySelector('nav.tab-bar')).not.toBeNull());
    return container.querySelector<HTMLElement>('nav.tab-bar') as HTMLElement;
  }

  it('renders an aria-hidden svg before the label in every tab', async () => {
    const bar = await renderTabsOn('#/agents', 'app-tab-icons');
    const tabs = [...bar.querySelectorAll('button.tab')];
    expect(tabs).toHaveLength(5);
    for (const tab of tabs) {
      const svg = tab.querySelector('svg');
      const label = tab.querySelector('.tab-label');
      expect(svg?.getAttribute('aria-hidden')).toBe('true');
      expect(label).not.toBeNull();
      expect(svg?.compareDocumentPosition(label as Element) ?? 0).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(tab.querySelector('.tab-pill')?.contains(svg)).toBe(true);
    }
  });

  it('keeps the tab name as the label text, so the accessible name is unchanged', async () => {
    await renderTabsOn('#/identity', 'app-tab-icons-name');
    expect(screen.getByRole('button', { name: 'Home' }).textContent).toBe('Home');
    expect(screen.getByRole('button', { name: labels.nav.scan }).textContent).toBe(labels.nav.scan);
    expect(screen.getByRole('button', { name: 'Requests' }).textContent).toBe('Requests');
    expect(screen.getByRole('button', { name: 'Agents' }).textContent).toBe('Agents');
    expect(screen.getByRole('button', { name: 'Settings' }).textContent).toBe('Settings');
  });

  it('marks only the current tab with the active class, aria-current="page" and the pill', async () => {
    const bar = await renderTabsOn('#/agents', 'app-tab-icons-active');
    const tabs = [...bar.querySelectorAll('button.tab')];
    const agents = screen.getByRole('button', { name: 'Agents' });
    expect(agents.classList.contains('active')).toBe(true);
    expect(agents.getAttribute('aria-current')).toBe('page');
    expect(agents.querySelector('.tab-pill')).not.toBeNull();
    for (const tab of tabs.filter((t) => t !== agents)) {
      expect(tab.classList.contains('active')).toBe(false);
      expect(tab.getAttribute('aria-current')).toBeNull();
    }
  });

  it('puts no style attribute on any tab element', async () => {
    const bar = await renderTabsOn('#/scan', 'app-tab-icons-no-style');
    expect(bar.getAttribute('style')).toBeNull();
    const elements = [...bar.querySelectorAll('*')];
    expect(elements.length).toBeGreaterThan(5);
    for (const el of elements) expect(el.getAttribute('style')).toBeNull();
  });
});

describe('large Install button (wallet-ghost-polish 8.4)', () => {
  afterEach(() => {
    // Clears the install prompt the test offered, so the next test starts without one.
    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
  });

  it('is not rendered on Home, where the install strip replaces it, and renders on other screens', async () => {
    const rig = makeUiRig(true, 'app-install');
    await setUpOwner(rig);
    window.location.hash = '#/identity';
    render(<App services={rig.services} />);
    await screen.findByTestId('screen-identity');

    const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void> };
    Object.assign(event, { prompt: async () => undefined });
    act(() => {
      window.dispatchEvent(event);
    });

    expect(await screen.findByTestId('home-install-strip')).toBeTruthy();
    expect(screen.queryByTestId('install-button')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: labels.nav.settings }));
    expect(window.location.hash).toBe('#/settings');
    expect(await screen.findByTestId('install-button')).toBeTruthy();
  });
});

describe('Home round trip (wallet-ghost-polish 8.6)', () => {
  it('opens What I do from the Home bubble, and the back link returns to Home', async () => {
    const rig = makeUiRig(true, 'app-home-round-trip');
    await setUpOwner(rig);
    window.location.hash = '#/identity';
    render(<App services={rig.services} />);
    await screen.findByTestId('screen-identity');

    fireEvent.click(await screen.findByRole('button', { name: 'Want to know more? Tap me' }));
    expect(await screen.findByTestId('screen-explain')).toBeTruthy();
    expect(window.location.hash).toBe('#/explain');
    expect(screen.queryByTestId('screen-identity')).toBeNull();

    fireEvent.click(screen.getByRole('link', { name: '\u2190 Home' }));
    expect(await screen.findByTestId('screen-identity')).toBeTruthy();
    expect(window.location.hash).toBe('#/identity');
    expect(screen.queryByTestId('screen-explain')).toBeNull();
  });
});
