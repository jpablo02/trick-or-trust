import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY } from '../policy/default.js';
import { validateAgentSpec } from './index.js';

const SHIPPED = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'agents', 'trick-or-trust.json');
const READ_ONLY: readonly string[] = DEFAULT_POLICY.readOnlyTools;

const PROTECTED = ['fs_read', 'grep', 'glob'];
const readOnlyTool = fc.constantFrom(...READ_ONLY.filter((t) => !PROTECTED.includes(t)));
const foreignTool = fc.oneof(
  fc.constantFrom('web_fetch', 'web_search', 'send_message', '@kirocrew-core', '@kirocrew-core/send', 'execute_bash', 'fs_write'),
  fc.string({ minLength: 1, maxLength: 20 }).filter((s) => !READ_ONLY.includes(s)),
  fc.constantFrom(...PROTECTED),
);
const serverName = fc.string({ minLength: 1, maxLength: 12 }).filter((s) => s !== '__proto__');
const plainEntry = fc.record(
  { command: fc.string({ maxLength: 12 }), args: fc.array(fc.string({ maxLength: 8 }), { maxLength: 3 }) },
  { requiredKeys: [] },
);
const approveValue = fc.oneof(
  fc.constant([] as unknown[]),
  fc.array(fc.string({ maxLength: 8 }), { maxLength: 3 }),
  fc.constant(true),
  fc.constant(null),
);

describe('Property 54: Agent spec validation', () => {
  // Feature: guard, Property 54
  it('accepts a spec with only read-only tools and no autoApprove', () => {
    // **Validates: Requirements 24.1, 24.2, 24.3, 24.4**
    fc.assert(
      fc.property(
        fc.array(readOnlyTool, { maxLength: 6 }),
        fc.dictionary(serverName, plainEntry, { maxKeys: 4 }),
        (allowedTools, mcpServers) => {
          expect(validateAgentSpec({ allowedTools, mcpServers })).toEqual([]);
          expect(validateAgentSpec(JSON.stringify({ allowedTools, mcpServers }))).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });

  // Feature: guard, Property 54
  it('reports a violation for any allowedTools entry outside the read-only list', () => {
    // **Validates: Requirements 24.1, 24.2, 24.3, 24.4**
    fc.assert(
      fc.property(
        fc.array(readOnlyTool, { maxLength: 4 }),
        foreignTool,
        fc.array(readOnlyTool, { maxLength: 4 }),
        (before, bad, after) => {
          const violations = validateAgentSpec({ allowedTools: [...before, bad, ...after], mcpServers: {} });
          expect(violations.length).toBeGreaterThanOrEqual(1);
        },
      ),
      { numRuns: 100 },
    );
  });

  // Feature: guard, Property 54
  it('reports a violation for any MCP server with an autoApprove key, empty or not', () => {
    // **Validates: Requirements 24.1, 24.2, 24.3, 24.4**
    fc.assert(
      fc.property(
        fc.array(readOnlyTool, { maxLength: 4 }),
        fc.dictionary(serverName, plainEntry, { maxKeys: 3 }),
        serverName,
        plainEntry,
        approveValue,
        (allowedTools, others, badName, badEntry, approve) => {
          const mcpServers = { ...others, [badName]: { ...badEntry, autoApprove: approve } };
          const violations = validateAgentSpec({ allowedTools, mcpServers });
          expect(violations.length).toBeGreaterThanOrEqual(1);
          expect(violations.some((v) => v.message.includes(`"${badName}"`))).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  // Feature: guard, Property 54
  it('accepts iff both conditions hold (oracle comparison)', () => {
    // **Validates: Requirements 24.1, 24.2, 24.3, 24.4**
    fc.assert(
      fc.property(
        fc.array(fc.oneof(readOnlyTool, foreignTool), { maxLength: 6 }),
        fc.dictionary(serverName, fc.oneof(plainEntry, plainEntry.map((e) => ({ ...e, autoApprove: [] }))), { maxKeys: 4 }),
        (allowedTools, mcpServers) => {
          const expectedOk =
            allowedTools.every((t) => READ_ONLY.includes(t) && !PROTECTED.includes(t)) &&
            Object.values(mcpServers).every((e) => !('autoApprove' in e));
          expect(validateAgentSpec({ allowedTools, mcpServers }).length === 0).toBe(expectedOk);
        },
      ),
      { numRuns: 100 },
    );
  });

  // Feature: guard, Property 54
  it('accepts the shipped trick-or-trust.json', () => {
    // **Validates: Requirements 24.1, 24.2, 24.3, 24.4**
    expect(validateAgentSpec(readFileSync(SHIPPED, 'utf8'))).toEqual([]);
  });
});
