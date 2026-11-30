// Structure rules of the pay package (agent-payments Requirements 6.7, 7.11, 18.8, 18.9; structure.md).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('.', import.meta.url));

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const all = walk(SRC).filter((path) => path.endsWith('.ts'));
const isTest = (path: string): boolean => /\.test\.ts$/.test(path) || relative(SRC, path).split(/[\\/]/)[0] === 'testing' || path.endsWith('repo-root.ts');
const production = all.filter((path) => !isTest(path));
const read = (path: string): string => readFileSync(path, 'utf8');
const name = (path: string): string => relative(SRC, path).replaceAll('\\', '/');

describe('production code of the pay package', () => {
  it('has production files to check', () => {
    expect(production.length).toBeGreaterThan(10);
  });

  it('imports only the Seal, the Guard exports, the x402 stack, viem, the MCP SDK, zod and node: modules', () => {
    const allowed = /^(?:\.{1,2}\/|node:|@trick-or-trust\/seal$|@trick-or-trust\/guard(?:\/wire)?$|@trick-or-trust\/revocation$|@x402\/(?:core|evm|fetch)(?:\/[a-z-]+)*$|viem(?:\/accounts)?$|@modelcontextprotocol\/sdk\/[a-z/.]+\.js$|zod$)/;
    for (const path of production) {
      for (const match of read(path).matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)) {
        const specifier = match[1] as string;
        expect(allowed.test(specifier), `${name(path)} imports ${specifier}`).toBe(true);
      }
    }
  });

  it('never reaches into the Guard or the Seal by path, and never imports an app', () => {
    for (const path of production) {
      const text = read(path);
      expect(text, name(path)).not.toMatch(/['"][^'"]*(?:packages\/(?:guard|seal)|\/dist\/|\/apps\/|apps\/(?:wallet|registry|relay))[^'"]*['"]/);
    }
  });

  it('keeps key material in pay-key.ts and signer.ts only', () => {
    // push-store.ts holds the agent's VAPID key pair (Web Push), not the Ethereum payer key.
    const allowedFiles = new Set(['pay-key.ts', 'signer.ts', 'push-store.ts']);
    for (const path of production) {
      if (allowedFiles.has(name(path))) continue;
      const text = read(path);
      expect(text, name(path)).not.toMatch(/privateKeyToAccount|generatePrivateKey|privateKey\b/);
    }
  });

  it('prints nothing outside the bin entry (no console, no direct stream write)', () => {
    for (const path of production) {
      if (name(path).startsWith('bin/')) continue;
      expect(read(path), name(path)).not.toMatch(/\bconsole\.|process\.(?:stdout|stderr)\.write/);
    }
  });

  it('holds no mainnet network, token, RPC or facilitator identifier, and no npx', () => {
    const forbidden = [
      /eip155:8453\b/,
      /eip155:1\b/,
      /0x833589fcd6edb6e08f4c7c32d4f71b54bda02913/i,
      /mainnet/i,
      /api\.cdp\.coinbase\.com/,
      /base\.org/,
      /\bnpx\b/,
    ];
    for (const path of production) {
      const text = read(path);
      for (const pattern of forbidden) expect(text, `${name(path)} ${pattern}`).not.toMatch(pattern);
    }
  });

  it('uses no floating point arithmetic on amounts', () => {
    for (const path of production) {
      expect(read(path), name(path)).not.toMatch(/parseFloat|\.toFixed\(|Number\.parseFloat/);
    }
  });

  it('makes no LLM call', () => {
    for (const path of production) {
      expect(read(path), name(path)).not.toMatch(/openai|anthropic|bedrock|generateText|chat\.completions/i);
    }
  });
});

describe('the Seal and the Guard sources', () => {
  it('do not import the pay package', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    for (const pkg of ['seal', 'guard']) {
      for (const path of walk(join(root, pkg, 'src')).filter((p) => p.endsWith('.ts'))) {
        // Only an import or a re-export can make the Guard or the Seal depend on the pay package. A fixture that names
        // the pay bin path as text (the hooks checker tests do) is not a dependency.
        for (const match of read(path).matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
          expect(match[1], `${pkg}/${relative(join(root, pkg, 'src'), path)}`).not.toMatch(/@trick-or-trust\/pay|packages\/pay|\/pay\/(?:src|dist)\//);
        }
      }
    }
  });
});
