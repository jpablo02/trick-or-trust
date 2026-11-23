/** Repository secret scan. Output is path and kind only. */

import type { Ports } from './ports.js';
import { detectSecretKinds, type SecretKind } from './secret-patterns.js';

export const MAX_SCAN_BYTES = 1024 * 1024;

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

/** The only directory of deterministic throwaway test keys. Any other ixtures folder is scanned. */
export const ALLOWED_FIXTURE_DIRS: readonly string[] = ['packages/seal/src/testing/fixtures'];


export interface ScanFinding {
  readonly path: string;
  readonly kind: SecretKind;
}

export function isScannable(relPath: string, sizeBytes: number): boolean {
  if (sizeBytes > MAX_SCAN_BYTES) return false;
  const segments = relPath.split(/[\\/]/);
  if (segments.some((s) => s === 'node_modules' || s === 'dist')) return false;
  const normalized = segments.join('/');
  if (ALLOWED_FIXTURE_DIRS.some((d) => normalized.startsWith(`${d}/`))) return false;
  return !TEST_FILE.test(relPath);
}

export async function scanFiles(
  ports: Pick<Ports, 'fs'>,
  root: string,
  files: readonly string[],
): Promise<readonly ScanFinding[]> {
  const findings: ScanFinding[] = [];
  const base = root.replace(/[\\/]+$/, '');
  for (const rel of files) {
    if (!isScannable(rel, 0)) continue;
    const read = await ports.fs.readText(`${base}/${rel}`, MAX_SCAN_BYTES);
    if (read.kind !== 'ok') continue; // missing, too_large, not_utf8, error: skipped
    for (const kind of detectSecretKinds(read.text)) findings.push({ path: rel, kind });
  }
  return findings;
}
