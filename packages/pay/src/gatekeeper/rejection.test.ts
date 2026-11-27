// Pins the pay copy of the closed rejection-code list to the Gatekeeper's own list (gatekeeper Requirement 9.1).
// packages cannot import from apps, so the Gatekeeper source is read as text.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GATEKEEPER_REJECTION_CODES } from './rejection.js';

describe('GATEKEEPER_REJECTION_CODES', () => {
  it('matches REJECTION_CODES in apps/gatekeeper/src/reject.ts, in order', () => {
    const path = fileURLToPath(new URL('../../../../apps/gatekeeper/src/reject.ts', import.meta.url));
    const source = readFileSync(path, 'utf8');
    const block = /export const REJECTION_CODES = \[([\s\S]*?)\] as const;/.exec(source);
    expect(block).not.toBeNull();
    const codes = [...(block?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThan(0);
    expect(codes).toEqual([...GATEKEEPER_REJECTION_CODES]);
  });
});
