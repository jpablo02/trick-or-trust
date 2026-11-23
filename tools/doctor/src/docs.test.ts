// The setup docs must lead with the Doctor, explain the traps it reports, and hold no secret.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { detectSecretKinds } from './secret-patterns.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), 'utf8');

const guide = read('docs/local-e2e.md');
const readme = read('README.md');
const usage = read('docs/kiro-usage.md');

describe('docs/local-e2e.md', () => {
  it('starts with the Doctor step', () => {
    const headings = guide.split(/\r?\n/).filter((l) => l.startsWith('#'));
    expect(headings[0]).toMatch(/^# /);
    expect(headings[1]).toMatch(/doctor/i);
    const firstBlock = guide.slice(0, guide.indexOf('\n## 1.'));
    expect(firstBlock).toContain('pnpm ttt-doctor');
  });

  it('repeats the Doctor after each numbered setup step', () => {
    const sections = guide.split(/^## (?=\d+\. )/m).slice(1);
    expect(sections.length).toBeGreaterThanOrEqual(10);
    for (const section of sections) {
      expect(section.split(/\r?\n/)[0]).toBeTruthy();
      expect(section).toContain('pnpm ttt-doctor');
    }
  });

  it('has the three-DID table headings', () => {
    expect(guide).toMatch(/\| Owner DID \|/);
    expect(guide).toMatch(/\| Agent DID \|/);
    expect(guide).toMatch(/\| Registry issuer DID \|/);
    expect(guide).toMatch(/\| DID \| What it identifies \| Where it is shown \| Where to copy it \|/);
  });

  it('mentions the Edge PIN and PRF', () => {
    expect(guide).toMatch(/Edge/);
    expect(guide).toMatch(/PIN/);
    expect(guide).toMatch(/PRF/);
  });

  it('tells the reader to send a new message before reading the chat id', () => {
    expect(guide).toMatch(/Send your bot a new message/);
    expect(guide.indexOf('Send your bot a new message')).toBeLessThan(guide.indexOf('getUpdates'));
  });

  it('says Crew must be quit from the tray and started again', () => {
    expect(guide).toMatch(/quit Crew from the tray/i);
    expect(guide).toMatch(/start it again/i);
  });

  it('points to the real key script path, not apps/registry/scripts', () => {
    expect(guide).toContain('scripts/gen-registry-key.mjs');
    expect(guide).not.toContain('apps/registry/scripts');
  });

  it('has no line that matches a secret detector', () => {
    for (const line of guide.split(/\r?\n/)) {
      expect(detectSecretKinds(line)).toEqual([]);
    }
    expect(detectSecretKinds(guide)).toEqual([]);
  });
});

describe('README and Kiro usage docs', () => {
  it('root README mentions the Doctor and that pnpm doctor is a built-in pnpm command', () => {
    expect(readme).toContain('pnpm ttt-doctor');
    expect(readme).toMatch(/`pnpm doctor` is a built-in pnpm command/);
  });

  it('docs/kiro-usage.md mentions the Doctor', () => {
    expect(usage).toMatch(/Doctor/);
    expect(usage).toContain('pnpm ttt-doctor');
  });
});
