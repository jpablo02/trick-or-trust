// Test-only helper: reads a committed example file from the checkout.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** `rel` is relative to the repository root (tools/doctor/src/testing -> ../../../..). */
export function readExample(rel: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../../${rel}`, import.meta.url)), 'utf8');
}
