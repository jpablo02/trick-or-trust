import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ownerFingerprint, type Did } from '@trick-or-trust/seal';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider } from '../../app-context.js';
import { makeUiRig, setUpOwner, type UiRig } from '../../testing/ui-rig.js';
import { errors, labels, text } from '../messages.js';
import { Identity } from './Identity.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

const DAY = 86_400_000;
const ISSUER = 'https://registry.test';

type PromptEvent = Event & { prompt: () => Promise<void> };

/** Gives the Wallet an Owner and renders Home. A person credential is stored when `withPerson` is true. */
async function renderHome(label: string, withPerson: boolean): Promise<UiRig> {
  const rig = makeUiRig(true, label);
  await setUpOwner(rig);
  if (withPerson) {
    await rig.store.replacePerson(ISSUER, {
      id: 'person-1',
      issuer: ISSUER,
      name: 'Ada',
      expiresAt: Date.now() + DAY,
      token: 'token',
    });
  }
  render(
    <AppProvider services={rig.services}>
      <Identity />
    </AppProvider>,
  );
  await screen.findByTestId('owner-fingerprint');
  return rig;
}

/** Dispatches the browser's `beforeinstallprompt` with a spied `prompt()`, as Chromium does. */
function offerInstall(): ReturnType<typeof vi.fn> {
  const event = new Event('beforeinstallprompt', { cancelable: true }) as PromptEvent;
  const prompt = vi.fn(async () => undefined);
  Object.assign(event, { prompt });
  act(() => {
    window.dispatchEvent(event);
  });
  return prompt;
}

/** The browser reports the app as installed. The shared install state is cleared for the next test. */
function reportInstalled(): void {
  act(() => {
    window.dispatchEvent(new Event('appinstalled'));
  });
}

beforeEach(() => {
  window.location.hash = '';
});

afterEach(() => {
  cleanup();
  reportInstalled();
});

describe('Identity: Owner row', () => {
  it('shows the full Owner fingerprint and the Person credential pill when the credential is ready', async () => {
    const rig = await renderHome('owner-row-ready', true);
    const owner = await rig.store.getOwner();
    const expected = await ownerFingerprint(owner?.did as Did);
    if (!expected.ok) throw new Error('the owner DID has no fingerprint');

    const value = screen.getByTestId('owner-fingerprint');
    expect(value.textContent).toBe(expected.value);
    const row = value.closest('.identity-fingerprint-card') as HTMLElement;
    expect(row.textContent).toContain(text.home.ownerLabel);

    const pill = screen.getByTestId('owner-credential-pill');
    expect(row.contains(pill)).toBe(true);
    expect(pill.textContent).toContain('✓');
    expect(pill.textContent).toContain(text.home.credentialPill);
    expect(screen.queryByText(text.identity.noCredential)).toBeNull();
  });

  it('shows no pill, and the no-credential line, when there is no person credential', async () => {
    await renderHome('owner-row-missing', false);

    expect(screen.queryByTestId('owner-credential-pill')).toBeNull();
    expect(screen.getByText(text.identity.noCredential)).toBeTruthy();
  });

  it('keeps the collapsed Technical details below the Owner row', async () => {
    await renderHome('owner-row-order', true);

    const value = screen.getByTestId('owner-fingerprint');
    const details = screen.getByTestId('identity-technical-details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(value.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
  });
});

describe('Identity: install strip', () => {
  it('shows the strip only while the browser can install the Wallet', async () => {
    await renderHome('strip-visibility', true);
    expect(screen.queryByTestId('home-install-strip')).toBeNull();

    offerInstall();
    expect(await screen.findByTestId('home-install-strip')).toBeTruthy();
    expect(screen.getByText(text.home.installStrip)).toBeTruthy();

    reportInstalled();
    expect(screen.queryByTestId('home-install-strip')).toBeNull();
  });

  it('calls the install prompt when its Install action is pressed, then hides the strip', async () => {
    await renderHome('strip-install', true);
    const prompt = offerInstall();

    fireEvent.click(await screen.findByRole('button', { name: text.home.installAction }));

    expect(prompt).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('home-install-strip')).toBeNull();
  });
});
describe('Identity: Owner row and Technical details layout (wallet-ghost-polish 9.3)', () => {
  it('puts the label and the Person credential pill on one top line, in a flex row', async () => {
    await renderHome('owner-row-top', true);

    const top = screen.getByTestId('owner-row-top');
    expect(screen.getByText(text.home.ownerLabel).parentElement).toBe(top);
    expect(screen.getByTestId('owner-credential-pill').parentElement).toBe(top);
    expect(top.contains(screen.getByTestId('owner-fingerprint'))).toBe(false);
  });

  it('keeps the label alone on the top line when there is no credential pill', async () => {
    await renderHome('owner-row-top-missing', false);

    const top = screen.getByTestId('owner-row-top');
    expect(screen.getByText(text.home.ownerLabel).parentElement).toBe(top);
    expect(screen.queryByTestId('owner-credential-pill')).toBeNull();
  });

  it('puts the full fingerprint in its own element, below the top line, as one piece', async () => {
    await renderHome('owner-row-fingerprint-line', true);

    const value = screen.getByTestId('owner-fingerprint');
    const top = screen.getByTestId('owner-row-top');
    expect(value.tagName).toBe('CODE');
    expect(value.parentElement?.classList.contains('identity-fingerprint-card')).toBe(true);
    expect(top.compareDocumentPosition(value) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
    expect(value.textContent).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
  });

  it('shows the DID in a muted box and puts a full-width secondary Copy button under it', async () => {
    await renderHome('owner-row-did-box', true);

    const did = screen.getByTestId('owner-did');
    const copy = screen.getByRole('button', { name: labels.copy });
    expect(did.classList.contains('identity-did')).toBe(true);
    expect(copy.classList.contains('btn-secondary')).toBe(true);
    expect(copy.classList.contains('identity-copy')).toBe(true);
    expect(did.compareDocumentPosition(copy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
  });

  it('shows the copy failure under the Copy button', async () => {
    await renderHome('owner-row-copy-status', true);
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    try {
      const copy = screen.getByRole('button', { name: labels.copy });
      fireEvent.click(copy);

      const status = await screen.findByText(errors.identity.copyFailed);
      expect(copy.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
    } finally {
      if (original === undefined) Reflect.deleteProperty(navigator, 'clipboard');
      else Object.defineProperty(navigator, 'clipboard', original);
    }
  });
});

describe('Identity Owner row and Technical details: layout at 360 px (stylesheet check)', () => {
  // jsdom does not lay out boxes, so these checks read the rules that theme.css gives the classes.
  // Vitest runs with the package root (apps/wallet) as the working directory.
  const css = readFileSync(join(process.cwd(), 'src', 'ui', 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  /** The declarations of the rule for one class selector, or '' when the stylesheet has no such rule. */
  const rule = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[{}])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  };

  /** The font size in rem that a rule declares. */
  const remOf = (declarations: string): number => Number(/font-size\s*:\s*([\d.]+)rem/.exec(declarations)?.[1]);

  /** The fingerprint is XXXX-XXXX-XXXX-XXXX: 16 hex digits and 3 hyphens. */
  const FINGERPRINT_CHARS = 19;
  /** Advance width of a monospace glyph, in em. */
  const MONO_ADVANCE_EM = 0.6;

  it('lays the top line out as one flex row with the label and pill spread apart', () => {
    const top = rule('.owner-row-top');
    expect(top).toMatch(/display\s*:\s*flex/);
    expect(top).toMatch(/align-items\s*:\s*center/);
    expect(top).toMatch(/justify-content\s*:\s*space-between/);
    expect(top).toMatch(/min-width\s*:\s*0/);
    expect(rule('.identity-fingerprint-label')).toMatch(/min-width\s*:\s*0/);
  });

  it('fits the full fingerprint on one line at 360 px, without wrapping inside a group', () => {
    const value = rule('.identity-fingerprint-card .fingerprint-display');
    expect(value).toMatch(/display\s*:\s*block/);
    expect(value).toMatch(/overflow-wrap\s*:\s*normal/);
    expect(value).not.toMatch(/anywhere|break-word|break-all/);

    // 360 px viewport minus the shell side padding and the card side padding, on both sides.
    expect(rule('.shell')).toMatch(/padding\s*:\s*var\(--space-4\)\s+var\(--space-4\)/);
    expect(rule('.card-v2')).toMatch(/padding\s*:\s*var\(--space-4\)/);
    const contentPx = 360 - 2 * 16 - 2 * 16;
    const fingerprintPx = FINGERPRINT_CHARS * MONO_ADVANCE_EM * remOf(value) * 16;
    expect(fingerprintPx).toBeLessThanOrEqual(contentPx);
  });

  it('wraps the DID anywhere in a small muted box on a card-like surface', () => {
    const did = rule('.identity-did');
    expect(did).toMatch(/overflow-wrap\s*:\s*anywhere/);
    expect(did).not.toMatch(/white-space/);
    expect(did).toMatch(/color\s*:\s*var\(--color-text-muted\)/);
    expect(did).toMatch(/background\s*:\s*var\(--color-surface\)/);
    expect(remOf(did)).toBeLessThanOrEqual(0.85);
  });

  it('sets the DID box in the monospace font', () => {
    expect(rule('.identity-did')).toMatch(/font-family\s*:\s*var\(--font-mono-video\)/);
  });

  it('makes the Copy button full width', () => {
    expect(rule('.identity-copy')).toMatch(/width\s*:\s*100%/);
  });
});
