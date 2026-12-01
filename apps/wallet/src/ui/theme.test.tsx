import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Vitest runs with the package root (apps/wallet) as the working directory.
const css = readFileSync(join(process.cwd(), 'src', 'ui', 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function token(name: string): string {
  const m = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(css);
  if (m === null) throw new Error(`missing token --${name}`);
  return (m[1] as string).trim();
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (m === null) throw new Error(`not a #rrggbb color: ${hex}`);
  const n = parseInt(m[1] as string, 16);
  const lin = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (lin[0] as number) + 0.7152 * (lin[1] as number) + 0.0722 * (lin[2] as number);
}

function contrast(fg: string, bg: string): number {
  const a = luminance(token(fg));
  const b = luminance(token(bg));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe('theme contrast (Requirement 14.7)', () => {
  // [foreground, background] pairs used for body text.
  const body: Array<[string, string]> = [
    ['color-text', 'color-bg'],
    ['color-text', 'color-surface'],
    ['color-text', 'color-surface-raised'],
    ['color-text-muted', 'color-bg'],
    ['color-text-muted', 'color-surface'],
    ['color-on-pumpkin', 'color-pumpkin'],
    ['color-on-ghost', 'color-ghost'],
    ['color-warning-text', 'color-warning-bg'],
    ['color-error', 'color-bg'],
    ['color-error', 'color-surface'],
    ['color-slime', 'color-bg'],
    ['color-text', 'color-card'],
    ['color-text-muted', 'color-card'],
    ['color-accent', 'color-card'],
    ['color-on-accent', 'color-accent'],
    ['color-on-positive', 'color-positive'],
    ['color-positive', 'color-card'],
  ];
  it.each(body)('body text %s on %s is at least 4.5:1', (fg, bg) => {
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  // Large text (headings, 1.5rem) and non-text UI parts need 3:1.
  const large: Array<[string, string]> = [
    ['color-pumpkin', 'color-bg'],
    ['color-pumpkin', 'color-surface'],
    ['color-focus', 'color-bg'],
    ['color-ghost', 'color-surface'],
  ];
  it.each(large)('large text or UI part %s on %s is at least 3:1', (fg, bg) => {
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(3);
  });

  it('keeps headings at the large-text size (at least 24px)', () => {
    expect(token('font-size-large')).toBe('1.5rem');
  });
});

describe('theme target sizes and assets (Requirements 14.1, 14.2)', () => {
  it('sets the minimum touch target to at least 48px', () => {
    const px = Number.parseFloat(token('target-min'));
    expect(token('target-min')).toMatch(/px$/);
    expect(px).toBeGreaterThanOrEqual(48);
  });

  it('applies the minimum width and height to every interactive control', () => {
    const rule = /([^{}]+)\{([^}]*)\}/g;
    const found = [...css.matchAll(rule)].find(
      (m) => /(^|,)\s*button\s*(,|$)/.test(m[1] as string) && /min-height\s*:\s*var\(--target-min\)/.test(m[2] as string),
    );
    expect(found).toBeDefined();
    const selectors = (found?.[1] as string).split(',').map((s) => s.trim());
    for (const sel of ['button', '.btn', 'input', 'select', 'textarea', "[role='button']"]) {
      expect(selectors).toContain(sel);
    }
    expect(found?.[2]).toMatch(/min-width\s*:\s*var\(--target-min\)/);
  });

  it('prevents horizontal scrolling', () => {
    expect(css).toMatch(/overflow-x\s*:\s*hidden/);
  });

  it('uses no external assets, fonts or imports', () => {
    expect(css).not.toMatch(/@import|@font-face|url\(|https?:\/\//i);
  });
});

describe('video design tokens (Requirements 1.1 to 1.5)', () => {
  it.each([
    ['color-bg', '#17141c'],
    ['color-text', '#f4f1f8'],
    ['color-text-muted', '#b9b2c4'],
    ['color-card', '#241f2b'],
    ['color-accent', '#ff9a4d'],
    ['color-on-accent', '#24140a'],
    ['color-positive', '#7df29b'],
  ])('%s is %s', (name, value) => {
    expect(token(name).toLowerCase()).toBe(value);
  });

  it('sets card radius, button size and content width', () => {
    expect(token('radius-card')).toBe('22px');
    expect(token('button-height')).toBe('54px');
    expect(token('content-max-width')).toBe('480px');
  });

  it('defines the shared video classes', () => {
    for (const cls of ['.shell', '.card-v2', '.card-positive', '.card-dimmed', '.sheet', '.sheet-handle', '.sheet-backdrop', '.pill', '.pill-positive', '.pill-muted', '.tab-bar', '.tab', '.btn-video-primary', '.btn-video-secondary', '.figure-amount', '.mono', '.fingerprint-display']) {
      expect(css).toContain(cls + ' {');
    }
    expect(css).toMatch(/\[aria-pressed='true'\]/);
  });
});

describe('sheet frame CSS (Requirements 2.2, 2.13, 2.14)', () => {
  /** Bodies of every rule whose selector is exactly `selector`, including rules inside @supports. */
  function bodiesOf(selector: string): string {
    const rule = new RegExp(`(?:^|[{}])\\s*${selector}\\s*\\{([^}]*)\\}`, 'g');
    return [...css.matchAll(rule)].map((m) => m[1] as string).join('\n');
  }

  it('keeps max-height 90vh and overflow-y auto on .sheet', () => {
    const sheet = bodiesOf('\\.sheet');
    expect(sheet).toMatch(/max-height\s*:\s*90vh/);
    expect(sheet).toMatch(/overflow-y\s*:\s*auto/);
  });

  it('never sets overflow visible on .sheet', () => {
    expect(bodiesOf('\\.sheet')).not.toMatch(/overflow(-x|-y)?\s*:\s*visible/);
  });

  it('makes .sheet relative and moves the fixed positioning to .sheet-frame', () => {
    expect(bodiesOf('\\.sheet')).toMatch(/position\s*:\s*relative/);
    expect(bodiesOf('\\.sheet')).not.toMatch(/position\s*:\s*fixed/);
    const frame = bodiesOf('\\.sheet-frame');
    expect(frame).toMatch(/position\s*:\s*fixed/);
    expect(frame).toMatch(/bottom\s*:\s*0/);
  });

  it('runs the sheet-in bounce of about 0.55 s on the frame', () => {
    expect(bodiesOf('\\.sheet-frame')).toMatch(/animation\s*:\s*sheet-in\s+0?\.55s/);
    expect(css).toContain('@keyframes sheet-in');
  });

  it('positions the adornments at the top edge with no pointer events', () => {
    const adornments = bodiesOf('\\.sheet-adornments');
    expect(adornments).toMatch(/position\s*:\s*absolute/);
    expect(adornments).toMatch(/top\s*:\s*0/);
    expect(adornments).toMatch(/pointer-events\s*:\s*none/);
  });

  it('peeks the sheet Ghost centered over the top edge after the frame lands', () => {
    const peek = bodiesOf('\\.sheet-ghost');
    expect(peek).toMatch(/position\s*:\s*absolute/);
    expect(peek).toMatch(/left\s*:\s*50%/);
    expect(peek).toMatch(/transform\s*:\s*translateX\(-50%\)/);
    expect(peek).not.toMatch(/right\s*:/);
    expect(peek).not.toMatch(/ghost-float/);
    expect(peek).toMatch(/animation-delay\s*:\s*0?\.55s/);
    expect(peek).toMatch(/animation-fill-mode\s*:\s*backwards/);
  });

  it('keeps the centering in every peek keyframe so the entry does not jump sideways', () => {
    const keyframes = /@keyframes sheet-ghost-peek\s*\{([\s\S]*?)\n\}/.exec(css);
    expect(keyframes).not.toBeNull();
    expect((keyframes?.[1] ?? '').match(/translateX\(-50%\)/g)?.length).toBe(2);
  });

  it('places the Shield just left of the centered Ghost with an 8 px gap at the same edge', () => {
    const shield = bodiesOf('\\.sheet-shield');
    expect(shield).toMatch(/right\s*:\s*calc\(50%\s*\+\s*30px\s*\+\s*var\(--space-2\)\)/);
    expect(shield).not.toMatch(/left\s*:/);
    expect(shield).toMatch(/bottom\s*:\s*-8px/);
  });

  it('turns the frame and the peek animation off under reduced motion', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^@]*?\.sheet-frame[^@]*?animation:\s*none;/);
  });
});

describe('Lantern sweep CSS (wallet-ghost-polish 4.5)', () => {
  it('defines a one-time purpose sweep of about 1.4 s and its keyframes', () => {
    expect(css).toMatch(/\.purpose-sweep\s*\{[^}]*animation:\s*purpose-sweep\s+1\.4s[^;]*\s1\s+both;/);
    expect(css).toContain('@keyframes purpose-sweep');
  });

  it('turns the purpose sweep off under reduced motion', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.purpose-sweep\s*\{[^}]*animation:\s*none;/);
  });
});

describe('Identity fingerprint card color (wallet-ghost-polish 7.5)', () => {
  /** Bodies of the card's fingerprint rule. Green means approved only, so this rule must not use it. */
  function fingerprintCardBody(): string {
    const rule = /\.identity-fingerprint-card \.fingerprint-display\s*\{([^}]*)\}/g;
    return [...css.matchAll(rule)].map((m) => m[1] as string).join('\n');
  }

  it('does not color the Owner fingerprint with the positive or success color', () => {
    const body = fingerprintCardBody();
    expect(body).not.toBe('');
    expect(body).not.toMatch(/--color-positive|--color-on-positive|success/i);
  });

  it('colors the Owner fingerprint with the body text variable', () => {
    expect(fingerprintCardBody()).toMatch(/(?:^|;|\s)color\s*:\s*var\(--color-text\)\s*;/);
  });
});

describe('Home header layout (wallet-ghost-polish 9.1)', () => {
  /** Body of the rule whose selector is exactly `selector` (comments are already stripped from `css`). */
  function ruleBody(selector: string): string {
    const rule = new RegExp(`(?:^|[{}])\\s*${selector}\\s*\\{([^}]*)\\}`, 'g');
    return [...css.matchAll(rule)].map((m) => m[1] as string).join('\n');
  }

  it('gives the Home header top padding above zero, using a spacing token', () => {
    const header = ruleBody('\\.home-ghost');
    const m = /padding-top\s*:\s*var\(--(space-\d)\)/.exec(header);
    expect(m).not.toBeNull();
    expect(Number.parseFloat(token(m?.[1] as string))).toBeGreaterThan(0);
  });

  it('places the Ghost and the speech button in a centered flex row that can wrap', () => {
    const row = ruleBody('\\.home-ghost');
    expect(row).toMatch(/display\s*:\s*flex/);
    expect(row).toMatch(/flex-wrap\s*:\s*wrap/);
    expect(row).toMatch(/align-items\s*:\s*center/);
    expect(row).toMatch(/justify-content\s*:\s*center/);
    expect(row).toMatch(/gap\s*:\s*var\(--space-\d\)/);
    expect(css).toMatch(/\.home-ghost\s*>\s*\.ghost\s*\{[^}]*flex\s*:\s*0\s+0\s+auto/);
  });

  it('does not position the speech button absolutely, so it cannot cover the Ghost', () => {
    const bubble = ruleBody('\\.home-ghost-bubble');
    expect(bubble).not.toBe('');
    expect(bubble).not.toMatch(/position\s*:/);
    expect(bubble).not.toMatch(/(?:^|;|\s)(?:top|left|right|bottom)\s*:/);
  });
});

describe('tab bar look (wallet-ghost-polish 9.6)', () => {
  /** Body of every rule whose selector is exactly `selector` (a regex source string). Comments are already stripped from `css`. */
  function bodyOf(selector: string): string {
    const rule = new RegExp(`(?:^|[{}])\\s*${selector}\\s*\\{([^}]*)\\}`, 'g');
    return [...css.matchAll(rule)].map((m) => m[1] as string).join('\n');
  }

  it('gives the tab bar the card background, lighter than the page, with a 1 px top border', () => {
    const bar = bodyOf('\\.tab-bar');
    expect(bar).toMatch(/background\s*:\s*var\(--color-card\)/);
    const border = /border-top\s*:\s*1px solid var\(--(color-[\w-]+)\)/.exec(bar);
    expect(border).not.toBeNull();
    expect(token(border?.[1] as string)).toMatch(/^#[0-9a-f]{6}$/i);
    expect(luminance(token('color-card'))).toBeGreaterThan(luminance(token('color-bg')));
  });

  it('sets the accent color on the current tab and the accent pill behind its icon and label', () => {
    expect(bodyOf('\\.tab\\.active')).toMatch(/color\s*:\s*var\(--color-accent\)/);
    expect(bodyOf('\\.tab\\.active \\.tab-pill')).toMatch(/background\s*:\s*var\(--color-accent-soft\)/);
    const alpha = /rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/.exec(token('color-accent-soft'));
    expect(alpha).not.toBeNull();
    expect(Number(alpha?.[1])).toBeGreaterThan(0);
    expect(Number(alpha?.[1])).toBeLessThanOrEqual(0.3);
  });

  it('rounds the pill and paints no pill background on tabs that are not current', () => {
    const pill = bodyOf('\\.tab-pill');
    expect(pill).toMatch(/border-radius\s*:/);
    expect(pill).not.toMatch(/background/);
  });
});

describe('tab labels at 360 px (wallet-ghost-polish 9.6)', () => {
  /** Body of every rule whose selector is exactly `selector` (a regex source string). */
  function bodyOf(selector: string): string {
    const rule = new RegExp(`(?:^|[{}])\\s*${selector}\\s*\\{([^}]*)\\}`, 'g');
    return [...css.matchAll(rule)].map((m) => m[1] as string).join('\n');
  }

  it('lays each tab out as a flex column, so the icon sits above its label', () => {
    expect(bodyOf('\\.tab')).toMatch(/display\s*:\s*flex/);
    expect(bodyOf('\\.tab')).toMatch(/flex-direction\s*:\s*column/);
    expect(bodyOf('\\.tab-pill')).toMatch(/flex-direction\s*:\s*column/);
  });

  it('keeps each label from forcing the tab wider: min-width 0 and a font size of at most 0.8rem', () => {
    const label = bodyOf('\\.tab-label');
    expect(label).toMatch(/min-width\s*:\s*0\s*;/);
    expect(label).not.toMatch(/white-space\s*:\s*nowrap/);
    const size = Number(/font-size\s*:\s*([\d.]+)rem/.exec(label)?.[1]);
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThanOrEqual(0.8);
  });

  it('fits the icon, the gap, the label and the pill padding inside the 64 px tab bar', () => {
    const iconPx = Number(/height\s*:\s*(\d+)px/.exec(bodyOf('\\.tab-icon'))?.[1]);
    const label = bodyOf('\\.tab-label');
    const labelRem = Number(/font-size\s*:\s*([\d.]+)rem/.exec(label)?.[1]);
    const lineHeight = Number(/line-height\s*:\s*([\d.]+)/.exec(label)?.[1]);
    const pill = bodyOf('\\.tab-pill');
    const gapPx = Number.parseFloat(token(/gap\s*:\s*var\(--(space-\d)\)/.exec(pill)?.[1] as string));
    const padPx = Number.parseFloat(token(/padding\s*:\s*var\(--(space-\d)\)/.exec(pill)?.[1] as string));

    expect(iconPx).toBe(24);
    // The label size is in rem, and the root font size is the browser default of 16 px.
    const stack = iconPx + gapPx + labelRem * 16 * lineHeight + 2 * padPx;
    expect(stack).toBeLessThanOrEqual(Number.parseFloat(token('tab-bar-height')));
    expect(Number.parseFloat(token('target-min'))).toBeGreaterThanOrEqual(44);
  });
});
