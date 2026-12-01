import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Requirements 3.1, 3.2, 3.3: the app icons and the splash colors come from docs/design/ghost.
const WALLET_ROOT = new URL('../../', import.meta.url);
const GHOST_DESIGN = new URL('../../../../docs/design/ghost/', import.meta.url);
const BRAND_COLOR = '#17141C';

const read = (url: URL): string => readFileSync(url, 'utf8');
const readBytes = (url: URL): Buffer => readFileSync(url);

describe('PWA manifest and splash colors (Requirement 3.3)', () => {
  it('sets the manifest theme_color and background_color to #17141C', () => {
    const config = read(new URL('vite.config.ts', WALLET_ROOT));
    expect(config).toMatch(new RegExp(`theme_color:\\s*'${BRAND_COLOR}'`));
    expect(config).toMatch(new RegExp(`background_color:\\s*'${BRAND_COLOR}'`));
  });

  it('sets the theme-color meta in index.html to #17141C', () => {
    const html = read(new URL('index.html', WALLET_ROOT));
    expect(html).toContain(`<meta name="theme-color" content="${BRAND_COLOR}" />`);
  });
});

describe('app icons match the ghost design sources (Requirements 3.1, 3.2)', () => {
  const icons = [
    { source: 'png/icon-192.png', target: 'icon-192.png' },
    { source: 'png/icon-512.png', target: 'icon-512.png' },
    { source: 'png/maskable-512.png', target: 'maskable-512.png' },
    { source: 'icon.svg', target: 'icon.svg' },
  ];

  it.each(icons)('public/icons/$target is a byte-for-byte copy of design/ghost/$source', ({ source, target }) => {
    const sourceBytes = readBytes(new URL(source, GHOST_DESIGN));
    const copyBytes = readBytes(new URL(`public/icons/${target}`, WALLET_ROOT));
    expect(copyBytes.length).toBeGreaterThan(0);
    expect(copyBytes.equals(sourceBytes)).toBe(true);
  });
});
