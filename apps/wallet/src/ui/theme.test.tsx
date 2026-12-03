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

  it('leaves room above the approval sheet for the Ghost and a three-line bubble, and the top safe area', () => {
    const sheet = bodiesOf('\\.sheet--ghost');
    expect(sheet).toMatch(/--sheet-ghost-room\s*:\s*calc\(env\(safe-area-inset-top,\s*0px\)\s*\+\s*60px\s*\+\s*8px\s*\+\s*3\s*\*\s*1\.35\s*\*\s*0\.9rem\s*\+\s*2\s*\*\s*var\(--space-2\)\s*\+\s*2px\)/);
    expect(sheet).toMatch(/max-height\s*:\s*calc\(100vh\s*-\s*var\(--sheet-ghost-room\)\)/);
    expect(sheet).toMatch(/max-height\s*:\s*calc\(100dvh\s*-\s*var\(--sheet-ghost-room\)\)/);
    // The room counts three lines at the bubble's own line height and font size.
    const bubble = bodiesOf('\\.ghost-bubble');
    expect(bubble).toMatch(/font-size\s*:\s*0\.9rem/);
    expect(bubble).toMatch(/line-height\s*:\s*1\.35/);
    // Other sheets keep the 90vh limit from .sheet.
    expect(bodiesOf('\\.sheet')).toMatch(/max-height\s*:\s*90vh/);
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

  it('gives the Home header top padding above zero, at the 20 px of the Home spacing numbers', () => {
    const header = ruleBody('\\.home-ghost');
    expect(header).toMatch(/padding-top\s*:\s*20px\s*;/);
  });

  it('centers the Ghost in the Home header and makes the header the positioning context for the speech cloud', () => {
    const row = ruleBody('\\.home-ghost');
    expect(row).toMatch(/display\s*:\s*flex/);
    expect(row).toMatch(/align-items\s*:\s*center/);
    expect(row).toMatch(/justify-content\s*:\s*center/);
    expect(row).toMatch(/position\s*:\s*relative/);
    expect(css).toMatch(/\.home-ghost\s*>\s*\.ghost\s*\{[^}]*flex\s*:\s*0\s+0\s+auto/);
  });

  it('places the speech cloud absolutely above and to the right of the Ghost, clear of its body, at 12 px and at most 120 px wide', () => {
    const bubble = ruleBody('\\.home-ghost-bubble');
    expect(bubble).toMatch(/position\s*:\s*absolute/);
    expect(bubble).toMatch(/(?:^|;|\s)top\s*:\s*0\s*;/);
    // The Ghost body reaches 34 px right of its center (ghost.svg x 82 of 96), so the cloud starts further right.
    const left = Number(/left\s*:\s*calc\(50%\s*\+\s*(\d+)px\)/.exec(bubble)?.[1]);
    expect(left).toBeGreaterThanOrEqual(34);
    const maxWidth = Number(/max-width\s*:\s*(\d+)px/.exec(bubble)?.[1]);
    expect(maxWidth).toBeGreaterThan(0);
    expect(maxWidth).toBeLessThanOrEqual(120);
    expect(bubble).toMatch(/font-size\s*:\s*0\.75rem\s*;/);
    expect(bubble).not.toMatch(/white-space\s*:\s*nowrap/);
  });

  it('gives the speech cloud a small tail under its bottom edge, turned to point down at the Ghost', () => {
    const tail = ruleBody('\\.home-ghost-bubble::after');
    expect(tail).toMatch(/content\s*:/);
    expect(tail).toMatch(/position\s*:\s*absolute/);
    expect(tail).toMatch(/top\s*:\s*100%/);
    expect(tail).toMatch(/transform\s*:\s*rotate\(/);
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

describe('global form, pill, long-text and button rules at 360 px (wallet-ghost-polish 10.2)', () => {
  /** Declarations of every rule whose selector list includes `selector` exactly, such as `.field` or `.pill`. */
  function declsOf(selector: string): string {
    const rule = /([^{}]+)\{([^}]*)\}/g;
    return [...css.matchAll(rule)]
      .filter((m) => (m[1] as string).split(',').map((s) => s.trim()).includes(selector))
      .map((m) => m[2] as string)
      .join('\n');
  }

  it('lays each form field out as a column, so the label sits above its input', () => {
    const field = declsOf('.field');
    expect(field).toMatch(/display\s*:\s*flex\s*;/);
    expect(field).toMatch(/flex-direction\s*:\s*column\s*;/);
    expect(field).toMatch(/gap\s*:\s*var\(--space-\d\)\s*;/);
    // The width of a 360 px phone minus the shell and card padding on both sides is 296 px, so a column fits.
    expect(declsOf('.sheet .field')).toMatch(/flex-direction\s*:\s*column/);
  });

  it.each(['.pill', '.tab-pill', '.home-tile-tag', '.owner-row-pill'])(
    'keeps the %s pill from shrinking in a row, so its text does not wrap',
    (selector) => {
      expect(declsOf(selector)).toMatch(/(?:^|;|\s)flex\s*:\s*none\s*;/);
      expect(declsOf(selector)).not.toMatch(/white-space\s*:\s*nowrap/);
    },
  );

  it('makes a card button span the full card width', () => {
    expect(declsOf('.card-button')).toMatch(/(?:^|;|\s)width\s*:\s*100%\s*;/);
  });

  it('stacks a card action column with one button gap token between the buttons', () => {
    const actions = declsOf('.agent-actions');
    expect(actions).toMatch(/flex-direction\s*:\s*column/);
    expect(actions).toMatch(/gap\s*:\s*var\(--gap-button\)\s*;/);
    expect(token('gap-button')).toBe('var(--space-2)');
  });

  it('spaces every card list with one gap token, defined once', () => {
    expect(css.match(/--gap-card\s*:/g)).toHaveLength(1);
    expect(token('gap-card')).toBe('var(--space-3)');
    for (const selector of ['.agent-list', '.connect-stack']) {
      expect(declsOf(selector)).toMatch(/(?:^|;|\s)gap\s*:\s*var\(--gap-card\)\s*;/);
    }
  });
});

describe('fingerprint layout (a fingerprint never splits at its hyphen)', () => {
  /** Body of every rule whose selector is exactly `selector` (a regex source string). Comments are already stripped. */
  function bodyOf(selector: string): string {
    const rule = new RegExp(`(?:^|[{}])\\s*${selector}\\s*\\{([^}]*)\\}`, 'g');
    return [...css.matchAll(rule)].map((m) => m[1] as string).join('\n');
  }
  it('shows a fingerprint as an inline box as wide as its text, so the text before it wraps instead', () => {
    const body = bodyOf('\\.fingerprint');
    expect(body).toMatch(/display\s*:\s*inline-block\s*;/);
    expect(body).toMatch(/width\s*:\s*max-content\s*;/);
    expect(body).toMatch(/overflow-wrap\s*:\s*normal\s*;/);
  });
});

describe('Scan screen layout at 360 px (wallet-ghost-polish 10.3)', () => {
  /** Body of every rule whose selector is exactly `selector` (a regex source string). Comments are already stripped. */
  function bodyOf(selector: string): string {
    const rule = new RegExp(`(?:^|[{}])\\s*${selector}\\s*\\{([^}]*)\\}`, 'g');
    return [...css.matchAll(rule)].map((m) => m[1] as string).join('\n');
  }

  it('stacks the parts under the viewfinder with the standard card gap', () => {
    const stack = bodyOf('\\.scan-stack');
    expect(stack).toMatch(/display\s*:\s*flex\s*;/);
    expect(stack).toMatch(/flex-direction\s*:\s*column\s*;/);
    expect(stack).toMatch(/gap\s*:\s*var\(--gap-card\)\s*;/);
  });
  it('centers the idle Ghost as a full-width block above the title', () => {
    const block = bodyOf('\\.scan-ghost');
    expect(block).toMatch(/display\s*:\s*flex\s*;/);
    expect(block).toMatch(/justify-content\s*:\s*center\s*;/);
    expect(block).toMatch(/width\s*:\s*100%\s*;/);
    expect(bodyOf('\\.scan-ghost\\s*>\\s*\\.ghost')).toMatch(/flex\s*:\s*0\s+0\s+auto\s*;/);
  });

  it('keeps the Ghost at its fixed 96 px width', () => {
    expect(bodyOf('\\.ghost')).toMatch(/width\s*:\s*96px\s*;/);
  });

  it('makes the Open button span the full width of its card', () => {
    expect(bodyOf('\\.card-button')).toMatch(/width\s*:\s*100%\s*;/);
    expect(bodyOf('\\.card-v2')).toMatch(/flex-direction\s*:\s*column\s*;/);
  });
});

describe('Requests screen cards at 360 px (wallet-ghost-polish 10.4)', () => {
  /** Declarations of every rule whose selector list includes `selector` exactly, such as `.card-button`. */
  function declsOf(selector: string): string {
    const rule = /([^{}]+)\{([^}]*)\}/g;
    return [...css.matchAll(rule)]
      .filter((m) => (m[1] as string).split(',').map((s) => s.trim()).includes(selector))
      .map((m) => m[2] as string)
      .join('\n');
  }

  it('makes every card action button span the card width, so each is 100% wide at 360 px', () => {
    expect(declsOf('.card-button')).toMatch(/(?:^|;|\s)width\s*:\s*100%\s*;/);
  });

  it('stacks the Requests card actions in one column with the button gap between them', () => {
    const actions = declsOf('.request-card .actions');
    expect(actions).toMatch(/flex-direction\s*:\s*column\s*;/);
    expect(actions).toMatch(/gap\s*:\s*var\(--gap-button\)\s*;/);
  });
});

describe('Agents screen layout at 360 px (wallet-ghost-polish 10.5)', () => {
  /** Declarations of every rule whose selector list includes `selector` exactly, such as `.card-button`. */
  function declsOf(selector: string): string {
    const rule = /([^{}]+)\{([^}]*)\}/g;
    return [...css.matchAll(rule)]
      .filter((m) => (m[1] as string).split(',').map((s) => s.trim()).includes(selector))
      .map((m) => m[2] as string)
      .join('\n');
  }

  /** The font size of the rules for `selector`, in rem. NaN when the rules set none. */
  function remOf(selector: string): number {
    return Number(/font-size\s*:\s*([\d.]+)rem/.exec(declsOf(selector))?.[1]);
  }

  it('makes a card button span the full card width, so it is 100% wide at 360 px', () => {
    expect(declsOf('.card-button')).toMatch(/(?:^|;|\s)width\s*:\s*100%\s*;/);
  });

  it('sets the shop origin font smaller than the card title font', () => {
    const origin = remOf('.agent-origin');
    const title = remOf('.agent-title');
    expect(origin).toBeGreaterThan(0);
    expect(title).toBeGreaterThan(0);
    expect(origin).toBeLessThan(title);
  });

  it('sets the shop origin in the muted text color', () => {
    expect(declsOf('.agent-origin')).toMatch(/color\s*:\s*var\(--color-text-muted\)\s*;/);
  });

  it('puts one section gap between "Connect an agent" and the first card', () => {
    expect(token('gap-section')).toBe('var(--space-4)');
    expect(declsOf('.agent-list')).toMatch(/margin-top\s*:\s*var\(--gap-section\)\s*;/);
  });

  it('keeps the taken-back list tighter: a card gap above it and a small gap between its parts', () => {
    const list = declsOf('.taken-back-list');
    expect(list).toMatch(/margin-top\s*:\s*var\(--gap-card\)\s*;/);
    expect(list).toMatch(/gap\s*:\s*var\(--space-1\)\s*;/);
  });
});

describe('Settings screen layout at 360 px (wallet-ghost-polish 10.6)', () => {
  /** Declarations of every rule whose selector list includes `selector` exactly, such as `.host-row`. */
  function declsOf(selector: string): string {
    const rule = /([^{}]+)\{([^}]*)\}/g;
    return [...css.matchAll(rule)]
      .filter((m) => (m[1] as string).split(',').map((s) => s.trim()).includes(selector))
      .map((m) => m[2] as string)
      .join('\n');
  }

  it('stacks the Security and Allowed hosts cards in one column with the card gap token', () => {
    expect(declsOf('.settings-stack')).toMatch(/flex-direction\s*:\s*column\s*;/);
    expect(declsOf('.settings-stack')).toMatch(/gap\s*:\s*var\(--gap-card\)\s*;/);
  });

  it('lays each host row out as a flex row with space-between, so Remove sits on the right at 360 px', () => {
    const row = declsOf('.host-row');
    expect(row).toMatch(/display\s*:\s*flex\s*;/);
    expect(row).toMatch(/justify-content\s*:\s*space-between\s*;/);
  });

  it('keeps the Remove action a small text action: it is not 100% wide and does not shrink', () => {
    const remove = declsOf('.host-remove');
    expect(remove).not.toMatch(/(?:^|;|\s)width\s*:\s*100%/);
    expect(remove).toMatch(/flex\s*:\s*none\s*;/);
    expect(remove).toMatch(/background\s*:\s*none\s*;/);
  });
});

describe('Agents buttons and Technical details label at 360 px (wallet-ghost-polish 11.1)', () => {
  /** Declarations of every rule whose selector list includes `selector` exactly, such as `.list-actions`. */
  function declsOf(selector: string): string {
    const rule = /([^{}]+)\{([^}]*)\}/g;
    return [...css.matchAll(rule)]
      .filter((m) => (m[1] as string).split(',').map((s) => s.trim()).includes(selector))
      .map((m) => m[2] as string)
      .join('\n');
  }

  /** The font size of the rules for `selector`, in rem. NaN when the rules set none. */
  function remOf(selector: string): number {
    return Number(/font-size\s*:\s*([\d.]+)rem/.exec(declsOf(selector))?.[1]);
  }

  it('stacks the two list buttons in one column with the button gap token between them', () => {
    const actions = declsOf('.list-actions');
    expect(actions).toMatch(/display\s*:\s*flex\s*;/);
    expect(actions).toMatch(/flex-direction\s*:\s*column\s*;/);
    expect(actions).toMatch(/gap\s*:\s*var\(--gap-button\)\s*;/);
    expect(declsOf('.card-button')).toMatch(/(?:^|;|\s)width\s*:\s*100%\s*;/);
  });

  it('sets the Revocation list label smaller than the card title, in the muted text color', () => {
    const label = remOf('.muted-label');
    const title = remOf('.agent-title');
    expect(label).toBeGreaterThan(0);
    expect(title).toBeGreaterThan(0);
    expect(label).toBeLessThan(title);
    expect(declsOf('.muted-label')).toMatch(/color\s*:\s*var\(--color-text-muted\)\s*;/);
  });
});

describe('Reset the Wallet danger outline at 360 px (wallet-ghost-polish 11.2)', () => {
  /** Declarations of every rule whose selector list includes `selector` exactly, such as `.button-danger-outline`. */
  function declsOf(selector: string): string {
    const rule = /([^{}]+)\{([^}]*)\}/g;
    return [...css.matchAll(rule)]
      .filter((m) => (m[1] as string).split(',').map((s) => s.trim()).includes(selector))
      .map((m) => m[2] as string)
      .join('\n');
  }

  it('gives the danger outline class a red border and red text, on a transparent background', () => {
    const danger = declsOf('.button-danger-outline');
    expect(danger).toMatch(/border\s*:\s*2px solid var\(--color-error\)\s*;/);
    expect(danger).toMatch(/(?:^|;|\s)color\s*:\s*var\(--color-error\)\s*;/);
    expect(danger).toMatch(/background\s*:\s*transparent\s*;/);
  });

  it('makes the danger outline class span the full width, so Reset the Wallet is 100% wide at 360 px', () => {
    expect(declsOf('.button-danger-outline')).toMatch(/(?:^|;|\s)width\s*:\s*100%\s*;/);
  });
});

describe('Delete all Wallet data confirm buttons at 360 px (wallet-ghost-polish 11.2)', () => {
  /** Declarations of every rule whose selector list includes `selector` exactly, such as `.confirm-actions`. */
  function declsOf(selector: string): string {
    const rule = /([^{}]+)\{([^}]*)\}/g;
    return [...css.matchAll(rule)]
      .filter((m) => (m[1] as string).split(',').map((s) => s.trim()).includes(selector))
      .map((m) => m[2] as string)
      .join('\n');
  }

  it('stacks the confirm and cancel buttons in one column with the button gap token between them', () => {
    const actions = declsOf('.confirm-actions');
    expect(actions).toMatch(/display\s*:\s*flex\s*;/);
    expect(actions).toMatch(/flex-direction\s*:\s*column\s*;/);
    expect(actions).toMatch(/gap\s*:\s*var\(--gap-button\)\s*;/);
  });

  it('makes each confirm and cancel button span the card width, so both are 100% wide at 360 px', () => {
    expect(declsOf('.card-button')).toMatch(/(?:^|;|\s)width\s*:\s*100%\s*;/);
  });
});

describe('welcome screen at 360 px (wallet-ghost-polish 12.1)', () => {
  /** Declarations of every rule whose selector list includes `selector` exactly, such as `.welcome-create`. */
  function declsOf(selector: string): string {
    const rule = /([^{}]+)\{([^}]*)\}/g;
    return [...css.matchAll(rule)]
      .filter((m) => (m[1] as string).split(',').map((s) => s.trim()).includes(selector))
      .map((m) => m[2] as string)
      .join('\n');
  }

  it('makes "Create my key" 100% wide, so it spans the content width at 360 px', () => {
    expect(declsOf('.welcome-create')).toMatch(/(?:^|;|\s)width\s*:\s*100%\s*;/);
  });

  it('caps the speech cloud at 120 px and keeps it inside the screen at 360 px', () => {
    const cloud = declsOf('.home-ghost-bubble');
    const maxWidth = Number(/max-width\s*:\s*(\d+)px/.exec(cloud)?.[1]);
    expect(maxWidth).toBe(120);
    // The content is 360 px minus the 16 px shell padding on each side. The cloud's right edge sits at
    // 50% + the px offset + max-width, so the offset plus the max-width must fit in half the content width.
    const left = Number(/left\s*:\s*calc\(50%\s*\+\s*(\d+)px\)/.exec(cloud)?.[1]);
    expect(left + maxWidth).toBeLessThanOrEqual((360 - 2 * 16) / 2);
  });

  it('keeps the 104 px Ghost inside the 360 px width', () => {
    const size = Number(/width\s*:\s*(\d+)px/.exec(declsOf('.welcome-ghost'))?.[1]);
    expect(size).toBe(104);
    expect(size).toBeLessThanOrEqual(360);
  });

  it('starts the speech cloud outside the Ghost face at 360 px, past the 104 px Ghost body reach', () => {
    const left = Number(/left\s*:\s*calc\(50%\s*\+\s*(\d+)px\)/.exec(declsOf('.home-ghost-bubble'))?.[1]);
    // ghost.svg draws the body up to x 82 of 96 units, and the art fills the 104 px box, so the body reaches
    // 82 / 96 * 104 - 52 px right of the Ghost's center.
    const bodyReach = (82 / 96) * 104 - 52;
    expect(left).toBeGreaterThan(bodyReach);
  });

  it('centers the demo card slot in the free space with equal auto block margins, and has no fixed 72 px bottom margin', () => {
    // flex: 1 gives the slot the free space between the slogan and the button. The auto block margins split it equally.
    const slot = declsOf('.welcome-demo-slot');
    expect(slot).toMatch(/margin-block\s*:\s*auto\s*;/);
    expect(slot).toMatch(/(?:^|;|\s)flex\s*:\s*1\s/);
    expect(slot).not.toMatch(/72px/);
  });

  it('sets the speech cloud text on the welcome screen in font-weight 700', () => {
    expect(declsOf('.welcome-bubble')).toMatch(/font-weight\s*:\s*700\s*;/);
  });

  it('hides the welcome title visually while it stays in the page for screen readers', () => {
    const title = declsOf('.welcome-screen.welcome-idle > h1');
    expect(title).toMatch(/position\s*:\s*absolute\s*;/);
    expect(title).toMatch(/clip-path\s*:\s*inset\(50%\)\s*;/);
  });
});

describe('demo card at 360 px (wallet-ghost-polish 12.2)', () => {
  /** Declarations of every rule whose selector list includes `selector` exactly, such as `.demo-line`. */
  function declsOf(selector: string): string {
    const rule = /([^{}]+)\{([^}]*)\}/g;
    return [...css.matchAll(rule)]
      .filter((m) => (m[1] as string).split(',').map((s) => s.trim()).includes(selector))
      .map((m) => m[2] as string)
      .join('\n');
  }

  /** Bodies of every @media (prefers-reduced-motion: reduce) block in theme.css. */
  const reducedMotionBlocks = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g)].map(
    (m) => m[1] as string,
  );

  it('sets animation none for each demo motion class in the reduced-motion rule', () => {
    const block = reducedMotionBlocks.find((b) => b.includes('.demo-fingerprint--pulse'));
    expect(block).toBeDefined();
    for (const cls of ['.demo-fingerprint--pulse', '.demo-seal--drop', '.demo-warning--fade', '.demo-approved--fade']) {
      expect(block).toContain(cls);
    }
    expect(block).toMatch(/animation:\s*none;/);
  });

  it('lets a long demo line wrap inside the 296 px content width', () => {
    expect(declsOf('.demo-line')).toMatch(/overflow-wrap\s*:\s*anywhere\s*;/);
  });

  it('keeps the active dot in the accent color', () => {
    expect(declsOf('.demo-dot--on')).toMatch(/background\s*:\s*var\(--color-accent\)\s*;/);
  });

  it('gives the card one fixed pixel height, so it is the same height in all three cases', () => {
    const card = declsOf('.demo-card');
    expect(card).toMatch(/(?:^|;|\s)height\s*:\s*\d+px\s*;/);
    expect(card).not.toMatch(/(?:^|;|\s)height\s*:\s*auto/);
  });

  it('lays the card out as a column, with the label on top, the case in the middle and the green line at the bottom', () => {
    expect(declsOf('.demo-card')).toMatch(/flex-direction\s*:\s*column\s*;/);
    expect(declsOf('.demo-case')).toMatch(/flex\s*:\s*1\s+1\s+auto\s*;/);
    expect(declsOf('.demo-body')).toMatch(/flex\s*:\s*1\s+1\s+auto\s*;/);
  });

  it('reserves a 52 px seal slot, and the seal fills that box', () => {
    expect(declsOf('.demo-visual')).toMatch(/width\s*:\s*52px\s*;/);
    expect(declsOf('.demo-visual')).toMatch(/height\s*:\s*52px\s*;/);
    expect(declsOf('.demo-seal')).toMatch(/width\s*:\s*52px\s*;/);
    expect(declsOf('.demo-seal')).toMatch(/height\s*:\s*52px\s*;/);
  });

  it('hides the empty seal slot of case 2 with visibility, not display, so its space stays', () => {
    const empty = declsOf('.demo-visual--empty');
    expect(empty).toMatch(/visibility\s*:\s*hidden\s*;/);
    expect(empty).not.toMatch(/display\s*:\s*none/);
  });
});
describe('setup looks at 360 px (wallet-ghost-polish 12.3)', () => {
  /** Declarations of every rule whose selector list includes `selector` exactly, such as `.welcome-dot`. */
  function declsOf(selector: string): string {
    const rule = /([^{}]+)\{([^}]*)\}/g;
    return [...css.matchAll(rule)]
      .filter((m) => (m[1] as string).split(',').map((s) => s.trim()).includes(selector))
      .map((m) => m[2] as string)
      .join('\n');
  }

  /** Bodies of every @media (prefers-reduced-motion: reduce) block in theme.css. */
  const reducedMotionBlocks = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g)].map(
    (m) => m[1] as string,
  );

  it('pulses each status dot while motion is allowed', () => {
    expect(declsOf('.welcome-dot')).toMatch(/animation\s*:\s*welcome-dot-pulse\s/);
  });

  it('turns the status dot pulse off under reduce motion', () => {
    const block = reducedMotionBlocks.find((b) => b.includes('.welcome-dot'));
    expect(block).toBeDefined();
    expect(block).toMatch(/\.welcome-dot\s*\{\s*animation\s*:\s*none;\s*\}/);
  });

  it('hides the demo slot and the Create button with visibility, so their space stays and nothing jumps', () => {
    expect(declsOf('.welcome-hidden')).toMatch(/visibility\s*:\s*hidden\s*;/);
  });

  it('centers the status text under the slogan', () => {
    expect(declsOf('.welcome-status')).toMatch(/text-align\s*:\s*center\s*;/);
  });

  it('makes the Continue button after setup span the full width', () => {
    expect(declsOf('.welcome-continue')).toMatch(/(?:^|;|\s)width\s*:\s*100%\s*;/);
  });
});

describe('final polish: update notice, bottom room, dashed add button, host rows', () => {
  /** Declarations of every rule whose selector list includes selector exactly. Comments are already stripped from css. */
  function declsOf(selector: string): string {
    const rule = /([^{}]+)\{([^}]*)\}/g;
    return [...css.matchAll(rule)]
      .filter((m) => (m[1] as string).split(',').map((s) => s.trim()).includes(selector))
      .map((m) => m[2] as string)
      .join('\n');
  }
  it('fixes the update notice just above the tab bar, so Update now can always be tapped', () => {
    const banner = declsOf('.update-banner');
    expect(banner).toMatch(/position\s*:\s*fixed\s*;/);
    expect(banner).toMatch(/bottom\s*:\s*var\(--tab-bar-height\)\s*;/);
  });
  it('sets top to auto on the update notice, so a top offset cannot stretch it over the screen', () => {
    expect(declsOf('.update-banner')).toMatch(/(^|[\s;])top\s*:\s*auto\s*;/);
  });
  it('leaves bottom room for the tab bar in the shared screen container', () => {
    expect(declsOf('.shell')).toMatch(/padding\s*:\s*var\(--space-4\)\s+var\(--space-4\)\s+calc\(\s*var\(--tab-bar-height\)/);
  });
  it('gives the dashed add button an accent dashed outline and light text, also when disabled', () => {
    const add = declsOf('.button-dashed');
    expect(add).toMatch(/border\s*:\s*2px dashed var\(--color-accent\)\s*;/);
    expect(add).toMatch(/color\s*:\s*var\(--color-text\)\s*;/);
    expect(declsOf('.button-dashed:disabled')).toMatch(/color\s*:\s*var\(--color-text\)\s*;/);
  });
  it('sets each host in mono and stacks the host name above it', () => {
    expect(declsOf('.host-text')).toMatch(/font-family\s*:\s*var\(--font-mono-video\)\s*;/);
    const details = declsOf('.host-details');
    expect(details).toMatch(/flex-direction\s*:\s*column\s*;/);
  });
});