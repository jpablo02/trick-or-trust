import { cleanup, render, screen, waitFor } from '@testing-library/react';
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
    expect(tabs.map((t) => t.textContent)).toEqual(['Identity', labels.nav.scan, 'Requests', 'Agents', 'Settings']);
    expect(container.querySelectorAll('nav.tab-bar button')).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Agents' }).getAttribute('aria-current')).toBe('page');
    expect(tabs.filter((t) => t.getAttribute('aria-current') === 'page')).toHaveLength(1);
  });
});
