/**
 * Content-Security-Policy builder (Requirements 3.4, 3.5). Pure: no I/O, no environment access.
 * Production policy: scripts and every asset type only from the Wallet origin, `connect-src` limited
 * to the Wallet origin, the built-in explorer that serves the agent's pocket, the Registry origin and the
 * configured demo hosts, no `unsafe-eval`.
 */
import { BASE_SEPOLIA_EXPLORER_ORIGIN, parseHostOrigin } from '../src/hosts.js';

export interface CspInput {
  /** Absolute origin of the Registry (`VITE_REGISTRY_ORIGIN`). Empty means not configured: no Registry origin is listed. */
  readonly registryOrigin: string;
  /** Demo counterparty origins (`VITE_DEMO_HOSTS`, already split). */
  readonly demoHosts: readonly string[];
  /** Dev server: allows the HMR websocket and the inline React Refresh preamble. */
  readonly dev: boolean;
}

export class CspConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CspConfigError';
  }
}

/** Splits and validates a comma-separated host list. Empty entries are ignored. Throws `CspConfigError`. */
export function parseDemoHosts(raw: string | undefined, dev: boolean): string[] {
  if (raw === undefined || raw.trim() === '') return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const entry = part.trim();
    if (entry === '') continue;
    const parsed = parseHostOrigin(entry, dev);
    if (!parsed.ok) throw new CspConfigError(`VITE_DEMO_HOSTS entry "${entry}" is invalid: ${parsed.error}`);
    out.push(parsed.value);
  }
  return out;
}

/** Validates the Registry origin and returns its normalized form, or '' when unset. Throws `CspConfigError`. */
export function parseRegistryOrigin(raw: string | undefined, dev: boolean): string {
  if (raw === undefined || raw.trim() === '') return '';
  const parsed = parseHostOrigin(raw ?? '', dev);
  if (!parsed.ok) throw new CspConfigError(`VITE_REGISTRY_ORIGIN is invalid: ${parsed.error}`);
  return parsed.value;
}

/** Returns the policy string. Validates every origin again, so unsafe values never reach a directive. */
export function buildCsp(input: CspInput): string {
  const registry = parseRegistryOrigin(input.registryOrigin, input.dev);
  const hosts = input.demoHosts.map((h) => {
    const parsed = parseHostOrigin(h, input.dev);
    if (!parsed.ok) throw new CspConfigError(`Demo host "${h}" is invalid: ${parsed.error}`);
    return parsed.value;
  });
  const connect = ["'self'", BASE_SEPOLIA_EXPLORER_ORIGIN, ...(registry === '' ? [] : [registry]), ...hosts];
  if (input.dev) connect.push('ws://localhost:*', 'http://localhost:*');
  const unique = (xs: string[]) => [...new Set(xs)];
  const directives: [string, string[]][] = [
    ['default-src', ["'none'"]],
    // React Refresh injects an inline preamble in dev only.
    ['script-src', input.dev ? ["'self'", "'unsafe-inline'"] : ["'self'"]],
    ['connect-src', unique(connect)],
    ['img-src', ["'self'"]],
    // Vite injects <style> tags in dev only.
    ['style-src', input.dev ? ["'self'", "'unsafe-inline'"] : ["'self'"]],
    ['font-src', ["'self'"]],
    ['manifest-src', ["'self'"]],
    ['worker-src', ["'self'"]],
    ['media-src', ["'self'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'self'"]],
  ];
  return directives.map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
}
