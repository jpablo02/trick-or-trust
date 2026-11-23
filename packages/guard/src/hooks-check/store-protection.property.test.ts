import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { validateAgentSpec, validateCrewHooks } from './index.js';
import { PROTECTED_TOOLS } from './validate.js';

// Feature: agent-key-store-protection, Property 20: The hook checker enforces the new rules
// **Validates: Requirements 11.4, 11.5, 17.9**

const NUM_RUNS = 100;
const PKG = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = 'C:/dev/trick-or-trust';

type Hook = Record<string, unknown>;
const shippedCrew = (): { hooks: Hook[] } =>
  JSON.parse(readFileSync(resolve(PKG, 'hooks/crew-hooks.json'), 'utf8').replaceAll('{{GUARD_ROOT}}', ROOT)) as {
    hooks: Hook[];
  };
const shippedSpec = (): { allowedTools: string[]; mcpServers: Record<string, Record<string, unknown>> } =>
  JSON.parse(readFileSync(resolve(PKG, 'agents/trick-or-trust.json'), 'utf8'));

const protectedTool = fc.constantFrom(...PROTECTED_TOOLS);
const flags = (tool: string): string[] => ['--assume-sensitive', ...PROTECTED_TOOLS.map((t) => `--check-paths=${t}`)].filter(
  (f) => f !== `--check-paths=${tool}`,
);

describe('Property 20: The hook checker enforces the new rules', () => {
  it('passes for the shipped files', () => {
    expect(validateCrewHooks(shippedCrew(), ROOT)).toEqual([]);
    expect(validateAgentSpec(shippedSpec())).toEqual([]);
  });

  it('fails when a protected tool is in allowedTools, at any position', () => {
    fc.assert(
      fc.property(protectedTool, fc.nat(20), (tool, pos) => {
        const spec = shippedSpec();
        const at = pos % (spec.allowedTools.length + 1);
        spec.allowedTools.splice(at, 0, tool);
        const v = validateAgentSpec(spec);
        expect(v.length).toBeGreaterThanOrEqual(1);
        expect(v.some((x) => x.message.includes(JSON.stringify(tool)))).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('fails when the Path_Check_Mode hook of a protected tool is missing', () => {
    fc.assert(
      fc.property(protectedTool, (tool) => {
        const file = shippedCrew();
        file.hooks = file.hooks.filter((h) => h['matcher'] !== tool);
        const v = validateCrewHooks(file, ROOT);
        expect(v.length).toBeGreaterThanOrEqual(1);
        expect(v.some((x) => x.message.includes(`matcher "${tool}" must appear exactly once`))).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('fails when the --check-paths flag does not match the matcher', () => {
    fc.assert(
      fc.property(protectedTool, fc.nat(100), (tool, pick) => {
        const options = flags(tool);
        const wrong = options[pick % options.length]!;
        const file = shippedCrew();
        const hook = file.hooks.find((h) => h['matcher'] === tool)!;
        hook['command'] = String(hook['command']).replace(`--check-paths=${tool}`, wrong);
        const v = validateCrewHooks(file, ROOT);
        expect(v.length).toBeGreaterThanOrEqual(1);
        expect(v.some((x) => x.message.includes(`command lacks --check-paths=${tool}`))).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('fails when a non-protected matcher carries a --check-paths flag', () => {
    fc.assert(
      fc.property(protectedTool, fc.constantFrom('execute_bash', 'fs_write', '*trick-or-trust*'), (tool, matcher) => {
        const file = shippedCrew();
        const hook = file.hooks.find((h) => h['matcher'] === matcher)!;
        hook['command'] = String(hook['command']).replace('--assume-sensitive', `--check-paths=${tool}`);
        expect(validateCrewHooks(file, ROOT).length).toBeGreaterThanOrEqual(1);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
