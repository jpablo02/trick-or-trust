import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildOffer, offerLink } from './offer.js';
import { renderError, renderOffer, renderSignIn } from './pages.js';

const SRC = fileURLToPath(new URL('.', import.meta.url));

// test-wallet.ts is test-only support code (never imported by production code).
const isProductionSource = (file: string): boolean =>
  file.endsWith('.ts') && !file.endsWith('.test.ts') && file !== 'test-wallet.ts';

const sources = readdirSync(SRC)
  .filter(isProductionSource)
  .map((file) => ({ file, text: readFileSync(join(SRC, file), 'utf8') }));

const moduleSpecifiers = (text: string): string[] => {
  const found: string[] = [];
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) for (const m of text.matchAll(re)) found.push(m[1] as string);
  return found;
};

describe('architecture: Seal and crypto usage (Requirements 8.2, 8.3)', () => {
  it('scans a non-empty set of production sources', () => {
    expect(sources.length).toBeGreaterThan(10);
  });

  it('imports the Seal only through the package entry point', () => {
    for (const { file, text } of sources) {
      for (const spec of moduleSpecifiers(text)) {
        if (spec.includes('trick-or-trust/seal') || /\bseal\b/.test(spec)) {
          expect(spec, `${file} imports ${spec}`).toBe('@trick-or-trust/seal');
        }
      }
    }
  });

  it('uses no node:crypto primitive beyond randomBytes', () => {
    for (const { file, text } of sources) {
      for (const spec of moduleSpecifiers(text)) {
        if (spec === 'node:crypto' || spec === 'crypto') {
          const named = [...text.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"](?:node:)?crypto['"]/g)];
          expect(named.length, `${file} must use a named import from ${spec}`).toBeGreaterThan(0);
          const names = named
            .flatMap((m) => (m[1] as string).split(','))
            .map((n) => n.trim())
            .filter(Boolean);
          // revocation-store.ts also uses createHash, only to derive a file name from a DID (no signature or key use).
          const allowed = file.endsWith('revocation-store.ts') ? ['createHash', 'randomBytes'] : ['randomBytes'];
          expect(names, `${file} imports from ${spec}`).toEqual(allowed);
        }
      }
      expect(text, `${file} uses namespace crypto access`).not.toMatch(/\bcrypto\.(createHash|createHmac|createSign|createVerify|sign|verify|subtle|createCipheriv|createDecipheriv)\b/);
    }
  });
});

describe('page scan (Requirements 11.2, 11.5)', () => {
  const OCCULT = /\b(demon\w*|occult\w*|pacts?|possess\w*|summon\w*|witch\w*|ritual\w*|satan\w*|devil\w*|sorcer\w*|necromanc\w*|hexes|curse[ds]?|exorcis\w*|seance|voodoo|cauldron)\b/i;
  // The SVG namespace URI is an identifier, not a network resource.
  const ALLOWED_HOSTS = new Set(['github.com', 'www.w3.org']);

  async function pages(): Promise<Record<string, string>> {
    const link = offerLink(buildOffer('https://registry.example', 'code-123'));
    return {
      signIn: renderSignIn(),
      offer: await renderOffer({ name: 'Mary Shelley', link, remainingMs: 241_000 }),
      error: renderError('Oops', 'The ghost lost your offer. Try again.'),
    };
  }

  it('renders no script tags, handlers or javascript: URLs', async () => {
    for (const [name, html] of Object.entries(await pages())) {
      expect(html, name).not.toMatch(/<script/i);
      expect(html, name).not.toMatch(/\son[a-z]+\s*=/i);
      expect(html, name).not.toMatch(/javascript:/i);
    }
  });

  it('references no third-party host except GitHub', async () => {
    const theme = readFileSync(join(SRC, 'static', 'theme.css'), 'utf8');
    const all: Record<string, string> = { ...(await pages()), theme };
    for (const [name, text] of Object.entries(all)) {
      for (const m of text.matchAll(/(?:https?:)?\/\/([a-z0-9.-]+)/gi)) {
        const host = (m[1] as string).toLowerCase();
        expect(ALLOWED_HOSTS.has(host), `${name} references ${host}`).toBe(true);
      }
      expect(text, name).not.toMatch(/@import/i);
    }
  });

  it('contains no occult wording in pages or theme', async () => {
    const theme = readFileSync(join(SRC, 'static', 'theme.css'), 'utf8');
    const all: Record<string, string> = { ...(await pages()), theme };
    for (const [name, text] of Object.entries(all)) {
      expect(text, name).not.toMatch(OCCULT);
    }
  });
});
