import { cleanup, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { printOffer, PRE_AUTHORIZED_GRANT, type CredentialOffer } from '../../flows/offer.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import { generateTestKey } from '../../testing/keys.js';
import { clearPendingOffer, setPendingOffer } from '../pending-offer.js';
import { labels, text } from '../messages.js';
import { OfferReview } from './OfferReview.js';

const REGISTRY = 'https://registry.example';
const OTHER_ISSUER = 'https://other-issuer.example';
const NOW = Date.UTC(2026, 5, 1);

/** Offer from `issuer`, in the printed form the Wallet reads from a QR code or a link. */
function offerFrom(issuer: string): string {
  const offer: CredentialOffer = {
    credential_issuer: issuer,
    credential_configuration_ids: ['PersonCredential'],
    grants: { [PRE_AUTHORIZED_GRANT]: { 'pre-authorized_code': 'code-123' } },
  };
  return printOffer(offer);
}

/** Services with the Registry at REGISTRY, and `hosts` in the allowed-hosts list. No network is used. */
async function makeServices(hosts: readonly string[]): Promise<AppServices> {
  const store = new MemoryKeyStore();
  await store.setHosts([...hosts]);
  const key = await generateTestKey();
  const config = loadWalletConfig({ VITE_REGISTRY_ORIGIN: REGISTRY, VITE_REGISTRY_DID: key.did });
  return {
    store,
    ledger: {} as AppServices['ledger'],
    gate: {} as AppServices['gate'],
    port: {} as AppServices['port'],
    clock: () => NOW,
    fetch: (() => Promise.reject(new Error('no network expected'))) as typeof fetch,
    config,
    refreshHosts: async () => undefined,
  };
}

/** Renders the offer screen with a pending offer from `issuer` and waits until the ready state shows. */
async function renderReady(issuer: string, hosts: readonly string[] = []): Promise<void> {
  setPendingOffer(offerFrom(issuer));
  render(
    <AppProvider services={await makeServices(hosts)}>
      <OfferReview />
    </AppProvider>,
  );
  await screen.findByTestId('offer-issuer');
}

/** The declarations of the rule for one class selector, or '' when the stylesheet has no such rule. */
const css = readFileSync(join(process.cwd(), 'src', 'ui', 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
};

beforeEach(() => {
  clearPendingOffer();
  window.location.hash = '';
});

afterEach(cleanup);

describe('OfferReview: ready state', () => {
  it('shows the Ghost speech bubble with the ready line', async () => {
    await renderReady(REGISTRY);

    expect(screen.getByText(text.offer.readyBubble)).toBeTruthy();
  });

  it('shows the intro in the muted color, above the issuer card', async () => {
    await renderReady(REGISTRY);

    const intro = screen.getByText(text.offer.intro);
    expect(intro.textContent).toBe('It proves you are a real person, so shops can trust your agent.');
    expect(intro.classList.contains('offer-intro')).toBe(true);
    expect(rule('.offer-intro')).toMatch(/color\s*:\s*var\(--color-text-muted\)/);
    const card = screen.getByRole('heading', { name: text.offer.cardTitle }).closest('.card-v2');
    expect(card).not.toBeNull();
    expect(intro.compareDocumentPosition(card as Element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
  });

  it('puts the issuer origin, exactly as loaded, in the monospace element with the offer-issuer test id', async () => {
    await renderReady(REGISTRY);

    const origin = screen.getByTestId('offer-issuer');
    expect(origin.textContent).toBe(REGISTRY);
    expect(origin.tagName).toBe('CODE');
    expect(origin.classList.contains('offer-origin')).toBe(true);
    expect(rule('.offer-origin')).toMatch(/font-family\s*:\s*var\(--font-mono-video\)/);
  });

  it('names the Registry and shows the claim when the offer comes from the configured Registry', async () => {
    await renderReady(REGISTRY);

    expect(screen.getByText(text.offer.from)).toBeTruthy();
    expect(screen.getByText(text.offer.registryName)).toBeTruthy();
    expect(screen.getByText(text.offer.itSays)).toBeTruthy();
    expect(screen.getByText(text.offer.claimName)).toBeTruthy();
    expect(screen.getByTestId('offer-issuer').closest('.offer-card')).not.toBeNull();
  });

  it('shows only the origin for another allowed issuer, with no Registry name and no claim', async () => {
    await renderReady(OTHER_ISSUER, [OTHER_ISSUER]);

    expect(screen.getByTestId('offer-issuer').textContent).toBe(OTHER_ISSUER);
    expect(screen.queryByText(text.offer.registryName)).toBeNull();
    expect(screen.queryByText(text.offer.itSays)).toBeNull();
    expect(screen.queryByText(text.offer.claimName)).toBeNull();
  });

  it('labels the get-credential button, full width, with a decorative fingerprint icon', async () => {
    await renderReady(REGISTRY);

    const button = screen.getByRole('button', { name: labels.getCredential });
    expect(button.classList.contains('btn-primary')).toBe(true);
    expect(button.classList.contains('card-button')).toBe(true);
    expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(rule('.card-button')).toMatch(/width\s*:\s*100%/);
  });

  it('shows the fingerprint hint in a centered muted 14 px line directly under the button', async () => {
    await renderReady(REGISTRY);

    const button = screen.getByRole('button', { name: labels.getCredential });
    const hint = screen.getByText(text.offer.fingerprintHint);
    expect(hint.tagName).toBe('P');
    expect(hint.classList.contains('offer-hint')).toBe(true);
    expect(button.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
    const hintRule = rule('.offer-hint');
    expect(hintRule).toMatch(/text-align\s*:\s*center/);
    expect(hintRule).toMatch(/font-size\s*:\s*0\.875rem/);
    expect(hintRule).toMatch(/color\s*:\s*var\(--color-text-muted\)/);
  });

  it('keeps the order: bubble, intro, issuer card, button, hint', async () => {
    await renderReady(REGISTRY);

    const bubble = screen.getByText(text.offer.readyBubble);
    const intro = screen.getByText(text.offer.intro);
    const origin = screen.getByTestId('offer-issuer');
    const button = screen.getByRole('button', { name: labels.getCredential });
    const hint = screen.getByText(text.offer.fingerprintHint);
    const inOrder = [bubble, intro, origin, button, hint];
    for (let i = 1; i < inOrder.length; i += 1) {
      const earlier = inOrder[i - 1] as Element;
      const later = inOrder[i] as Element;
      expect(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
    }
  });
});
