import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// Every package.json this spec creates or changes. A missing file is skipped.
const MANIFESTS = [
  'packages/revocation/package.json',
  'packages/seal/package.json',
  'packages/pay/package.json',
  'apps/gatekeeper/package.json',
  'apps/registry/package.json',
  'apps/wallet/package.json',
];

const DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;
const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

type Manifest = Partial<Record<(typeof DEP_FIELDS)[number], Record<string, string>>> & {
  scripts?: Record<string, string>;
};

const present = MANIFESTS.filter((m) => existsSync(join(root, m)));

describe('supply chain of the gatekeeper spec', () => {
  it('finds the revocation manifest', () => {
    expect(present).toContain('packages/revocation/package.json');
  });

  for (const rel of present) {
    const pkg = JSON.parse(readFileSync(join(root, rel), 'utf8')) as Manifest;

    it(`${rel}: exact versions only (workspace:* allowed)`, () => {
      for (const field of DEP_FIELDS) {
        for (const [name, version] of Object.entries(pkg[field] ?? {})) {
          const ok = version === 'workspace:*' || EXACT.test(version);
          expect(ok, `${field}.${name} = ${version}`).toBe(true);
        }
      }
    });

    it(`${rel}: no npx in scripts`, () => {
      for (const [name, cmd] of Object.entries(pkg.scripts ?? {})) {
        expect(/\bnpx\b/.test(cmd), `scripts.${name}`).toBe(false);
      }
    });
  }

  it('the revocation package depends on the Seal only among workspace packages', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'packages/revocation/package.json'), 'utf8')) as Manifest;
    const internal = Object.keys(pkg.dependencies ?? {}).filter((n) => n.startsWith('@trick-or-trust/'));
    expect(internal).toEqual(['@trick-or-trust/seal']);
  });
});
