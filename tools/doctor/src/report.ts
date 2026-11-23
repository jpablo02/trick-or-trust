/**
 * Report writer: formats Status_Lines and Fix_Lines, counts the summary, and runs the
 * output gate that hides anything that contains a registered secret or looks like one.
 * Pure except for `writeReport`, which prints through injected writers.
 */
import { MESSAGES } from './safe.js';
import type { CheckResult, SecretRegistry, Status } from './types.js';

/** A line sink. The edge (`main.ts`) passes `process.stdout`/`process.stderr` adapters. */
export type Writer = (line: string) => void;

export const WINDOW_SIZE = 8;
const STATUS_LABEL: Readonly<Record<Status, string>> = {
  ok: 'OK',
  fail: 'FAIL',
  warn: 'WARN',
  skip: 'SKIP',
};
const STATUS_WIDTH = 6; // "FAIL  "
const INDENT = ' '.repeat(STATUS_WIDTH);

// ---------------------------------------------------------------------------
// Secret registry
// ---------------------------------------------------------------------------

/** Stores every 8-character window of every added value. Shorter values are ignored. */
export function createSecretRegistry(): SecretRegistry {
  const set = new Set<string>();
  return {
    add(value: string): void {
      if (typeof value !== 'string') return;
      for (let i = 0; i + WINDOW_SIZE <= value.length; i++) {
        set.add(value.slice(i, i + WINDOW_SIZE));
      }
    },
    windows: (): ReadonlySet<string> => set,
  };
}

// ---------------------------------------------------------------------------
// Secret-shape detection (minimal, local; later tasks may unify with secret-patterns.ts)
// ---------------------------------------------------------------------------

const SHAPES: readonly RegExp[] = [
  // private member `d` of a P-256 JWK (plain or with escaped quotes)
  /[\\"']d[\\"']\s*:\s*[\\"']*[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/,
  // Telegram bot token
  /(?<![A-Za-z0-9_-])\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/,
  // GitHub client secret (40 hex characters)
  /(?<![0-9A-Fa-f])[0-9a-f]{40}(?![0-9A-Fa-f])/,
];

export function isSecretShaped(text: string): boolean {
  return SHAPES.some((re) => re.test(text));
}

function hasRegisteredWindow(text: string, secrets: SecretRegistry): boolean {
  const windows = secrets.windows();
  if (windows.size === 0) return false;
  for (let i = 0; i + WINDOW_SIZE <= text.length; i++) {
    if (windows.has(text.slice(i, i + WINDOW_SIZE))) return true;
  }
  return false;
}

/** True when the text must not be printed. */
export function isUnsafe(text: string, secrets: SecretRegistry): boolean {
  return hasRegisteredWindow(text, secrets) || isSecretShaped(text);
}

/** Replaces the whole text with the hidden message when it is unsafe. */
export function gateText(text: string, secrets: SecretRegistry): string {
  return isUnsafe(text, secrets) ? MESSAGES.hidden : text;
}

/**
 * Gate for free-standing lines (usage, fatal messages): an unsafe line is replaced whole.
 */
export function gate(lines: readonly string[], secrets: SecretRegistry): readonly string[] {
  return lines.map((line) => gateText(line, secrets));
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/**
 * One Status_Line, then the Fix_Line (when present), then the item sub-lines.
 * The Fix_Line is always directly under the Status_Line.
 */
export function formatResult(r: CheckResult): readonly string[] {
  const label = STATUS_LABEL[r.status].padEnd(STATUS_WIDTH);
  const lines: string[] = [`${label}${r.name}  ${r.detail}`];
  if (r.fix !== undefined) lines.push(`${INDENT}fix: ${r.fix}`);
  for (const item of r.items ?? []) lines.push(`${INDENT}${item}`);
  return lines;
}

export function formatSummary(results: readonly CheckResult[]): string {
  let ok = 0;
  let warn = 0;
  let fail = 0;
  for (const r of results) {
    if (r.status === 'ok') ok++;
    else if (r.status === 'warn') warn++;
    else if (r.status === 'fail') fail++;
  }
  return `Summary: ${ok} OK, ${warn} WARN, ${fail} FAIL`;
}

/**
 * Gates each part of a result separately, so a hidden detail keeps its status and name.
 * An unsafe name or fix is replaced as well.
 */
function gateResult(r: CheckResult, secrets: SecretRegistry): CheckResult {
  const g = (s: string): string => gateText(s, secrets);
  return {
    ...r,
    name: g(r.name),
    detail: g(r.detail) as CheckResult['detail'],
    ...(r.fix !== undefined ? { fix: g(r.fix) as NonNullable<CheckResult['fix']> } : {}),
    ...(r.items !== undefined
      ? { items: r.items.map((i) => g(i) as CheckResult['detail']) }
      : {}),
  };
}

/** Prints every result (gated), then the summary line, through the injected writers. */
export function writeReport(
  results: readonly CheckResult[],
  secrets: SecretRegistry,
  out: Writer,
  _err?: Writer,
): void {
  for (const r of results) {
    for (const line of formatResult(gateResult(r, secrets))) out(line);
  }
  out(formatSummary(results));
}
