/**
 * The one stylesheet of the judges page (Requirement 10.6).
 * CSS custom properties for color, spacing and type. No url(), no @import, no font file.
 * The `.art-slot` region is left for the later design spec.
 */
export const THEME_CSS = `:root {
  --color-bg: #1b1423;
  --color-surface: #2a2036;
  --color-text: #f3ecf7;
  --color-muted: #b9aac6;
  --color-accent: #ff9f1c;
  --color-ok: #7bd88f;
  --color-bad: #ff7b7b;
  --space-1: 0.25rem;
  --space-2: 0.5rem;
  --space-3: 1rem;
  --space-4: 2rem;
  --font-body: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --font-mono: ui-monospace, Menlo, Consolas, monospace;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-body);
  line-height: 1.5;
}

main { max-width: 52rem; margin: 0 auto; padding: var(--space-3); }

h1, h2, h3 { line-height: 1.2; }
h2 { color: var(--color-accent); margin-top: var(--space-4); }

.notice {
  border: 2px dashed var(--color-accent);
  padding: var(--space-2) var(--space-3);
  margin: var(--space-3) 0;
}

.art-slot {
  min-height: 4rem;
  margin: var(--space-3) 0;
}

.facts { margin: 0; }
.facts dt { color: var(--color-muted); }
.facts dd { margin: 0 0 var(--space-2) 0; font-family: var(--font-mono); overflow-wrap: anywhere; }

.shelf {
  background: var(--color-surface);
  border-radius: 0.5rem;
  padding: var(--space-3);
  margin: var(--space-3) 0;
}

.page {
  border-top: 1px solid var(--color-muted);
  padding: var(--space-2) 0;
}

.page p { margin: var(--space-1) 0; }

.price { color: var(--color-accent); font-family: var(--font-mono); }

.locked { color: var(--color-muted); font-style: italic; }

.sources { color: var(--color-muted); font-size: 0.9rem; margin: var(--space-1) 0; padding-left: var(--space-3); }

.log { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
.log th, .log td { text-align: left; padding: var(--space-1) var(--space-2); border-bottom: 1px solid var(--color-muted); overflow-wrap: anywhere; }
.log .accepted { color: var(--color-ok); }
.log .rejected { color: var(--color-bad); }

@media (max-width: 40rem) {
  main { padding: var(--space-2); }
  .log { font-size: 0.8rem; }
}
`;
