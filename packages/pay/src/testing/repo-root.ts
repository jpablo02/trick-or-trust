// Test support only: locates the repository root from this package (packages/pay/src -> root).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

export function readRepoFile(relative: string): string {
  return readFileSync(new URL(relative, new URL('../../../../', import.meta.url)), 'utf8');
}

