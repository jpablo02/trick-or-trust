/**
 * The one stylesheet of the Library home page (Requirement 10.6). A reading room: paper, ink and
 * deep green, serif headings and a sans body. CSS custom properties for color, spacing and type.
 * No url(), no @import, no font file, no animation. Fits a 360 px wide phone with no horizontal scroll.
 * The `.art-slot` region is hidden while it is empty.
 */
export const THEME_CSS = `:root {
  --color-bg: #F3EDE1;
  --color-surface: #FBF8F2;
  --color-text: #2A221B;
  --color-muted: #6E6152;
  --color-rule: #DCD2C1;
  --color-accent: #24564A;
  --color-brass: #A9813F;
  --color-ok: #2E7D4F;
  --color-bad: #B23A3A;
  --color-on-accent: #F3EDE1;
  --color-on-accent-soft: #CFE0D8;
  --space-1: 0.25rem;
  --space-2: 0.5rem;
  --space-3: 1rem;
  --space-4: 2rem;
  --font-body: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --font-serif: Georgia, "Iowan Old Style", "Times New Roman", serif;
  --font-mono: ui-monospace, Menlo, Consolas, monospace;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  min-width: 0;
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-body);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

main, .band-inner { max-width: 40rem; margin: 0 auto; }
main { padding: var(--space-3); }

h1, h2 { font-family: var(--font-serif); line-height: 1.2; font-weight: 700; }
h3 { font-size: 1rem; line-height: 1.3; margin: 0; }
h2 { margin: 0; font-size: 1.25rem; color: var(--color-text); }

.band { background: var(--color-accent); color: var(--color-on-accent); }
.band-inner { padding: var(--space-3) var(--space-3) 1.5rem; }
.kicker {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  font-size: 0.75rem;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--color-on-accent-soft);
}
.band h1 { margin: var(--space-2) 0; font-size: 2rem; color: var(--color-surface); }
.lede { margin: 0; color: var(--color-on-accent-soft); }
.pill {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  margin: var(--space-3) 0 0;
  padding: 0.3rem 0.75rem 0.3rem 0.4rem;
  border-radius: 999px;
  background: var(--color-surface);
  color: var(--color-accent);
  font-size: 0.8rem;
  font-weight: 700;
}
.icon { width: 1rem; height: 1rem; flex: none; }
.ghost { width: 1.25rem; height: 1.25rem; flex: none; }

.art-slot { margin: 0; }
.art-slot:empty { display: none; }

.notice {
  margin: var(--space-3) 0;
  padding: var(--space-2) var(--space-3);
  border: 2px dashed var(--color-brass);
  border-radius: 0.5rem;
  color: var(--color-muted);
  font-size: 0.9rem;
}

.card, .shelf {
  background: var(--color-surface);
  border: 1px solid var(--color-rule);
  border-radius: 0.75rem;
  padding: var(--space-3);
  margin: var(--space-3) 0;
}
.card-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--space-1) var(--space-2);
}
.shelf-price { font-size: 0.8rem; font-weight: 700; color: var(--color-muted); }
.card-hint { margin-left: auto; font-size: 0.8rem; color: var(--color-muted); }
.empty { margin: var(--space-2) 0 0; color: var(--color-muted); }

.log { list-style: none; margin: var(--space-2) 0 0; padding: 0; }
.log li {
  display: grid;
  grid-template-columns: 1.5rem minmax(0, 1fr) auto;
  gap: var(--space-2);
  align-items: start;
  padding: var(--space-2) 0;
}
.log li + li { border-top: 1px solid var(--color-rule); }
.log .mark { display: block; width: 1.5rem; height: 1.5rem; }
.log .mark svg { display: block; width: 100%; height: 100%; }
.log .mark.ok { color: var(--color-ok); }
.log .mark.denied { color: var(--color-bad); }
.log .line { margin: 0; font-size: 0.95rem; }
.log .meta { margin: 0.15rem 0 0; font-size: 0.8rem; color: var(--color-muted); }
.log .amount { font-family: var(--font-mono); font-size: 0.85rem; text-align: right; }

.page { padding: var(--space-2) 0; border-top: 1px solid var(--color-rule); }
.page-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--space-2);
}
.page-head > h3 { flex: 1 1 0; min-width: 0; }
.page p { margin: 0.25rem 0 0; font-size: 0.9rem; color: var(--color-muted); }

.price {
  flex: none;
  display: inline-block;
  padding: 0.1rem 0.5rem;
  border-radius: 0.35rem;
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-size: 0.8rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.locked { color: var(--color-muted); font-style: italic; font-size: 0.85rem; margin: 0.25rem 0 0; }

details > summary {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  cursor: pointer;
  list-style: none;
  font-family: var(--font-serif);
  font-size: 1.1rem;
  font-weight: 700;
}
details > summary::-webkit-details-marker { display: none; }
details > summary::before { content: "\\25B8"; flex: none; color: var(--color-accent); }
details[open] > summary::before { content: "\\25BE"; }
.facts { margin: var(--space-2) 0 0; }
.facts dt { margin-top: var(--space-2); font-size: 0.8rem; color: var(--color-muted); }
.facts dd { margin: 0; font-family: var(--font-mono); font-size: 0.85rem; overflow-wrap: anywhere; }
`;
