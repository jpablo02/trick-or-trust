import type { CatalogPage, CatalogShelf } from '../content/load.js';
import type { LogEntry } from '../log.js';

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
};

/** The one escaping helper. Every dynamic string goes through it (Requirement 10.8). */
export function esc(value: unknown): string {
  return String(value).replace(/[&<>"'`]/g, (ch) => ESCAPES[ch] ?? ch);
}

export interface JudgesView {
  readonly origin: string;
  readonly network: string;
  readonly asset: string;
  readonly pagePrice: number;
  readonly notebookPrice: number;
  readonly shelves: readonly CatalogShelf[];
  readonly log: readonly LogEntry[];
  readonly logSize: number;
}

const usdc = (baseUnits: number): string => {
  const whole = Math.trunc(baseUnits / 1_000_000);
  const frac = String(baseUnits % 1_000_000).padStart(6, '0');
  return `${whole}.${frac}`;
};

function pageHtml(page: CatalogPage, shelf: string, price: number): string {
  const sources = page.sources.map((s) => `<li>${esc(s.file)}: ${esc(s.where)}</li>`).join('');
  return (
    `<article class="page">` +
    `<h3>${esc(page.title)}</h3>` +
    `<p>${esc(page.summary)}</p>` +
    `<p class="price">${esc(price)} base units (${esc(usdc(price))} test USDC)</p>` +
    `<p class="locked">Locked: pay to read. Path ${esc(`/library/${shelf}/${page.slug}`)}</p>` +
    `<ul class="sources">${sources}</ul>` +
    `</article>`
  );
}

function shelfHtml(shelf: CatalogShelf, view: JudgesView): string {
  const pages = shelf.pages.map((p) => pageHtml(p, shelf.slug, view.pagePrice)).join('');
  const waiting = shelf.notYetOnShelf
    .map(
      (p) =>
        `<article class="page"><h3>${esc(p.title)}</h3><p class="locked">Not yet on the shelf.</p></article>`,
    )
    .join('');
  const notebook =
    shelf.pages.length > 0
      ? `<p class="price">Notebook of the whole shelf: ${esc(view.notebookPrice)} base units (${esc(usdc(view.notebookPrice))} test USDC)</p>`
      : `<p class="locked">The notebook for this shelf is not served yet.</p>`;
  return `<section class="shelf"><h2>${esc(shelf.title)}</h2>${notebook}${pages}${waiting}</section>`;
}

function logRow(e: LogEntry): string {
  return (
    `<tr class="${e.outcome === 'accepted' ? 'accepted' : 'rejected'}">` +
    `<td>${esc(new Date(e.at).toISOString())}</td>` +
    `<td>${esc(e.outcome)}</td>` +
    `<td>${esc(e.code ?? '')}</td>` +
    `<td>${esc(e.kind)}</td>` +
    `<td>${esc(e.shelf)}</td>` +
    `<td>${esc(e.amount)}</td>` +
    `<td>${esc(e.approved ? 'yes' : 'no')}</td>` +
    `</tr>`
  );
}

/** Builds the judges page. Static markup, no script, no image, no external request. */
export function renderJudgesPage(view: JudgesView): string {
  const rows = view.log.map(logRow).join('');
  const logBody =
    view.log.length === 0
      ? `<p>Nothing yet. The ghost librarian is waiting at the desk.</p>`
      : `<table class="log"><thead><tr><th>Time</th><th>Outcome</th><th>Code</th><th>Kind</th><th>Shelf</th><th>Amount</th><th>Owner note</th></tr></thead><tbody>${rows}</tbody></table>`;
  return (
    `<!doctype html>` +
    `<html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>The Lab Library</title>` +
    `<link rel="stylesheet" href="/static/theme.css">` +
    `</head><body><main>` +
    `<header><h1>The Lab Library</h1>` +
    `<p>The ghost librarian only lets in agents that carry a valid letter from their owner.</p></header>` +
    `<div class="art-slot" id="art-slot" role="presentation"></div>` +
    `<p class="notice">Testnet only. Test USDC has no value.</p>` +
    `<section><h2>The desk</h2><dl class="facts">` +
    `<dt>Library origin</dt><dd>${esc(view.origin)}</dd>` +
    `<dt>Network</dt><dd>${esc(view.network)}</dd>` +
    `<dt>Asset</dt><dd>${esc(view.asset)}</dd>` +
    `<dt>Page price</dt><dd>${esc(view.pagePrice)} base units</dd>` +
    `<dt>Notebook price</dt><dd>${esc(view.notebookPrice)} base units</dd>` +
    `</dl></section>` +
    view.shelves.map((s) => shelfHtml(s, view)).join('') +
    `<section><h2>Recent decisions</h2>` +
    `<p>Newest first, at most ${esc(view.logSize)}. The log lives in memory and resets when the Library restarts.</p>` +
    logBody +
    `</section></main></body></html>`
  );
}
