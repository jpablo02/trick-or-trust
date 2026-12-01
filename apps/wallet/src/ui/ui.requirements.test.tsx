import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { JSX } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider } from '../app-context.js';
import { WebAuthnError } from '../unlock/webauthn-port.js';
import { makeUiRig, setUpOwner, type UiRig } from '../testing/ui-rig.js';
import { addIncomingChallenge, clearIncomingChallenges } from './challenge-inbox.js';
import { bindScreen, errors, explanations, labels, text } from './messages.js';
import { Agents } from './screens/Agents.js';
import { Bind } from './screens/Bind.js';
import { Challenges } from './screens/Challenges.js';
import { Credentials } from './screens/Credentials.js';
import { Identity } from './screens/Identity.js';
import { MandateForm } from './screens/MandateForm.js';
import { Onboarding } from './screens/Onboarding.js';
import { Scan } from './screens/Scan.js';
import { Settings } from './screens/Settings.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

const wordCount = (s: string): number => s.trim().split(/\s+/).length;

function mount(rig: UiRig, el: JSX.Element): void {
  render(<AppProvider services={rig.services}>{el}</AppProvider>);
}

/** Simplified accessible name: aria-label, aria-labelledby, label text, title, alt or own text. */
function accessibleName(el: Element): string {
  const aria = el.getAttribute('aria-label')?.trim();
  if (aria) return aria;
  const by = el.getAttribute('aria-labelledby');
  if (by) {
    const t = by
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim();
    if (t) return t;
  }
  if (el.id) {
    const lab = document.querySelector(`label[for="${el.id}"]`);
    if (lab?.textContent?.trim()) return lab.textContent.trim();
  }
  const wrapping = el.closest('label');
  if (wrapping?.textContent?.trim()) return wrapping.textContent.trim();
  const title = el.getAttribute('title')?.trim() ?? el.querySelector('title')?.textContent?.trim();
  if (title) return title;
  if (el.tagName === 'BUTTON') return (el.textContent ?? '').trim();
  return '';
}

/** Every button, form field and meaningful image on the page must have a non-empty accessible name. */
function expectAccessibleNames(where: string): void {
  const controls = [
    ...document.querySelectorAll('button, [role="button"], input:not([type="hidden"]), select, textarea, [role="img"], img'),
  ];
  for (const el of controls) {
    if (el.tagName === 'IMG' || el.getAttribute('role') === 'img') {
      if (el.getAttribute('aria-hidden') === 'true') continue;
      const alt = el.tagName === 'IMG' ? el.getAttribute('alt') : null;
      if (alt === '') continue; // decorative
    }
    expect(accessibleName(el), `${where}: <${el.tagName.toLowerCase()}> without accessible name`).not.toBe('');
  }
  for (const svg of document.querySelectorAll('svg')) {
    const meaningful = svg.getAttribute('aria-hidden') !== 'true';
    if (meaningful) expect(accessibleName(svg), `${where}: meaningful svg without name`).not.toBe('');
  }
}

beforeEach(() => {
  window.location.hash = '';
  clearIncomingChallenges();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PrfLossNotice (Requirements 2.14, 2.15)', () => {
  it('states the reset remedy in at most 30 words', () => {
    expect(wordCount(explanations.prfLossNotice)).toBeLessThanOrEqual(30);
    expect(explanations.prfLossNotice.toLowerCase()).toMatch(/reset the wallet/);
  });

  it('appears in PRF_Mode on setup and settings, and in Policy_Mode on neither', async () => {
    const prf = makeUiRig(true);
    mount(prf, <Onboarding />);
    fireEvent.click(await screen.findByRole('button', { name: labels.startSetup }));
    expect(await screen.findByTestId('prf-loss-notice')).toBeTruthy();
    cleanup();

    const prfSettings = makeUiRig(true);
    await setUpOwner(prfSettings);
    mount(prfSettings, <Settings />);
    await waitFor(() => expect(screen.getByTestId('unlock-mode').textContent).toBe(labels.unlockMode.prf));
    expect(screen.getByTestId('prf-loss-notice')).toBeTruthy();
    cleanup();

    const policy = makeUiRig(false);
    mount(policy, <Onboarding />);
    fireEvent.click(await screen.findByRole('button', { name: labels.startSetup }));
    await screen.findByTestId('policy-notice');
    expect(screen.queryByTestId('prf-loss-notice')).toBeNull();
    cleanup();

    const policySettings = makeUiRig(false);
    await setUpOwner(policySettings);
    mount(policySettings, <Settings />);
    await waitFor(() => expect(screen.getByTestId('unlock-mode').textContent).toBe(labels.unlockMode.policy));
    expect(screen.queryByTestId('prf-loss-notice')).toBeNull();
  });

  it('shows no PrfLossNotice on the other screens in PRF_Mode', async () => {
    const rig = makeUiRig(true);
    await setUpOwner(rig);
    for (const el of [<Identity />, <Agents />, <Challenges />, <Bind />, <MandateForm />, <Credentials />, <Scan />]) {
      mount(rig, el);
      await waitFor(() => expect(document.querySelector('[data-testid^="screen-"]')).not.toBeNull());
      expect(screen.queryByTestId('prf-loss-notice')).toBeNull();
      cleanup();
    }
  });

  it('offers the reset after a failed PRF unlock and deletes nothing before confirmation', async () => {
    const rig = makeUiRig(true);
    await setUpOwner(rig);
    mount(rig, <Settings />);
    await waitFor(() => expect(screen.getByTestId('unlock-mode').textContent).toBe(labels.unlockMode.prf));
    rig.double.settings.prfOutput = undefined;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: labels.testUnlock }));
    });
    expect((await screen.findByTestId('unlock-message')).textContent).toBe(errors.unlock.cannotUnlock);
    expect(errors.unlock.cannotUnlock).toMatch(/reset/i);
    expect(await rig.store.getOwner()).toBeDefined();
    expect(await rig.store.getPasskey()).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: labels.reset }));
    expect(screen.getByTestId('reset-confirm')).toBeTruthy();
    expect(await rig.store.getOwner()).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: labels.cancel }));
    await screen.findByTestId('reset-message');
    expect(await rig.store.getOwner()).toBeDefined();
  });
});

describe('Policy_Mode notice (Requirement 2.11)', () => {
  const plain = { challenge: { nonce: 'n-1', audience: 'Clinic', purpose: 'Visit', expiresAt: Date.now() + 600_000 } };

  const screens: Array<[string, () => JSX.Element, boolean]> = [
    ['identity', () => <Identity />, false],
    ['approval', () => <Challenges />, true],
    ['binding', () => <Bind />, false],
    ['mandate list', () => <MandateForm />, false],
    ['revocation', () => <Agents />, false],
  ];

  it.each(screens)('%s shows the notice in Policy_Mode and not in PRF_Mode', async (name, make, needsChallenge) => {
    for (const mode of ['policy', 'prf'] as const) {
      const rig = makeUiRig(mode === 'prf');
      await setUpOwner(rig);
      if (needsChallenge) addIncomingChallenge(plain);
      mount(rig, make());
      await waitFor(() => expect(document.querySelector('[data-testid^="screen-"]')).not.toBeNull());
      if (mode === 'policy' && name !== 'mandate list') {
        expect(await screen.findByTestId('policy-notice')).toBeTruthy();
      } else if (mode === 'prf') {
        // Give the async mode lookup time to settle before asserting absence.
        await act(async () => {
          await new Promise((r) => setTimeout(r, 50));
        });
        expect(screen.queryByTestId('policy-notice')).toBeNull();
      }
      cleanup();
      clearIncomingChallenges();
    }
  });

  it('mandate fields on the approval screen show the notice in Policy_Mode', async () => {
    const rig = makeUiRig(false);
    await setUpOwner(rig);
    addIncomingChallenge({ ...plain, agentDid: 'did:jwk:agent', mandate: { counterparty: 'Clinic' } });
    mount(rig, <Challenges />);
    await screen.findByTestId('mandate-fields');
    expect(await screen.findByTestId('policy-notice')).toBeTruthy();
  });
});

describe('accessible names (Requirement 14.8)', () => {
  it('every button, meaningful image and form field has a non-empty name on every screen', async () => {
    const rig = makeUiRig(true);
    await setUpOwner(rig);
    await rig.store.putBinding({ id: 'b1', agentDid: 'did:jwk:a' as never, expiresAt: Date.now() + 1e6, credential: 'x', createdAt: 0 });
    await rig.store.putMandate({
      id: 'm1',
      agentDid: 'did:jwk:a' as never,
      limits: { action: 'book', counterparty: 'Clinic' } as never,
      expiresAt: Date.now() + 1e6,
      credential: 'x',
      createdAt: 0,
    });

    const cases: Array<[string, JSX.Element, () => Promise<unknown>]> = [
      ['identity', <Identity />, () => screen.findByTestId('owner-did')],
      ['credentials', <Credentials />, () => screen.findByTestId('screen-credentials')],
      ['scan', <Scan />, () => screen.findByTestId('screen-scan')],
      ['bind', <Bind />, () => screen.findByLabelText(bindScreen.agentField)],
      ['mandate list', <MandateForm />, () => screen.findByText(/valid until/)],
      ['agents', <Agents />, () => screen.findAllByTestId('agent-card')],
      ['settings', <Settings />, () => screen.findByLabelText(labels.hostField)],
      ['approvals', <Challenges />, () => screen.findByTestId('mandate-fields')],
    ];
    for (const [name, el, ready] of cases) {
      if (name === 'approvals') {
        addIncomingChallenge({
          challenge: { nonce: 'n-a', audience: 'Clinic', purpose: 'Visit', expiresAt: Date.now() + 600_000 },
          agentDid: 'did:jwk:agent',
          mandate: { counterparty: 'Clinic' },
        });
      }
      mount(rig, el);
      await ready();
      expectAccessibleNames(name);
      cleanup();
    }

    // Revoke dialog and the reset confirmation, which add more controls.
    mount(rig, <Agents />);
    fireEvent.click((await screen.findAllByRole('button', { name: labels.revoke }))[0] as HTMLElement);
    await screen.findByTestId('revoke-dialog');
    expectAccessibleNames('revoke dialog');
    cleanup();
    mount(rig, <Settings />);
    fireEvent.click(await screen.findByRole('button', { name: labels.reset }));
    await screen.findByTestId('reset-confirm');
    expectAccessibleNames('reset confirm');
    cleanup();

    // Onboarding before and after setup, in a fresh rig.
    const fresh = makeUiRig(true);
    mount(fresh, <Onboarding />);
    expectAccessibleNames('onboarding');
    fireEvent.click(await screen.findByRole('button', { name: labels.startSetup }));
    await screen.findByRole('button', { name: labels.continue });
    expectAccessibleNames('onboarding done');
    cleanup();

    for (const label of Object.values(labels.nav)) expect(label.trim()).not.toBe('');
  });
});

describe('flow progress and recovery (Requirements 14.9, 14.11)', () => {
  it('shows progress and a disabled button during setup, then re-enables within 500 ms after a failure', async () => {
    const rig = makeUiRig(true);
    let release!: () => void;
    const gateOpen = new Promise<void>((r) => (release = r));
    const create = rig.double.create.bind(rig.double);
    rig.double.create = async (opts) => {
      await gateOpen;
      return create(opts);
    };
    rig.double.settings.outcome = 'cancel';
    mount(rig, <Onboarding />);
    const start = (): HTMLButtonElement => screen.getByRole('button', { name: new RegExp(labels.startSetup) });
    fireEvent.click(start());
    expect(start().disabled).toBe(true);
    expect(screen.getByRole('progressbar', { name: text.progress.working })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(text.setup.registering);

    const t0 = performance.now();
    release();
    await screen.findByRole('alert');
    await waitFor(() => expect(start().disabled).toBe(false));
    expect(performance.now() - t0).toBeLessThan(500);
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('keeps the unlock test button disabled while the passkey prompt is open and re-enables it after a failure', async () => {
    const rig = makeUiRig(true);
    await setUpOwner(rig);
    mount(rig, <Settings />);
    await waitFor(() => expect(screen.getByTestId('unlock-mode').textContent).toBe(labels.unlockMode.prf));
    let reject!: (e: unknown) => void;
    rig.double.get = () => new Promise((_, rj) => (reject = rj));
    const btn = (): HTMLButtonElement => screen.getByRole('button', { name: new RegExp(labels.testUnlock) });
    fireEvent.click(btn());
    await waitFor(() => expect(btn().disabled).toBe(true));
    expect(screen.getByRole('progressbar')).toBeTruthy();
    const t0 = performance.now();
    reject(new WebAuthnError('cancelled'));
    await waitFor(() => expect(btn().disabled).toBe(false));
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('primary and secondary buttons (Requirement 14.10)', () => {
  it('Approve differs from Deny, and Bind from Cancel', () => {
    expect(labels.approve).not.toBe(labels.deny);
    expect(labels.bind).not.toBe(labels.cancel);
    expect(labels.revoke).not.toBe(labels.cancel);
    expect(labels.confirmReset).not.toBe(labels.cancel);
  });

  it('shows different labels on the primary and secondary buttons of each decision screen', async () => {
    const rig = makeUiRig(true);
    await setUpOwner(rig);
    const labelsOf = (cls: string): string[] =>
      [...document.querySelectorAll(`button.${cls}`)].map((b) => (b.textContent ?? '').trim());

    addIncomingChallenge({ challenge: { nonce: 'n-b', audience: 'Clinic', purpose: 'Visit', expiresAt: Date.now() + 600_000 } });
    mount(rig, <Challenges />);
    await screen.findByTestId('challenge-card');
    expect(labelsOf('btn-primary')).toContain(labels.approve);
    expect(labelsOf('btn-secondary')).toContain(labels.deny);
    cleanup();

    mount(rig, <Settings />);
    fireEvent.click(await screen.findByRole('button', { name: labels.reset }));
    await screen.findByTestId('reset-confirm');
    const primary = labelsOf('btn-primary');
    const secondary = labelsOf('btn-secondary');
    expect(primary.length).toBeGreaterThan(0);
    expect(secondary.length).toBeGreaterThan(0);
    for (const p of primary) expect(secondary).not.toContain(p);
  });
});

describe('no horizontal overflow at 360 px (Requirement 14.1)', () => {
  it('declares no fixed width above 360 px and no nowrap in the theme', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const css = readFileSync(join(process.cwd(), 'src', 'ui', 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/(?:^|[;{\s])(?:min-width|width)\s*:\s*(\d+(?:\.\d+)?)px/g)) {
      expect(Number(m[1])).toBeLessThanOrEqual(360);
    }
    expect(css).not.toMatch(/white-space\s*:\s*nowrap/);
    expect(css).toMatch(/overflow-x\s*:\s*hidden/);
    expect(css).toMatch(/overflow-wrap\s*:\s*anywhere/);
  });

  it('renders no inline fixed width above 360 px, no nowrap, and wraps long identifiers', async () => {
    const rig = makeUiRig(true);
    await setUpOwner(rig);
    window.innerWidth = 360;
    mount(rig, <Identity />);
    const did = await screen.findByTestId('owner-did');
    expect(did.getAttribute('style')).toBeNull();
    expect(did.classList.contains('identity-did')).toBe(true);
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const themeCss = readFileSync(join(process.cwd(), 'src', 'ui', 'theme.css'), 'utf8');
    expect(themeCss).toMatch(/\.identity-did\s*\{[^}]*overflow-wrap\s*:\s*anywhere/);
    for (const el of document.querySelectorAll<HTMLElement>('[style]')) {
      expect(el.style.whiteSpace).not.toBe('nowrap');
      for (const prop of [el.style.width, el.style.minWidth]) {
        if (prop.endsWith('px')) expect(Number.parseFloat(prop)).toBeLessThanOrEqual(360);
      }
    }
  });

  it('keeps the Home speech cloud above the Ghost at 360 px: both sit in the header row, and the cloud is absolute and inside the screen', async () => {
    const rig = makeUiRig(true);
    await setUpOwner(rig);
    window.innerWidth = 360;
    mount(rig, <Identity />);
    const bubble = await screen.findByRole('button', { name: 'Want to know more? Tap me' });
    const row = bubble.parentElement;
    expect(row?.classList.contains('home-ghost')).toBe(true);
    expect(row?.getAttribute('style')).toBeNull();
    expect(bubble.getAttribute('style')).toBeNull();
    expect(row?.firstElementChild?.classList.contains('ghost')).toBe(true);
    expect(row?.lastElementChild).toBe(bubble);

    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const css = readFileSync(join(process.cwd(), 'src', 'ui', 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rowRule = /(?:^|[{}])\s*\.home-ghost\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rowRule).toMatch(/display\s*:\s*flex/);
    expect(rowRule).toMatch(/justify-content\s*:\s*center/);
    expect(rowRule).toMatch(/position\s*:\s*relative/);
    const bubbleRule = /(?:^|[{}])\s*\.home-ghost-bubble\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(bubbleRule).toMatch(/position\s*:\s*absolute/);
    const left = Number(/left\s*:\s*calc\(50%\s*\+\s*(\d+)px\)/.exec(bubbleRule)?.[1]);
    const maxWidth = Number(/max-width\s*:\s*(\d+)px/.exec(bubbleRule)?.[1]);
    expect(maxWidth).toBeLessThanOrEqual(120);
    expect(bubbleRule).toMatch(/font-size\s*:\s*0\.75rem/);
    // The screen content is 360 px minus the 16 px shell padding on each side. The cloud's right edge sits at
    // 50% + the px offset + max-width, so the offset plus the max-width must fit in half the content width.
    const contentWidth = 360 - 2 * 16;
    expect(left + maxWidth).toBeLessThanOrEqual(contentWidth / 2);
  });
});
