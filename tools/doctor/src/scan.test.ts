import { describe, expect, it } from 'vitest';
import { MESSAGES } from './safe.js';
import { isScannable, scanFiles } from './scan.js';
import { createFakeFs, createFakeGit } from './testing/fakes.js';
import { fakeGithubSecret, fakeGithubSecretAssignment, fakeTelegramToken } from './testing/secrets.js';

const ROOT = 'C:/repo';

describe('scan', () => {
  it('git unavailable: listing is undefined, nothing is scanned, and the WARN message is the fixed text', async () => {
    const git = createFakeGit();
    const files = await git.listFiles(ROOT);
    expect(files).toBeUndefined();
    // Fixed message used for the WARN: no placeholders, no variable parts.
    expect(MESSAGES.noGit).toBe('git is not available or this is not a git work tree');
    expect(MESSAGES.noGit).not.toMatch(/[{}<>]/);
  });

  it('prints only path and kind for a finding', async () => {
    const token = fakeTelegramToken(7);
    const secret = fakeGithubSecret(11);
    const fs = createFakeFs({
      files: {
        [`${ROOT}/notes/a.txt`]: `bot=${token}\nmore text\n`,
        [`${ROOT}/notes/b.txt`]: `${fakeGithubSecretAssignment(11)}\n`,
      },
    });
    const findings = await scanFiles({ fs }, ROOT, ['notes/a.txt', 'notes/b.txt']);
    expect(findings).toEqual([
      { path: 'notes/a.txt', kind: 'telegram-bot-token' },
      { path: 'notes/b.txt', kind: 'github-client-secret' },
    ]);
    for (const f of findings) expect(Object.keys(f).sort()).toEqual(['kind', 'path']);
    const rendered = JSON.stringify(findings);
    expect(rendered).not.toContain(token);
    expect(rendered).not.toContain(secret);
  });

  it('an empty REGISTRY_KEY= in .env.example is not a finding', async () => {
    const fs = createFakeFs({
      files: { [`${ROOT}/apps/registry/.env.example`]: '# registry\nREGISTRY_KEY=\nGITHUB_CLIENT_SECRET=\n' },
    });
    expect(await scanFiles({ fs }, ROOT, ['apps/registry/.env.example'])).toEqual([]);
  });

  it('only the known seal fixture directory is skipped', async () => {
    expect(isScannable('packages/seal/src/testing/fixtures/node-baseline.json', 10)).toBe(false);
    expect(isScannable('packages/seal/src/testing/fixtures/sub/a.json', 10)).toBe(false);
    expect(isScannable('fixtures/a.json', 10)).toBe(true);
    expect(isScannable('x/fixtures/k.txt', 10)).toBe(true);
    expect(isScannable('packages/guard/src/testing/fixtures/k.json', 10)).toBe(true);
    expect(isScannable('packages/seal/src/testing/fixtures-extra/k.json', 10)).toBe(true);
    expect(isScannable('packages/seal/src/fixtures.json', 10)).toBe(true);
    expect(isScannable('docs/my-fixtures/a.json', 10)).toBe(true);
  });

  it('a secret in any other fixtures folder is reported', async () => {
    const token = fakeTelegramToken(5);
    const fs = createFakeFs({
      files: {
        [`${ROOT}/x/fixtures/k.txt`]: `bot=${token}\n`,
        [`${ROOT}/packages/seal/src/testing/fixtures/k.txt`]: `bot=${token}\n`,
      },
    });
    expect(
      await scanFiles({ fs }, ROOT, ['x/fixtures/k.txt', 'packages/seal/src/testing/fixtures/k.txt']),
    ).toEqual([{ path: 'x/fixtures/k.txt', kind: 'telegram-bot-token' }]);
  });

  it('a bare 40-hex value is not a finding', async () => {
    const fs = createFakeFs({
      files: {
        [`${ROOT}/docs/hash.md`]: `commit ${fakeGithubSecret(3)}\n`,
        [`${ROOT}/docs/other.txt`]: fakeGithubSecret(4),
      },
    });
    expect(await scanFiles({ fs }, ROOT, ['docs/hash.md', 'docs/other.txt'])).toEqual([]);
  });
});
