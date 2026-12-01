import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeUiRig } from '../../testing/ui-rig.js';
import { text } from '../messages.js';
import { Explain } from './Explain.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

const plain = (copy: string): string => copy.split('**').join('');

const STEPS = [
  { title: text.explain.step1Title, body: text.explain.step1Body },
  { title: text.explain.step2Title, body: text.explain.step2Body },
  { title: text.explain.step3Title, body: text.explain.step3Body },
];

const CARDS = [
  { title: text.explain.card1Title, body: text.explain.card1Body },
  { title: text.explain.card2Title, body: text.explain.card2Body },
  { title: text.explain.card3Title, body: text.explain.card3Body },
  { title: text.explain.card4Title, body: text.explain.card4Body },
  { title: text.explain.card5Title, body: text.explain.card5Body },
];

/** The card section that holds the heading with this title. */
function cardFor(title: string): HTMLElement {
  const section = screen.getByRole('heading', { level: 2, name: title }).closest('section');
  if (section === null) throw new Error(`no card section for ${title}`);
  return section;
}

beforeEach(() => {
  window.location.hash = '';
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('What I do page (wallet-ghost-polish 8.5)', () => {
  it('shows a back link "← Home" that navigates to the identity route', () => {
    render(<Explain />);

    const back = screen.getByRole('link', { name: /Home/ });
    expect(back.textContent).toBe('\u2190 Home');
    expect(back.getAttribute('href')).toBe('#/identity');

    fireEvent.click(back);
    expect(window.location.hash).toBe('#/identity');
  });

  it('shows the header with an idle Ghost at normal size, the title and the intro line', () => {
    const { container } = render(<Explain />);

    expect(screen.getByRole('heading', { level: 1, name: 'Superpowers for your Kiro agent' })).toBeTruthy();
    expect(screen.getByText('An identity, x402 payments and your fingerprint on every risky move.')).toBeTruthy();
    expect(container.querySelector('.ghost.ghost--idle')).not.toBeNull();
    expect(container.querySelector('.ghost--small')).toBeNull();
  });

  it('puts the Ghost, the title and the subtitle in one centered header block', () => {
    const { container } = render(<Explain />);

    const header = container.querySelector('header.explain-header');
    expect(header).not.toBeNull();
    expect(header?.querySelector('.ghost.ghost--idle')).not.toBeNull();
    expect(header?.querySelector('h1.explain-title')?.textContent).toBe('Superpowers for your Kiro agent');
    expect(header?.querySelector('p.explain-intro')?.textContent).toBe(
      'An identity, x402 payments and your fingerprint on every risky move.',
    );
  });

  it('shows How it works with three numbered steps in order', () => {
    render(<Explain />);

    expect(screen.getByRole('heading', { level: 2, name: text.explain.howTitle })).toBeTruthy();
    const items = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(items).toHaveLength(STEPS.length);
    items.forEach((item, index) => {
      expect(item.querySelector('.explain-step-number')?.textContent).toBe(String(index + 1));
      expect(item.querySelector('.explain-step-title')?.textContent).toBe(STEPS[index]?.title);
      expect(item.querySelector('.explain-step-body')?.textContent).toBe(STEPS[index]?.body);
    });
  });

  it('shows the five cards in order, each with an icon, its title and one paragraph', () => {
    render(<Explain />);

    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual([text.explain.howTitle, ...CARDS.map((c) => c.title)]);

    for (const card of CARDS) {
      const section = cardFor(card.title);
      expect(section.querySelector('svg.explain-icon')).not.toBeNull();
      expect(section.querySelector('.explain-card-body')?.textContent).toBe(plain(card.body));
    }
  });

  it('shows the emphasis words in bold: git push, x402 and you', () => {
    render(<Explain />);

    expect(within(cardFor(text.explain.card1Title)).getByText('git push').tagName).toBe('STRONG');
    expect(within(cardFor(text.explain.card2Title)).getByText('x402').tagName).toBe('STRONG');
    expect(within(cardFor(text.explain.card3Title)).getByText('you').tagName).toBe('STRONG');
  });

  it('shows the footer note', () => {
    render(<Explain />);

    expect(screen.getByText('Demo uses test USDC on Base Sepolia.')).toBeTruthy();
  });

  it('reads no store and makes no network call', () => {
    const rig = makeUiRig(false, 'explain-static');
    const store = rig.store as unknown as Record<string, (...args: unknown[]) => unknown>;
    const names = new Set([
      ...Object.getOwnPropertyNames(rig.store),
      ...Object.getOwnPropertyNames(Object.getPrototypeOf(rig.store) as object),
    ]);
    const spies: MockInstance[] = [];
    for (const name of names) {
      if (name === 'constructor' || typeof store[name] !== 'function') continue;
      spies.push(vi.spyOn(store, name));
    }
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    expect(spies.length).toBeGreaterThan(0);

    render(<Explain />);

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('What I do page: layout at 360 px (stylesheet check, wallet-ghost-polish 9.5)', () => {
  // jsdom does not lay out boxes, so these checks read the rules that theme.css gives the classes.
  // Vitest runs with the package root (apps/wallet) as the working directory.
  const css = readFileSync(join(process.cwd(), 'src', 'ui', 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  /** The declarations of the rule for one class selector, or '' when the stylesheet has no such rule. */
  const rule = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[{}])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  };

  /** The pixel value of a custom property declared in :root, for example --space-4: 16px. */
  const tokenPx = (name: string): number => Number(new RegExp(`${name}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`).exec(rule(':root'))?.[1]);

  it('centers the header column: the Ghost, the title and the subtitle stack in the middle', () => {
    const header = rule('.explain-header');
    expect(header).toMatch(/display\s*:\s*flex/);
    expect(header).toMatch(/flex-direction\s*:\s*column/);
    expect(header).toMatch(/align-items\s*:\s*center/);
    expect(header).toMatch(/text-align\s*:\s*center/);
  });

  it('pads the page bottom above the tab bar height, so the footer note is not hidden', () => {
    const padding = /padding-bottom\s*:\s*calc\(\s*var\((--[\w-]+)\)\s*\+\s*var\((--[\w-]+)\)\s*\)/.exec(rule('.explain-page'));
    expect(padding).not.toBeNull();
    const bottomPx = tokenPx(padding?.[1] ?? '') + tokenPx(padding?.[2] ?? '');

    // The tab bar has a minimum height from the same token, so the padding is compared with a real bar height.
    expect(rule('.tab-bar')).toMatch(/min-height\s*:\s*var\(--tab-bar-height\)/);
    expect(tokenPx('--tab-bar-height')).toBeGreaterThan(0);
    expect(bottomPx).toBeGreaterThan(tokenPx('--tab-bar-height'));
  });

  it('fits the 96 px Ghost and the card text inside 360 px on both sides', () => {
    // 360 px viewport minus the shell side padding and the card side padding, on both sides.
    expect(rule('.shell')).toMatch(/padding\s*:\s*var\(--space-4\)\s+var\(--space-4\)/);
    expect(rule('.card-v2')).toMatch(/padding\s*:\s*var\(--space-4\)/);
    const contentPx = 360 - 2 * tokenPx('--space-4') - 2 * tokenPx('--space-4');

    const ghostPx = Number(/width\s*:\s*(\d+)px/.exec(rule('.ghost'))?.[1]);
    expect(ghostPx).toBe(96);
    expect(ghostPx).toBeLessThanOrEqual(contentPx);

    // Each card: a 40 px icon column, the gap, and the text column for the body.
    const card = rule('.explain-card');
    expect(card).toMatch(/grid-template-columns\s*:\s*40px\s+1fr/);
    expect(card).toMatch(/column-gap\s*:\s*var\(--space-3\)/);
    const textPx = contentPx - 40 - tokenPx('--space-3');
    expect(textPx).toBeGreaterThan(0);
  });
});
