import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderError, renderOffer, renderSignIn } from './pages.js';

// Look checks for the Registry pages (wallet-ghost-polish 13.1). They read the rendered HTML and src/static/theme.css.

const SRC = fileURLToPath(new URL('.', import.meta.url));
const GHOST_FILE = fileURLToPath(new URL('../../../docs/design/ghost/ghost.svg', import.meta.url));
const css = readFileSync(join(SRC, 'static', 'theme.css'), 'utf8');
const LINK = 'openid-credential-offer://?credential_offer_uri=https%3A%2F%2Fregistry.example%2Foffer%2Fabc';
const MAX_WIDTH_PX = 360;

async function allPages(): Promise<Record<string, string>> {
  return {
    signIn: renderSignIn(),
    offer: await renderOffer({ name: 'Mary Shelley', link: LINK, remainingMs: 241_000 }),
    error: renderError('Oops', 'The ghost lost your offer. Try again.'),
  };
}

/** The declarations of one CSS rule for a selector such as ".pill", or '' when the stylesheet has no such rule. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|[\\s/}])${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  return match?.[1] ?? '';
}

/** The path data (the d attribute) of every path in an SVG string. */
function pathData(svg: string): string[] {
  return [...svg.matchAll(/\sd="([^"]+)"/g)].map((m) => m[1] as string);
}

describe('Registry look: sign-in page', () => {
  it('shows an outlined REGISTRY pill at the top', () => {
    const html = renderSignIn();
    expect(html).toContain('<p class="pill">REGISTRY</p>');
    expect(html.indexOf('REGISTRY')).toBeLessThan(html.indexOf('class="ghost"'));
    expect(rule('.pill')).toMatch(/border:\s*1\.5px solid var\(--color-accent\)/);
    expect(rule('.pill')).toMatch(/border-radius:\s*999px/);
  });

  it('places the Ghost as inline SVG, hidden from assistive technology, in place of the emoji row', () => {
    const html = renderSignIn();
    const ghostBlock = html.match(/<div class="ghost">([\s\S]*?)<\/div>/)?.[1] ?? '';
    expect(ghostBlock).toMatch(/^<svg class="ghost-art"[^>]*aria-hidden="true"/);
    expect(ghostBlock).toContain('viewBox="0 0 96 96"');
    expect(html.indexOf('class="ghost"')).toBeLessThan(html.indexOf('class="wordmark"'));
    expect(html).not.toMatch(/&#1\d{4};/);
    expect(rule('.ghost')).toMatch(/width:\s*96px/);
  });

  it('draws the same Ghost art as docs/design/ghost/ghost.svg', () => {
    const inline = renderSignIn().match(/<svg class="ghost-art"[\s\S]*?<\/svg>/)?.[0] ?? '';
    const file = readFileSync(GHOST_FILE, 'utf8');
    expect(pathData(file)).toHaveLength(3);
    expect(pathData(inline)).toEqual(pathData(file));
  });

  it('shows the wordmark with "or" in the accent color', () => {
    expect(renderSignIn()).toContain('<p class="wordmark">Trick <span class="wordmark-or">or</span> Trust</p>');
    expect(rule('.wordmark-or')).toMatch(/color:\s*var\(--color-accent\)/);
  });

  it('shows the title and the muted line under the wordmark', () => {
    const html = renderSignIn();
    expect(html).toContain('<h1>Get your person credential</h1>');
    expect(html).toContain(
      '<p class="lede">Put on your mask. Prove who you are, so shops can trust your agent.</p>',
    );
    expect(rule('.lede')).toMatch(/color:\s*var\(--color-text-muted\)/);
  });

  it('shows a full-width primary button with a GitHub mark on its left', () => {
    expect(renderSignIn()).toMatch(
      /<a class="button" href="\/auth\/github"><svg class="gh-mark"[^>]*aria-hidden="true"[\s\S]*?<\/svg><span>Sign in with GitHub<\/span><\/a>/,
    );
    expect(rule('.button')).toMatch(/width:\s*100%/);
    expect(rule('.button')).toMatch(/background:\s*var\(--color-accent\)/);
  });

  it('puts the card at the bottom of the screen, with the note under the button', () => {
    const html = renderSignIn();
    expect(html).toContain('<section class="card sign-card">');
    expect(html).toContain('<p class="note">You come back to your Wallet with the credential.</p>');
    expect(html.indexOf('sign-card')).toBeGreaterThan(html.indexOf('<h1>'));
    expect(rule('.page > .sign-card')).toMatch(/margin-top:\s*auto/);
  });

  it('ends with the small footer', () => {
    expect(renderSignIn()).toContain('<footer class="foot">Trick or Trust &middot; Registry</footer>');
  });
});

describe('Registry look: result and error pages', () => {
  it('keeps the offer texts and QR code, and shows the same pill, Ghost, card and footer', async () => {
    const html = await renderOffer({ name: 'Mary Shelley', link: LINK, remainingMs: 241_000 });
    expect(html).toContain('<p class="pill">REGISTRY</p>');
    expect(html).toContain('<div class="ghost">');
    expect(html).toContain('<section class="card">');
    expect(html).toContain('<h1>Welcome, Mary Shelley!</h1>');
    expect(html).toContain('<svg');
    expect(html).toContain('This offer ends in 4 min 1 s.');
    expect(html).toContain('<footer class="foot">Trick or Trust &middot; Registry</footer>');
  });

  it('keeps the error title and message, and shows the same pill, Ghost, card and footer', () => {
    const html = renderError('Oops', 'The ghost lost your offer. Try again.');
    expect(html).toContain('<p class="pill">REGISTRY</p>');
    expect(html).toContain('<div class="ghost">');
    expect(html).toContain('<section class="card">');
    expect(html).toContain('<h1>Oops</h1>');
    expect(html).toContain('<p>The ghost lost your offer. Try again.</p>');
    expect(html).toContain('<a class="button" href="/">Back to sign in</a>');
    expect(html).toContain('<footer class="foot">Trick or Trust &middot; Registry</footer>');
  });

  it('shows the Ghost as aria-hidden inline SVG on every page', async () => {
    for (const [name, html] of Object.entries(await allPages())) {
      expect(html, name).toMatch(/<svg class="ghost-art"[^>]*aria-hidden="true"/);
    }
  });
});

describe('Registry look: no external requests', () => {
  it('every page loads only its own stylesheet and links only to same-origin paths or the SVG namespace', async () => {
    for (const [name, html] of Object.entries(await allPages())) {
      expect(html.match(/<link\b[^>]*>/g), name).toEqual(['<link rel="stylesheet" href="/static/theme.css">']);
      expect(html, name).not.toMatch(/<(img|script|iframe|video|audio|object|embed)\b/i);
      for (const m of html.matchAll(/\b(?:href|src)="([^"]*)"/g)) {
        expect(m[1], name).not.toMatch(/^(?:https?:)?\/\//i);
      }
      for (const m of html.matchAll(/https?:\/\/[^\s"'<>)]+/gi)) {
        expect(m[0], name).toMatch(/^https?:\/\/www\.w3\.org\//);
      }
    }
  });

  it('the stylesheet loads no web font, image or remote file', () => {
    expect(css).not.toMatch(/@import|@font-face|url\(|https?:|\/\//i);
  });
});

describe('Registry look: reduce motion', () => {
  it('the stylesheet has no keyframes, and every animation or transition is switched off', () => {
    expect(css).not.toMatch(/@keyframes/);
    const values = [...css.matchAll(/\b(?:animation|transition)\s*:\s*([^;}]+)/g)].map((m) =>
      (m[1] as string).trim(),
    );
    for (const value of values) expect(value).toMatch(/^none\b/);
  });

  it('a reduce-motion rule turns off animation and transition', () => {
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    const block = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(block).toMatch(/animation:\s*none/);
    expect(block).toMatch(/transition:\s*none/);
  });
});

describe('Registry look: 360 px', () => {
  it('no declared width or min-width in the stylesheet is wider than 360 px', () => {
    const fixed = [...css.matchAll(/(?<![-\w])(?:min-)?width\s*:\s*(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    expect(fixed.filter((px) => px > MAX_WIDTH_PX)).toEqual([]);
  });

  it('no rendered page sets a width attribute wider than 360 px', async () => {
    for (const [name, html] of Object.entries(await allPages())) {
      const widths = [...html.matchAll(/\bwidth="(\d+(?:\.\d+)?)"/g)].map((m) => Number(m[1]));
      expect(widths.filter((w) => w > MAX_WIDTH_PX), name).toEqual([]);
    }
  });

  it('the screen, the card and the button fill the width, and long values wrap', () => {
    expect(rule('.screen')).toMatch(/max-width:\s*420px/);
    expect(rule('.card')).toMatch(/width:\s*100%/);
    expect(rule('.card')).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule('.button')).toMatch(/width:\s*100%/);
    expect(rule('.button')).toMatch(/min-height:\s*var\(--button-height\)/);
    expect(rule('.raw')).toMatch(/word-break:\s*break-all/);
  });
});
