// Guard: no file under tools/doctor (tests and fixtures included) may contain a Secret_Literal.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { detectSecretKinds } from './secret-patterns.js';
import { fakeGithubSecretAssignment, fakePrivateJwkText, fakeTelegramToken } from './testing/secrets.js';

const DOCTOR_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIPPED_DIRS = new Set(['node_modules', 'dist']);

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) out.push(...walk(join(dir, entry.name)));
    } else if (entry.isFile()) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

describe('Doctor source secret guard', () => {
  it('finds no secret-shaped value in any file under tools/doctor', () => {
    const files = walk(DOCTOR_ROOT);
    expect(files.length).toBeGreaterThan(0);
    expect(files.some((f) => f.endsWith('secrets.guard.test.ts'))).toBe(true);
    const flagged: string[] = [];
    for (const file of files) {
      const kinds = detectSecretKinds(readFileSync(file, 'utf8'));
      if (kinds.length > 0) flagged.push(`${relative(DOCTOR_ROOT, file)}: ${kinds.join(', ')}`);
    }
    expect(flagged).toEqual([]);
  });

  it('detects generated known-bad samples (detectors are not vacuous)', () => {
    expect(detectSecretKinds(fakeTelegramToken(1)).length).toBeGreaterThan(0);
    expect(detectSecretKinds(fakeGithubSecretAssignment(2)).length).toBeGreaterThan(0);
    expect(detectSecretKinds(fakePrivateJwkText(3)).length).toBeGreaterThan(0);
  });
});
