import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
  vi.restoreAllMocks();
  window.location.hash = '';
});

describe('scroll position on route changes', () => {
  it('scrolls the window to the top at once, without animation, when another screen opens', async () => {
    const rig = makeUiRig(true, 'app-scroll-route-change');
    await setUpOwner(rig);
    window.location.hash = '#/settings';
    render(<App services={rig.services} />);
    await screen.findByTestId('screen-settings');
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);

    fireEvent.click(screen.getByRole('button', { name: labels.nav.scan }));
    await screen.findByTestId('screen-scan');

    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' });
  });

  it('does not scroll when the first screen opens', async () => {
    const rig = makeUiRig(true, 'app-scroll-first-open');
    await setUpOwner(rig);
    window.location.hash = '#/settings';
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    render(<App services={rig.services} />);
    await screen.findByTestId('screen-settings');

    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('keeps the position when the same screen changes its own state', async () => {
    const rig = makeUiRig(true, 'app-scroll-state-change');
    await setUpOwner(rig);
    window.location.hash = '#/scan';
    const { container } = render(<App services={rig.services} />);
    await screen.findByTestId('screen-scan');
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);

    const field = container.querySelector('textarea');
    expect(field).not.toBeNull();
    fireEvent.change(field as HTMLTextAreaElement, { target: { value: 'not a link yet' } });

    expect(scrollTo).not.toHaveBeenCalled();
  });
});
