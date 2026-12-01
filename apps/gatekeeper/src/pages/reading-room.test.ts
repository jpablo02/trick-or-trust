import { describe, expect, it } from 'vitest';

import type { CatalogShelf } from '../content/load.js';
import type { LogEntry } from '../log.js';
import { REJECTION_MESSAGES } from '../reject.js';
import {
  networkLabel,
  renderJudgesPage,
  shortAddress,
  usdc,
  usdcLabel,
  usdcPageLabel,
  type JudgesView,
} from './html.js';
import { THEME_CSS } from './theme.css.js';

// The Library home page as a reading room (task 13.2). Looks only: the markup and the stylesheet.

const ASSET = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const T0 = Date.UTC(2026, 9, 31, 12, 4);

const shelves: CatalogShelf[] = [
  {
    slug: 'lab-notes',
    title: 'Lab notes',
    pages: [
      {
        slug: 'real-run',
        title: 'A real run found a weak key store',
        summary: 'Four layers closed the gap.',
        sources: [{ file: 'docs/secret-notes.md', where: 'Heading two' }],
      },
    ],
    notYetOnShelf: [{ slug: 'later', title: 'Later page' }],
  },
  { slug: 'field-recipes', title: 'Field recipes', pages: [], notYetOnShelf: [] },
];

const view = (over: Partial<JudgesView> = {}): JudgesView => ({
  origin: 'https://library.example',
  network: 'eip155:84532',
  asset: ASSET,
  pagePrice: 10_000,
  notebookPrice: 30_000,
  shelves,
  log: [],
  logSize: 50,
  ...over,
});

const accepted = (at: number, over: Partial<LogEntry> = {}): LogEntry => ({
  at,
  outcome: 'accepted',
  kind: 'page',
  shelf: 'lab-notes',
  amount: 10_000,
  approved: true,
  ...over,
});

const denied = (at: number, code: 'revoked' | 'expired' = 'revoked'): LogEntry => ({
  at,
  outcome: 'rejected',
  code,
  kind: 'page',
  shelf: 'lab-notes',
  amount: 10_000,
  approved: false,
});

describe('reading room: top band', () => {
  const html = renderJudgesPage(view());

  it('shows the members line, the title, the lede and the verified pill inside the green band', () => {
    const band = html.indexOf('<header class="band">');
    const main = html.indexOf('<main>');
    expect(band).toBeGreaterThan(-1);
    expect(main).toBeGreaterThan(band);
    const bandHtml = html.slice(band, main);
    expect(bandHtml).toContain("MEMBERS' READING ROOM");
    expect(bandHtml).toContain('<h1>The Lab Library</h1>');
    expect(bandHtml).toContain(
      'Field notes for people who build with AI agents. Agents may read here if their owner signed for them.',
    );
    expect(bandHtml).toContain('Verified by Trick or Trust');
  });

  it('hides every inline icon from assistive technology', () => {
    const svgs = html.match(/<svg\b[^>]*>/g) ?? [];
    expect(svgs.length).toBeGreaterThan(0);
    for (const tag of svgs) expect(tag).toContain('aria-hidden="true"');
  });
});

describe('reading room: testnet note', () => {
  it('shows the dashed testnet note with the prices wording', () => {
    const html = renderJudgesPage(view());
    expect(html).toContain('<p class="notice">Testnet only. Prices are in test USDC with no value.</p>');
  });
});

describe('reading room: At the desk today', () => {
  it('shows the empty state when nothing has happened yet', () => {
    const html = renderJudgesPage(view());
    expect(html).toContain('At the desk today');
    expect(html).toContain('Nothing yet. The ghost librarian is waiting at the desk.');
    expect(html).not.toContain('<ul class="log">');
  });

  it('renders one row per decision with an ok or denied mark, the plain line and the amount', () => {
    const html = renderJudgesPage(view({ log: [accepted(T0), denied(T0 - 60_000)] }));
    expect(html.match(/<li class="accepted">/g)).toHaveLength(1);
    expect(html.match(/<li class="rejected">/g)).toHaveLength(1);
    expect(html).toContain('<span class="mark ok">');
    expect(html).toContain('<span class="mark denied">');
    expect(html).toContain('Lent a page from Lab notes');
    expect(html).toContain(REJECTION_MESSAGES.revoked);
    expect(html).toContain('<span class="amount">0.01 USDC</span>');
    expect(html).toContain('<span class="amount">-</span>');
    expect(html).toContain('owner approved');
    expect(html).toContain('<time datetime="2026-10-31T12:04:00.000Z">2026-10-31 12:04 UTC</time>');
  });

  it('lists the decisions in the order the log gives them, newest first', () => {
    const html = renderJudgesPage(view({ log: [accepted(T0), denied(T0 - 1_000)] }));
    expect(html.indexOf('Lent a page from Lab notes')).toBeLessThan(html.indexOf(REJECTION_MESSAGES.revoked));
  });
});

describe('reading room: shelves and note prices', () => {
  const html = renderJudgesPage(view());

  it('shows each shelf title with the shelf price in USDC', () => {
    expect(html).toContain('<h2>Lab notes</h2>');
    expect(html).toContain('Shelf · 0.03 USDC');
    expect(html).toContain('<h2>Field recipes</h2>');
    expect(html).toContain('The notebook for this shelf is not served yet.');
  });

  it('shows each note with a bold title, a USDC price tag and its one-line description', () => {
    expect(html).toContain('<h3>A real run found a weak key store</h3>');
    expect(html).toContain('<span class="price">0.01 USDC</span>');
    expect(html).toContain('Four layers closed the gap.');
    expect(html).toContain('<h3>Later page</h3>');
    expect(html).toContain('Not yet on the shelf.');
  });

  it('shows no base units and no internal paths or docs references', () => {
    expect(html).not.toMatch(/base units/i);
    expect(html).not.toMatch(/\.md\b|docs\/|\/library\//);
    expect(html).not.toContain('Heading two');
  });

  it('formats base units as USDC with six decimals, using the existing formatter', () => {
    expect(usdc(10_000)).toBe('0.010000');
    expect(usdc(30_000)).toBe('0.030000');
    expect(usdc(1_234_567)).toBe('1.234567');
  });
});

describe('reading room: Technical details', () => {
  const html = renderJudgesPage(view());

  it('is a collapsed details element that holds the origin, the network and the asset', () => {
    expect(html).toContain('<details class="card"><summary>Technical details</summary>');
    expect(html).not.toMatch(/<details[^>]*\sopen[\s>]/);
    expect(html).toContain('<dt>Library origin</dt><dd>https://library.example</dd>');
    expect(html).toContain('<dd>Base Sepolia (eip155:84532)</dd>');
    expect(html).toContain('<dd>USDC · 0x036C…CF7e</dd>');
  });

  it('shortens an address to its first 6 and last 4 characters', () => {
    expect(shortAddress(ASSET)).toBe('0x036C…CF7e');
    expect(shortAddress('0xabc')).toBe('0xabc');
    expect(networkLabel('eip155:84532')).toBe('Base Sepolia (eip155:84532)');
    expect(networkLabel('eip155:1')).toBe('eip155:1');
  });
});

describe('reading room: no external request', () => {
  const html = renderJudgesPage(view());

  it('loads nothing from another origin and runs no script', () => {
    expect(html).not.toMatch(/(?:src|href|action)=["']?https?:/i);
    expect(html).not.toMatch(/<(script|img|iframe|object|embed)\b/i);
    expect(html).not.toMatch(/url\(|@import|@font-face/i);
    for (const link of html.match(/<link\b[^>]*>/g) ?? []) {
      expect(link).toContain('href="/static/theme.css"');
    }
  });
});

describe('reading room: 360 px stylesheet', () => {
  it('lets long URLs and addresses wrap anywhere', () => {
    expect(THEME_CSS).toMatch(/body\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(THEME_CSS).toMatch(/\.facts dd\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });

  it('sets no fixed width above 360 px', () => {
    const widths = [...THEME_CSS.matchAll(/(?<![\w-])(?:min-|max-)?width\s*:\s*(\d+(?:\.\d+)?)px/g)].map((m) =>
      Number(m[1]),
    );
    for (const w of widths) expect(w).toBeLessThanOrEqual(360);
  });

  it('has no animation or transition, so reduce motion changes nothing', () => {
    expect(THEME_CSS).not.toMatch(/animation|transition/i);
  });
});

describe('reading room: page prices (two decimals, trailing zeros trimmed)', () => {
  it('formats base units divided by 1,000,000 with at least two decimals and no extra zeros', () => {
    expect(usdcPageLabel(10_000)).toBe('0.01 USDC');
    expect(usdcPageLabel(30_000)).toBe('0.03 USDC');
    expect(usdcPageLabel(1_000)).toBe('0.001 USDC');
    expect(usdcPageLabel(1_000_000)).toBe('1 USDC');
    expect(usdcPageLabel(500_000)).toBe('0.50 USDC');
    expect(usdcPageLabel(1_234_567)).toBe('1.234567 USDC');
  });

  it('keeps the shared six-decimal formatter used by the API and the x402 responses', () => {
    expect(usdcLabel(10_000)).toBe('0.010000 USDC');
    expect(usdcLabel(1_000_000)).toBe('1.000000 USDC');
  });

  it('shows the note tag, the shelf total and the desk amount in the page format', () => {
    const html = renderJudgesPage(
      view({ pagePrice: 1_000, notebookPrice: 1_000_000, log: [accepted(T0, { amount: 30_000 })] }),
    );
    expect(html).toContain('<span class="price">0.001 USDC</span>');
    expect(html).toContain('Shelf · 1 USDC');
    expect(html).toContain('<span class="amount">0.03 USDC</span>');
    expect(html).not.toMatch(/\d\.\d{6} USDC/);
  });
});

describe('reading room: note rows', () => {
  const html = renderJudgesPage(view());

  it('removes the "Locked: pay to read." line from every note', () => {
    expect(html).not.toContain('Locked: pay to read.');
    expect(html).not.toMatch(/pay to read/i);
  });

  it('keeps each note as a bold title, a price tag and a one-line description', () => {
    expect(html).toContain('<h3>A real run found a weak key store</h3>');
    expect(html).toContain('<span class="price">0.01 USDC</span>');
    expect(html).toContain('<p>Four layers closed the gap.</p>');
  });

  it('puts the price tag in the same row element as the title, and the description after that row', () => {
    const rows = html.match(/<div class="page-head">[\s\S]*?<\/div>/g) ?? [];
    expect(rows).toHaveLength(1);
    const row = rows[0] ?? '';
    expect(row).toContain('<h3>A real run found a weak key store</h3>');
    expect(row).toContain('<span class="price">0.01 USDC</span>');
    expect(html.indexOf(row) + row.length).toBe(html.indexOf('<p>Four layers closed the gap.</p>'));
  });

  it('lays the row out as a flex row: a flexible title column with min-width 0 and a tag with flex none', () => {
    expect(THEME_CSS).toMatch(/\.page-head\s*\{[^}]*display:\s*flex/);
    expect(THEME_CSS).not.toMatch(/\.page-head\s*\{[^}]*flex-wrap/);
    expect(THEME_CSS).toMatch(/\.page-head\s*>\s*h3\s*\{[^}]*min-width:\s*0/);
    expect(THEME_CSS).toMatch(/\.price\s*\{[^}]*flex:\s*none/);
  });

  it('uses no white-space nowrap anywhere in the stylesheet', () => {
    expect(THEME_CSS).not.toMatch(/nowrap/i);
  });
});

describe('reading room: At the desk today label', () => {
  it('puts a small "newest first" label on the title row, in place of the long line', () => {
    const html = renderJudgesPage(view());
    expect(html).toContain(
      '<div class="card-head"><h2 id="desk-title">At the desk today</h2><span class="card-hint">newest first</span></div>',
    );
    expect(html).not.toContain('at most');
    expect(html).not.toContain('resets when the Library restarts');
  });

  it('draws the label in the muted color, aligned to the end of the row', () => {
    expect(THEME_CSS).toMatch(/\.card-hint\s*\{[^}]*color:\s*var\(--color-muted\)/);
    expect(THEME_CSS).toMatch(/\.card-hint\s*\{[^}]*margin-left:\s*auto/);
  });
});

describe('reading room: Technical details summary', () => {
  it('keeps the text and gives the summary a gap, so the arrow and the text are not touching', () => {
    const html = renderJudgesPage(view());
    expect(html).toContain('<summary>Technical details</summary>');
    expect(THEME_CSS).toMatch(/details > summary\s*\{[^}]*\bdisplay:\s*flex/);
    expect(THEME_CSS).toMatch(/details > summary\s*\{[^}]*\bgap:\s*var\(--space-2\)/);
  });

  it('draws the arrow in CSS and hides the browser marker, so the gap applies to the arrow', () => {
    expect(THEME_CSS).toMatch(/details > summary\s*\{[^}]*list-style:\s*none/);
    expect(THEME_CSS).toMatch(/details > summary::before\s*\{[^}]*content:/);
    expect(THEME_CSS).toMatch(/details\[open\] > summary::before\s*\{[^}]*content:/);
  });
});
