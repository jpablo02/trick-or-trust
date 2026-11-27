import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Property 17 (Bug Condition): the Library's data directory is ignored by Git.
// Validates: Requirements 1.1, 2.1

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

const git = spawnSync('git', ['--version'], { encoding: 'utf8' });
const gitAvailable = git.status === 0;
if (!gitAvailable) {
  console.warn('repo-files.test: git is not available, the ignore-rule checks are skipped.');
}

/** `git check-ignore -q`: exit 0 = ignored, 1 = not ignored, anything else = error. */
const checkIgnore = (path: string): number | null =>
  spawnSync('git', ['check-ignore', '-q', path], { cwd: REPO_ROOT, encoding: 'utf8' }).status;

describe.skipIf(!gitAvailable)('gatekeeper data directory ignore rule (finding 1)', () => {
  it('ignores apps/gatekeeper/data/ledger.json', () => {
    expect(checkIgnore('apps/gatekeeper/data/ledger.json')).toBe(0);
  });
});

// Property 17 (Preservation): other paths keep their ignore status.
// Validates: Requirements 3.1
describe.skipIf(!gitAvailable)('other ignore rules stay as they are (finding 1 preservation)', () => {
  it.each([
    '.kiro/specs/x.md',
    '.kiro/steering/x.md',
    'apps/gatekeeper/src/index.ts',
    'apps/gatekeeper/.env.example',
    'apps/gatekeeper/content/lab-notes/x.md',
  ])('does not ignore %s', (path) => {
    expect(checkIgnore(path)).toBe(1);
  });

  it.each([
    'apps/registry/data/x',
    'apps/gatekeeper/.env',
    'apps/gatekeeper/dist/x.js',
    'guard.env',
  ])('still ignores %s', (path) => {
    expect(checkIgnore(path)).toBe(0);
  });
});