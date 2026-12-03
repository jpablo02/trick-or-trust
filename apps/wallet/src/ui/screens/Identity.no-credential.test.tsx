import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ownerFingerprint, type Did } from '@trick-or-trust/seal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider } from '../../app-context.js';
import { makeUiRig, setUpOwner, type UiRig } from '../../testing/ui-rig.js';
import { labels, text } from '../messages.js';
import { Identity } from './Identity.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

const DAY = 86_400_000;
const ISSUER = 'https://registry.test';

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

beforeEach(() => {
  window.location.hash = '';
});

afterEach(cleanup);

describe('Identity: no person credential', () => {
  it('shows the no-credential line and a primary Scan the QR button under it when there is no person', async () => {
    const rig = await renderHome('no-credential-button', false);
    const owner = await rig.store.getOwner();
    const expected = await ownerFingerprint(owner?.did as Did);
    if (!expected.ok) throw new Error('the owner DID has no fingerprint');

    const line = screen.getByText(text.identity.noCredential);
    expect(line.tagName).toBe('P');
    const button = screen.getByRole('button', { name: labels.scanTheQr });
    expect(button.classList.contains('btn-primary')).toBe(true);
    expect(line.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
  });

  it('hides the no-credential line and the Scan the QR button when a person credential exists', async () => {
    await renderHome('no-credential-hidden', true);

    expect(screen.queryByText(text.identity.noCredential)).toBeNull();
    expect(screen.queryByRole('button', { name: labels.scanTheQr })).toBeNull();
  });

  it('opens the scan route when the Scan the QR button is pressed', async () => {
    await renderHome('no-credential-route', false);

    fireEvent.click(screen.getByRole('button', { name: labels.scanTheQr }));

    expect(window.location.hash).toBe('#/scan');
  });
});
