import type { CatalogPage, CatalogShelf } from '../content/load.js';
import type { LogEntry } from '../log.js';
import { REJECTION_MESSAGES } from '../reject.js';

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

/** Base units to a decimal USDC string with six decimals, e.g. `10000` to `0.010000`. */
export const usdc = (baseUnits: number): string => {
  const whole = Math.trunc(baseUnits / 1_000_000);
  const frac = String(baseUnits % 1_000_000).padStart(6, '0');
  return `${whole}.${frac}`;
};

/** A price as the page shows it, e.g. `0.010000 USDC`. Shared formatter, used by the API and x402 responses. */
export const usdcLabel = (baseUnits: number): string => `${usdc(baseUnits)} USDC`;

/**
 * A price for this Library page only: base units divided by 1,000,000. Whole amounts show no decimals
 * (`1 USDC`). Other amounts show at least two decimals, and extra trailing zeros are trimmed
 * (`0.01`, `0.03`, `0.001`, `0.5` as `0.50`). Does not change `usdc` or `usdcLabel`.
 */
export const usdcPageLabel = (baseUnits: number): string => {
  const whole = Math.trunc(baseUnits / 1_000_000);
  const frac = String(baseUnits % 1_000_000)
    .padStart(6, '0')
    .replace(/0+$/, '');
  return frac === '' ? `${whole} USDC` : `${whole}.${frac.padEnd(2, '0')} USDC`;
};

/** The short form of an address: the first 6 and the last 4 characters, with an ellipsis between. */
export function shortAddress(value: string): string {
  return value.length <= 10 ? value : `${value.slice(0, 6)}…${value.slice(-4)}`;
}

const LAB_NETWORK = 'eip155:84532';

/** The network name for people, with the chain id kept in brackets. Other values pass through. */
export function networkLabel(network: string): string {
  return network === LAB_NETWORK ? `Base Sepolia (${LAB_NETWORK})` : network;
}

// Static icons. Decorative, so each one is hidden from assistive technology. None loads anything.
const ICON_BOOK =
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 5.5h6a3 3 0 0 1 3 3v11a2 2 0 0 0-2-2H3zM21 5.5h-6a3 3 0 0 0-3 3v11a2 2 0 0 1 2-2h7z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
const ICON_OK =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="11" fill="currentColor"/><path d="M7 12.5l3.2 3.2L17 9" fill="none" stroke="#FBF8F2" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_DENIED =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="11" fill="currentColor"/><path d="M8 8l8 8M16 8l-8 8" fill="none" stroke="#FBF8F2" stroke-width="2.4" stroke-linecap="round"/></svg>';
/** A small Ghost: the shape of docs/design/ghost/ghost.svg with flat fills. */
const GHOST_SMALL =
  '<svg class="ghost" viewBox="0 0 96 96" aria-hidden="true" focusable="false"><path fill="#EFEAF9" d="M14 44A34 34 0 0 1 82 44V76Q82 86 74 84Q68 82 64 86Q58 92 52 86Q48 82 44 86Q38 92 32 86Q28 82 22 84Q14 86 14 76Z"/><ellipse fill="#1B1026" cx="38" cy="45" rx="4.6" ry="5.8"/><ellipse fill="#1B1026" cx="58" cy="45" rx="4.6" ry="5.8"/><path d="M43 57q5 5 10 0" fill="none" stroke="#1B1026" stroke-width="2.6" stroke-linecap="round"/></svg>';

function pageHtml(page: CatalogPage, price: number): string {
  return (
    `<article class="page">` +
    `<div class="page-head"><h3>${esc(page.title)}</h3><span class="price">${esc(usdcPageLabel(price))}</span></div>` +
    `<p>${esc(page.summary)}</p>` +
    `</article>`
  );
}

function shelfHtml(shelf: CatalogShelf, view: JudgesView): string {
  const pages = shelf.pages.map((p) => pageHtml(p, view.pagePrice)).join('');
  const waiting = shelf.notYetOnShelf
    .map(
      (p) =>
        `<article class="page"><h3>${esc(p.title)}</h3><p class="locked">Not yet on the shelf.</p></article>`,
    )
    .join('');
  const unserved =
    shelf.pages.length > 0 ? '' : `<p class="locked">The notebook for this shelf is not served yet.</p>`;
  return (
    `<section class="shelf">` +
    `<div class="card-head"><h2>${esc(shelf.title)}</h2>` +
    `<span class="shelf-price">${esc(`Shelf · ${usdcPageLabel(view.notebookPrice)}`)}</span></div>` +
    unserved +
    pages +
    waiting +
    `</section>`
  );
}

function shelfName(slug: string, shelves: readonly CatalogShelf[]): string | undefined {
  return shelves.find((s) => s.slug === slug)?.title;
}

/** `2026-10-31 12:04 UTC` inside a time element. Nothing for a time the Date type cannot hold. */
function whenHtml(at: number): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  const iso = d.toISOString();
  return `<time datetime="${esc(iso)}">${esc(iso.slice(0, 16).replace('T', ' '))} UTC</time>`;
}

function logRow(e: LogEntry, shelves: readonly CatalogShelf[]): string {
  const accepted = e.outcome === 'accepted';
  const name = shelfName(e.shelf, shelves) ?? 'Library';
  const line = accepted
    ? e.kind === 'notebook'
      ? `Lent the whole ${name} shelf`
      : `Lent a page from ${name}`
    : e.code !== undefined
      ? REJECTION_MESSAGES[e.code]
      : 'Turned away.';
  const meta = [
    accepted || e.code === undefined ? '' : esc(e.code),
    e.approved ? 'owner approved' : '',
    whenHtml(e.at),
  ].filter((part) => part !== '');
  const amount = accepted && e.amount > 0 ? usdcPageLabel(e.amount) : '-';
  return (
    `<li class="${accepted ? 'accepted' : 'rejected'}">` +
    `<span class="mark ${accepted ? 'ok' : 'denied'}">${accepted ? ICON_OK : ICON_DENIED}</span>` +
    `<div class="row-body"><p class="line">${esc(line)}</p><p class="meta">${meta.join(' · ')}</p></div>` +
    `<span class="amount">${esc(amount)}</span>` +
    `</li>`
  );
}

/** Builds the Library home page. Static markup, no script, no image, no external request. */
export function renderJudgesPage(view: JudgesView): string {
  const desk =
    view.log.length === 0
      ? `<p class="empty">Nothing yet. The ghost librarian is waiting at the desk.</p>`
      : `<ul class="log">${view.log.map((e) => logRow(e, view.shelves)).join('')}</ul>`;
  return (
    `<!doctype html>` +
    `<html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>The Lab Library</title>` +
    `<link rel="stylesheet" href="/static/theme.css">` +
    `</head><body>` +
    `<header class="band"><div class="band-inner">` +
    `<p class="kicker">${ICON_BOOK}<span>MEMBERS' READING ROOM</span></p>` +
    `<h1>The Lab Library</h1>` +
    `<p class="lede">Field notes for people who build with AI agents. Agents may read here if their owner signed for them.</p>` +
    `<p class="pill">${GHOST_SMALL}<span>Verified by Trick or Trust</span></p>` +
    `</div></header>` +
    `<main>` +
    `<div class="art-slot" id="art-slot" role="presentation"></div>` +
    `<p class="notice">Testnet only. Prices are in test USDC with no value.</p>` +
    `<section class="card" aria-labelledby="desk-title">` +
    `<div class="card-head"><h2 id="desk-title">At the desk today</h2><span class="card-hint">newest first</span></div>` +
    desk +
    `</section>` +
    view.shelves.map((s) => shelfHtml(s, view)).join('') +
    `<details class="card"><summary>Technical details</summary>` +
    `<dl class="facts">` +
    `<dt>Library origin</dt><dd>${esc(view.origin)}</dd>` +
    `<dt>Network</dt><dd>${esc(networkLabel(view.network))}</dd>` +
    `<dt>Asset</dt><dd>${esc(`USDC · ${shortAddress(view.asset)}`)}</dd>` +
    `</dl></details>` +
    `</main></body></html>`
  );
}
