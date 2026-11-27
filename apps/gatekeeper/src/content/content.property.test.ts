import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { buildCatalog, loadPages, routePaths, servedPages, servedShelfPages, SHELVES } from './load.js';

// Feature: gatekeeper, Property 22: Content rules
// **Validates: Requirements 2.2, 2.5, 3.5**

const reviewedValue = fc.oneof(
  fc.constant(true),
  fc.constant(false),
  fc.constant('true' as unknown),
  fc.constant(1 as unknown),
  fc.constant(null as unknown),
  fc.constant(undefined as unknown),
);

const pageSpec = fc.record({
  shelf: fc.constantFrom(...SHELVES.map((s) => s.slug)),
  slug: fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/),
  reviewed: reviewedValue,
});

function toText(shelf: string, reviewed: unknown, marker: string): string {
  const meta = {
    title: `T ${marker}`,
    shelf,
    summary: 'S',
    sources: [{ file: 'docs/x.md', where: 'H' }],
    reviewed,
  };
  // The body is closed with a delimiter so no marker is a substring of another (slug `e-` vs `e-x`).
  return `---\n${JSON.stringify(meta)}\n---\nBODY-[${marker}]\n`;
}

describe('Property 22: Content rules', () => {
  it('a page with reviewed not true has no route, is not served and is not in the catalog pages', () => {
    fc.assert(
      fc.property(fc.array(pageSpec, { maxLength: 12 }), (specs) => {
        const seen = new Set<string>();
        const unique = specs.filter((s) => {
          const k = `${s.shelf}/${s.slug}`;
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
        const files = unique
          .map((s) => ({
            path: `${s.shelf}/${s.slug}.md`,
            text: toText(s.shelf, s.reviewed, `${s.shelf}-${s.slug}`),
          }));
        const { pages } = loadPages(files);

        const reviewedKeys = new Set(
          pages.filter((p) => p.reviewed === true).map((p) => `${p.shelf}/${p.slug}`),
        );
        // Only the literal boolean true counts.
        for (const s of unique) {
          const k = `${s.shelf}/${s.slug}`;
          if (s.reviewed !== true) expect(reviewedKeys.has(k)).toBe(false);
        }

        const routes = routePaths(pages);
        expect(routes.pages.sort()).toEqual([...reviewedKeys].map((k) => `/library/${k}`).sort());

        const catalog = buildCatalog(pages);
        const cataloged = catalog.shelves.flatMap((s) => s.pages.map((p) => `${s.slug}/${p.slug}`));
        expect(cataloged.sort()).toEqual([...reviewedKeys].sort());

        // Nothing paid (page bodies, notebooks) ever holds an unreviewed body.
        const paid = [
          ...servedPages(pages).map((p) => p.body),
          ...SHELVES.flatMap((s) => servedShelfPages(pages, s.slug).map((p) => p.body)),
        ].join('\n');
        for (const p of pages) {
          if (p.reviewed !== true) expect(paid).not.toContain(p.body.trim());
        }
        expect(JSON.stringify(catalog)).not.toContain('BODY-');
      }),
      { numRuns: 200 },
    );
  });
});
