// agent-payments task 4.1 (Requirements 1.6, 1.8): every package.json of this spec has exact versions only,
// and the pay package pins the exact stack the steering names.
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readRepoFile, REPO_ROOT } from './testing/repo-root.js';

const MANIFESTS = [
  'packages/pay/package.json',
  'packages/seal/package.json',
  'packages/guard/package.json',
  'apps/wallet/package.json',
  'tools/mcp-probe/package.json',
] as const;

const SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?$/;
const WORKSPACE = 'workspace:*';

type Manifest = Record<string, unknown> & { pnpm?: { overrides?: Record<string, string> } };

function readManifest(path: string): Manifest {
  return JSON.parse(readRepoFile(path)) as Manifest;
}

function declared(manifest: Manifest): [string, string, string][] {
  const out: [string, string, string][] = [];
  for (const section of SECTIONS) {
    const entries = manifest[section];
    if (typeof entries !== 'object' || entries === null) continue;
    for (const [name, version] of Object.entries(entries as Record<string, unknown>)) {
      out.push([section, name, String(version)]);
    }
  }
  for (const [name, version] of Object.entries(manifest.pnpm?.overrides ?? {})) {
    out.push(['pnpm.overrides', name, String(version)]);
  }
  return out;
}

describe('exact versions only', () => {
  for (const path of MANIFESTS) {
    it(`${path} has no range, tag or latest`, () => {
      expect(existsSync(`${REPO_ROOT}${path}`)).toBe(true);
      const offenders = declared(readManifest(path)).filter(
        ([, , version]) => !(EXACT.test(version) || version === WORKSPACE),
      );
      expect(offenders).toEqual([]);
    });
  }
});

describe('pay package pins', () => {
  const pay = readManifest('packages/pay/package.json');
  const pins = (section: string): Record<string, string> => (pay[section] ?? {}) as Record<string, string>;

  it('names the package and the ttt-pay bin', () => {
    expect(pay['name']).toBe('@trick-or-trust/pay');
    expect(pay['bin']).toEqual({ 'ttt-pay': './dist/bin/ttt-pay.js' });
  });

  it('pins the x402 stack, viem and the MCP SDK exactly', () => {
    const dependencies = pins('dependencies');
    expect(dependencies['@x402/core']).toBe('2.31.0');
    expect(dependencies['@x402/evm']).toBe('2.31.0');
    expect(dependencies['@x402/fetch']).toBe('2.31.0');
    expect(dependencies['viem']).toBe('2.58.0');
    expect(dependencies['@modelcontextprotocol/sdk']).toBe('1.32.2');
  });

  it('uses the same zod version as the probe tool', () => {
    expect(pins('dependencies')['zod']).toBe(
      ((readManifest('tools/mcp-probe/package.json')['dependencies'] ?? {}) as Record<string, string>)['zod'],
    );
  });

  it('depends on the Seal and the Guard through the workspace', () => {
    expect(pins('dependencies')['@trick-or-trust/seal']).toBe(WORKSPACE);
    expect(pins('dependencies')['@trick-or-trust/guard']).toBe(WORKSPACE);
  });

  it('uses the same dev tools as the Guard', () => {
    const guard = (readManifest('packages/guard/package.json')['devDependencies'] ?? {}) as Record<string, string>;
    const dev = pins('devDependencies');
    for (const name of ['@types/node', 'fast-check', 'typescript', 'vitest']) {
      expect(dev[name]).toBe(guard[name]);
    }
  });

  it('adds no dependency the plan does not name', () => {
    expect(Object.keys(pins('dependencies')).sort()).toEqual([
      '@modelcontextprotocol/sdk',
      '@trick-or-trust/guard',
      '@trick-or-trust/revocation',
      '@trick-or-trust/seal',
      '@x402/core',
      '@x402/evm',
      '@x402/fetch',
      'viem',
      'zod',
    ]);
  });

  it('runs the test script once (no watch mode)', () => {
    const scripts = pay['scripts'] as Record<string, string>;
    expect(scripts['test']).toBe('vitest --run');
    expect(scripts['typecheck']).toBe('tsc --noEmit');
    expect(scripts['build']).toBe('tsc --noEmitOnError');
  });
});

describe('the pay pins agree with the steering', () => {
  it('tech.md names the same exact versions', () => {
    const tech = readRepoFile('.kiro/steering/tech.md');
    const dependencies = readManifest('packages/pay/package.json')['dependencies'] as Record<string, string>;
    expect(tech).toContain(`**${dependencies['@x402/core']}**`);
    expect(tech).toContain(`\`viem\` **${dependencies['viem']}**`);
  });
});

