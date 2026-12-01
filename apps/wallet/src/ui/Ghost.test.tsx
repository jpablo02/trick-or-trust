import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Ghost, type GhostState, SealStamp, Shield } from './Ghost.js';

const STATES: readonly GhostState[] = ['idle', 'waiting', 'approved', 'denied', 'expired'];

// Vitest runs with the package root (apps/wallet) as the working directory.
const themeCss = readFileSync(join(process.cwd(), 'src', 'ui', 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** jsdom has no matchMedia, so tests add and remove it through this optional view of window. */
const matchMediaHost = window as unknown as { matchMedia?: (query: string) => { matches: boolean } };

afterEach(() => {
  cleanup();
  delete matchMediaHost.matchMedia;
  vi.restoreAllMocks();
});

/** Stubs the Ghost's svg size so pointer offsets map 1 to 1 onto the 96-unit grid. */
function stubSvgBox(svg: Element): void {
  vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 96,
    bottom: 96,
    width: 96,
    height: 96,
    toJSON: () => ({}),
  } as DOMRect);
}

describe('Ghost states (Requirements 1.3, 1.4)', () => {
  it.each(STATES)('%s renders its class and its face', (state) => {
    const { container } = render(<Ghost state={state} />);
    const root = container.querySelector('.ghost');
    expect(root?.classList.contains(`ghost--${state}`)).toBe(true);
    const faces = container.querySelectorAll('[data-face]');
    expect(faces).toHaveLength(1);
    expect(faces[0]?.getAttribute('data-face')).toBe(state);
    expect(container.querySelector('.ghost-art')).not.toBeNull();
  });

  it.each(['idle', 'waiting', 'approved', 'denied'] as const)('%s shows an aura', (state) => {
    const { container } = render(<Ghost state={state} />);
    expect(container.querySelector('.ghost-aura')).not.toBeNull();
  });

  it('expired has no aura and no eyes to follow', () => {
    const { container } = render(<Ghost state="expired" />);
    expect(container.querySelector('.ghost-aura')).toBeNull();
    expect(container.querySelector('.ghost-eyes')).toBeNull();
    expect(container.querySelector('.ghost--expired')).not.toBeNull();
  });

  it('adds the small class for the approval sheet size', () => {
    const { container } = render(<Ghost state="waiting" size="small" />);
    expect(container.querySelector('.ghost')?.classList.contains('ghost--small')).toBe(true);
  });

  it('is decorative: aria-hidden on the root and no role', () => {
    const { container } = render(<Ghost state="idle" />);
    const root = container.querySelector('.ghost');
    expect(root?.getAttribute('aria-hidden')).toBe('true');
    expect(root?.hasAttribute('role')).toBe(false);
  });

  it.each(STATES)('%s references no external resource', (state) => {
    const { container } = render(<Ghost state={state} />);
    expect(container.innerHTML).not.toMatch(/https?:|<image|href=/i);
  });

  it('gives each instance its own gradient ids that the fills reference', () => {
    const { container } = render(
      <>
        <Ghost state="idle" />
        <Ghost state="waiting" />
      </>,
    );
    const gradients = [...container.querySelectorAll('linearGradient, radialGradient')];
    const ids = gradients.map((g) => g.id);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
    const fills = [...container.querySelectorAll('[fill^="url(#"]')].map((el) => el.getAttribute('fill') ?? '');
    expect(fills.length).toBeGreaterThan(0);
    for (const fill of fills) {
      const id = /^url\(#([^)]+)\)$/.exec(fill)?.[1] ?? '';
      expect(ids).toContain(id);
    }
  });
});

describe('Ghost eye follow (Requirement 1.5)', () => {
  it('moves the eyes group with the pointer, at most 3.2 units', () => {
    const { container } = render(<Ghost state="idle" />);
    stubSvgBox(container.querySelector('svg.ghost-art') as SVGSVGElement);
    const eyes = container.querySelector('.ghost-eyes > g') as SVGGElement;
    expect(eyes.getAttribute('transform')).toBe('translate(0 0)');

    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 48 + 30, clientY: 48 }));
    });
    expect(eyes.getAttribute('transform')).toBe('translate(3.2 0)');

    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 48, clientY: 48 + 1 }));
    });
    expect(eyes.getAttribute('transform')).toBe('translate(0 1)');
  });

  it('follows a touch move as well', () => {
    const { container } = render(<Ghost state="denied" />);
    stubSvgBox(container.querySelector('svg.ghost-art') as SVGSVGElement);
    const eyes = container.querySelector('.ghost-eyes > g') as SVGGElement;
    const touch = new Event('touchmove');
    Object.defineProperty(touch, 'touches', {
      value: { item: (i: number) => (i === 0 ? { clientX: 48, clientY: 48 - 2 } : null) },
    });
    act(() => {
      window.dispatchEvent(touch);
    });
    expect(eyes.getAttribute('transform')).toBe('translate(0 -2)');
  });

  it('adds no listeners and does not move the eyes when reduced motion is requested', () => {
    matchMediaHost.matchMedia = vi.fn().mockReturnValue({ matches: true });
    const { container } = render(<Ghost state="idle" />);
    stubSvgBox(container.querySelector('svg.ghost-art') as SVGSVGElement);
    const eyes = container.querySelector('.ghost-eyes > g') as SVGGElement;

    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 90, clientY: 48 }));
    });
    expect(eyes.getAttribute('transform')).toBe('translate(0 0)');
  });
});

describe('SealStamp and Shield (Requirements 2.6, 2.8)', () => {
  it('SealStamp shows the fingerprint and is decorative', () => {
    const { container } = render(<SealStamp fingerprint="AB12-CD34" />);
    expect(container.textContent).toContain('AB12-CD34');
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.innerHTML).not.toMatch(/https?:|<image|href=/i);
  });

  it('Shield is decorative and references no external resource', () => {
    const { container } = render(<Shield />);
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.innerHTML).not.toMatch(/https?:|<image|href=/i);
  });
});

describe('theme.css Ghost motion (Requirements 1.4, 1.6, 4.1)', () => {
  it('has a reduced-motion block that sets animation none for the Ghost classes', () => {
    expect(themeCss).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^@]*?\.ghost[^@]*?animation:\s*none;/);
  });

  it('defines the float, blink, hop, shake and aura keyframes', () => {
    for (const name of ['ghost-float', 'ghost-blink', 'ghost-hop', 'ghost-shake', 'ghost-aura-pulse']) {
      expect(themeCss).toContain(`@keyframes ${name}`);
    }
  });

  it('dims the expired Ghost to 55% opacity', () => {
    expect(themeCss).toMatch(/\.ghost--expired\s*\{[^}]*opacity:\s*0\.55/);
  });
});
