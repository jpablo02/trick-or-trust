import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const PKG = join(SRC, '..', 'package.json');

const isProductionSource = (file: string): boolean =>
  file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.endsWith('.fixture.ts');

const sources = readdirSync(SRC)
  .filter(isProductionSource)
  .map((file) => ({ file, text: readFileSync(join(SRC, file), 'utf8') }));

const moduleSpecifiers = (text: string): string[] => {
  const found: string[] = [];
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) for (const m of text.matchAll(re)) found.push(m[1] as string);
  return found;
};

// Known LLM client packages and endpoints.
const LLM = /(openai|anthropic|@aws-sdk\/client-bedrock|bedrock|@google\/generative-ai|google-genai|cohere|mistral|ollama|langchain|llamaindex|@ai-sdk|huggingface)/i;

describe('architecture (Requirements 1.8, 1.10, 20.7)', () => {
  it('scans a non-empty set of production sources', () => {
    expect(sources.length).toBeGreaterThan(0);
  });

  it('imports neither packages/pay nor packages/guard', () => {
    for (const { file, text } of sources) {
      for (const spec of moduleSpecifiers(text)) {
        expect(spec, `${file} imports ${spec}`).not.toMatch(/trick-or-trust\/(pay|guard)\b|packages\/(pay|guard)\b|\/(pay|guard)\/(src|dist)/);
      }
    }
  });

  it('does not declare pay or guard as a dependency', () => {
    const pkg = JSON.parse(readFileSync(PKG, 'utf8')) as Record<string, Record<string, string> | undefined>;
    const names = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((f) =>
      Object.keys(pkg[f] ?? {}),
    );
    expect(names).not.toContain('@trick-or-trust/pay');
    expect(names).not.toContain('@trick-or-trust/guard');
    expect(names).toContain('@trick-or-trust/seal');
  });

  it('imports the Seal only through the package entry point', () => {
    for (const { file, text } of sources) {
      for (const spec of moduleSpecifiers(text)) {
        if (spec.includes('trick-or-trust/seal') || /\bseal\b/.test(spec)) {
          expect(spec, `${file} imports ${spec}`).toBe('@trick-or-trust/seal');
        }
      }
    }
  });

  it('has no LLM client in dependencies or imports', () => {
    const pkg = JSON.parse(readFileSync(PKG, 'utf8')) as Record<string, Record<string, string> | undefined>;
    const names = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((f) =>
      Object.keys(pkg[f] ?? {}),
    );
    for (const n of names) expect(n, `dependency ${n}`).not.toMatch(LLM);
    for (const { file, text } of sources) {
      for (const spec of moduleSpecifiers(text)) expect(spec, `${file} imports ${spec}`).not.toMatch(LLM);
    }
  });

  it('holds no private key and prints no secret', () => {
    for (const { file, text } of sources) {
      expect(text, file).not.toMatch(/privateKeyToAccount|PRIVATE_KEY/);
    }
  });
});
