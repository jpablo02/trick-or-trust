import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { validateAgentSpec } from './index.js';

const FILE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'agents', 'trick-or-trust.json');
const spec = (): { allowedTools: string[]; mcpServers: Record<string, Record<string, unknown>> } =>
  JSON.parse(readFileSync(FILE, 'utf8'));

describe('shipped Agent_Spec', () => {
  it('passes validateAgentSpec', () => {
    expect(validateAgentSpec(readFileSync(FILE, 'utf8'))).toEqual([]);
  });

  it('pre-approves no tool, has no deniedPaths and no autoApprove', () => {
    const s = spec();
    expect(s.allowedTools).toEqual([]);
    expect('deniedPaths' in s).toBe(false);
    expect(Object.keys(s.mcpServers)).toContain('trick-or-trust');
    for (const e of Object.values(s.mcpServers)) expect('autoApprove' in e).toBe(false);
  });

  it.each(['web_fetch', 'web_search', 'send_message', '@kirocrew-core'])('rejects added %s', (tool) => {
    const s = spec();
    s.allowedTools.push(tool);
    expect(validateAgentSpec(s)).toHaveLength(1);
  });

  it('rejects autoApprove on the MCP server', () => {
    const s = spec();
    s.mcpServers['trick-or-trust']!['autoApprove'] = ['x'];
    expect(validateAgentSpec(s)).toHaveLength(1);
  });
});
