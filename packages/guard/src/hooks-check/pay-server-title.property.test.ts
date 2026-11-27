import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CREW_MATCHERS, validateAgentSpec } from './index.js';

// Feature: agent-payments, Property 23: Hook checker
const PKG = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PAY_ARGS = ['C:/repo/packages/pay/dist/bin/ttt-pay.js', 'serve'];

/** Independent oracle: a Crew matcher is a glob over the whole title; `*` is any run of characters. */
function oracleMatches(pattern: string, title: string): boolean {
  const body = pattern
    .split('*')
    .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[\\s\\S]*');
  return new RegExp(`^${body}$`).test(title);
}
const guardMatches = (name: string): boolean => CREW_MATCHERS.some((m) => oracleMatches(m, `@${name}/pay_x402`));
const spec = (name: string, args: unknown[] = PAY_ARGS): unknown => {
  const mcpServers = Object.create(null) as Record<string, unknown>;
  mcpServers[name] = { command: 'node', args };
  return { allowedTools: [], mcpServers };
};

const fragment = fc.constantFrom(
  'trick-or-trust', 'ttt-pay', 'pay', 'execute_bash', 'fs_write', 'fs_read', 'grep', 'glob', '@', '/', '*', '-', '_', 'x',
);
const name = fc
  .oneof(fc.string({ minLength: 1, maxLength: 16 }), fc.array(fragment, { minLength: 1, maxLength: 4 }).map((p) => p.join('')))
  .filter((s) => s !== '__proto__');

describe('Property 23: Hook checker, Pay_Server title never matched by a Guard matcher', () => {
  it('rejects a Pay_Server name iff a Guard matcher matches @<name>/pay_x402', () => {
    fc.assert(
      fc.property(name, (n) => {
        const v = validateAgentSpec(spec(n));
        expect(v.length).toBe(guardMatches(n) ? 1 : 0);
      }),
      { numRuns: 500 },
    );
  });
  it('rejects every name that contains trick-or-trust', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 8 }), fc.string({ maxLength: 8 }), (a, b) => {
        fc.pre(a !== '__proto__');
        expect(validateAgentSpec(spec(`${a}trick-or-trust${b}`))).toHaveLength(1);
      }),
      { numRuns: 200 },
    );
  });
  it('accepts ttt-pay with any extra args, and ignores servers that do not run the Pay_Server', () => {
    fc.assert(
      fc.property(fc.array(fc.string({ maxLength: 6 }), { maxLength: 3 }), (extra) => {
        fc.pre(extra.every((a) => !/ttt-pay\.js$/.test(a)));
        expect(validateAgentSpec(spec('ttt-pay', [...PAY_ARGS, ...extra]))).toEqual([]);
        expect(validateAgentSpec(spec('trick-or-trust', extra))).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
  it('still rejects autoApprove on a Pay_Server entry named ttt-pay', () => {
    const s = { allowedTools: [], mcpServers: { 'ttt-pay': { command: 'node', args: PAY_ARGS, autoApprove: ['pay_x402'] } } };
    expect(validateAgentSpec(s)).toHaveLength(1);
  });
});

describe('probe cases (Kiro Crew 0.13.1, 2026-11-26)', () => {
  it.each([
    ['ttt-pay', 0],
    ['trick-or-trust-pay', 1],
    ['my-trick-or-trust', 1],
    ['trick-or-trust', 1],
    ['pay', 0],
    ['ttt-payments', 0],
  ])('server %s gives %i violation(s)', (n, count) => {
    expect(validateAgentSpec(spec(n))).toHaveLength(count);
  });
  it('detects the Pay_Server through a placeholder path and a Windows path', () => {
    expect(validateAgentSpec(spec('trick-or-trust-pay', ['{{TTT_PAY_PATH}}/dist/bin/ttt-pay.js', 'serve']))).toHaveLength(1);
    expect(validateAgentSpec(spec('trick-or-trust-pay', ['C:\\x\\ttt-pay.js']))).toHaveLength(1);
    expect(validateAgentSpec(spec('trick-or-trust-pay', ['not-ttt-pay.js']))).toEqual([]);
  });
});

describe('shipped files', () => {
  const read = (rel: string): string => readFileSync(resolve(PKG, rel), 'utf8');
  it('crew-hooks.json keeps the six matchers in the shipped order', () => {
    const hooks = (JSON.parse(read('hooks/crew-hooks.json')) as { hooks: { matcher: string }[] }).hooks;
    expect(hooks.map((h) => h.matcher)).toEqual(['execute_bash', 'fs_write', '*trick-or-trust*', 'fs_read', 'grep', 'glob']);
    expect([...CREW_MATCHERS]).toEqual(hooks.map((h) => h.matcher));
  });
  it('the shipped Agent_Spec declares ttt-pay without autoApprove, with the placeholder and empty allowedTools', () => {
    const s = JSON.parse(read('agents/trick-or-trust.json')) as {
      allowedTools: string[];
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
    expect(s.allowedTools).toEqual([]);
    expect(s.mcpServers['ttt-pay']).toEqual({ command: 'node', args: ['{{TTT_PAY_PATH}}/dist/bin/ttt-pay.js', 'serve'] });
    expect(validateAgentSpec(read('agents/trick-or-trust.json'))).toEqual([]);
  });
});
