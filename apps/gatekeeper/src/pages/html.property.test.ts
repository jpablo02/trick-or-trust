import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { CatalogShelf } from '../content/load.js';
import type { LogEntry } from '../log.js';
import { bannedTermsIn } from '../reject.js';
import { esc, renderJudgesPage, type JudgesView } from './html.js';

const NUM_RUNS = 200;

const hostile = fc.oneof(
  fc.string(),
  fc.constantFrom('<script>alert(1)</script>', '"><img src=x onerror=alert(1)>', "' onmouseover='x'", '`${x}`', '&lt;b&gt;', '</td><td>'),
  fc
    .array(fc.constantFrom('<', '>', '"', "'", '&', '`', 'a', '/', '=', ' '), { maxLength: 30 })
    .map((a) => a.join('')),
);

/** The same page with a neutral string where `hostile` would be. */
const view = (text: string, entries: LogEntry[]): JudgesView => {
  const shelves: CatalogShelf[] = [
    {
      slug: 'lab-notes',
      title: 'Lab notes',
      pages: [{ slug: 'p', title: text, summary: text, sources: [{ file: text, where: text }] }],
      notYetOnShelf: [{ slug: 'q', title: text }],
    },
  ];
  return {
    origin: text,
    network: text,
    asset: text,
    pagePrice: 10000,
    notebookPrice: 30000,
    shelves,
    log: entries,
    logSize: 50,
  };
};

const tagCount = (html: string): number => (html.match(/</g) ?? []).length;

/** The opening tags of the page's own icons in html.ts (the book, the check, the cross and the small Ghost). Nothing else may be an svg. */
const OWN_ICON_TAGS: readonly string[] = [
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">',
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">',
  '<svg class="ghost" viewBox="0 0 96 96" aria-hidden="true" focusable="false">',
];

/** Every complete svg element in the page, opening tag through closing tag. */
const svgBlocks = (html: string): string[] => html.match(/<svg\b[\s\S]*?<\/svg>/g) ?? [];

describe('Feature: gatekeeper, Property 23: HTML escaping', () => {
  it('esc output holds no markup characters and no raw ampersand', () => {
    fc.assert(
      fc.property(hostile, (s) => {
        const out = esc(s);
        expect(out).not.toMatch(/[<>"'`]/);
        expect(out.replace(/&(?:amp|lt|gt|quot|#39|#96);/g, '')).not.toContain('&');
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('hostile text never adds a tag or an attribute to the page', () => {
    const entry: LogEntry = { at: 1_700_000_000_000, outcome: 'rejected', code: 'revoked', kind: 'page', shelf: 'lab-notes', amount: 10000, approved: false };
    fc.assert(
      fc.property(hostile, (s) => {
        const html = renderJudgesPage(view(s, [entry]));
        const neutral = renderJudgesPage(view('x', [entry]));
        expect(tagCount(html)).toBe(tagCount(neutral));
        expect(html).not.toMatch(/<(script|img|iframe|b)\b/i);
        expect(html).not.toMatch(/<[^>]*\son\w+=/i);
        const svgs = svgBlocks(html);
        for (const block of svgs) expect(OWN_ICON_TAGS).toContain(block.match(/^<svg\b[^>]*>/)?.[0]);
        expect(svgs).toEqual(svgBlocks(neutral));
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

describe('judges page (Requirements 10.1, 10.6, 10.10)', () => {
  const html = renderJudgesPage(view('Plain title', []));

  it('carries no script, image, font, external request or inline style', () => {
    expect(html).not.toMatch(/<(script|img|iframe|object|embed|video|audio|style)\b|\sstyle=|@font-face|@import|url\(/i);
    expect(html).not.toMatch(/(?:src|href|action)="https?:/i);
  });

  it('names the art slot and the testnet notice, and is free of banned terms', () => {
    expect(html).toContain('class="art-slot"');
    expect(html).toContain('Testnet only. Prices are in test USDC with no value.');
    expect(html).toContain('ghost librarian');
    expect(bannedTermsIn(html.replace(/<[^>]*>/g, ' '))).toEqual([]);
  });
});
