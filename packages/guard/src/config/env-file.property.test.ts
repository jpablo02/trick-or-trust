import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseEnvFile } from './env-file.js';
import { mergeConfigSources } from './merge.js';
import { CONFIG_VARIABLES } from './types.js';

// Feature: guard, Property 50: Guard_Env_File parsing and precedence

const nameArb = fc
  .stringMatching(/^[A-Z][A-Z0-9_]{0,11}$/)
  .map((s) => `K_${s}`);
// Non-empty, no surrounding whitespace, no quote at either end, no line breaks.
const valueArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 _.:/#=@-]{0,30}[A-Za-z0-9]$|^[A-Za-z0-9]$/);
const pairsArb = fc.uniqueArray(fc.tuple(nameArb, valueArb), { selector: ([n]) => n, maxLength: 8 });
const noiseArb = fc.oneof(
  fc.constant(''),
  fc.constant('   '),
  fc.stringMatching(/^# ?[A-Za-z0-9 =]{0,20}$/),
);
const eolArb = fc.constantFrom('\n', '\r\n');
// Not a pair, not a comment, not blank. The "!" marker keeps it from matching the error text.
const badLineArb = fc.oneof(
  fc.stringMatching(/^[A-Za-z0-9 ]{0,10}$/).map((s) => `!${s}`),
  fc.stringMatching(/^[0-9][A-Za-z0-9_]{0,8}$/).map((s) => `${s}=v!`),
  fc.stringMatching(/^[A-Za-z]{1,5} [A-Za-z]{1,5}$/).map((s) => `${s}=v!`),
);

function build(lines: readonly string[], eols: readonly string[]): string {
  return lines.map((l, i) => l + (eols[i % eols.length] as string)).join('');
}

describe('Property 50: Guard_Env_File parsing and precedence', () => {
  it('parses exactly the NAME=value pairs among comments, blanks and CRLF', () => {
    fc.assert(
      fc.property(
        pairsArb,
        fc.array(noiseArb, { maxLength: 6 }),
        fc.array(eolArb, { minLength: 1, maxLength: 4 }),
        fc.boolean(),
        (pairs, noise, eols, bom) => {
          const lines = [...noise, ...pairs.map(([n, v]) => `${n}=${v}`)];
          const text = (bom ? '\ufeff' : '') + build(lines, eols);
          const r = parseEnvFile(text);
          expect(r.ok).toBe(true);
          if (r.ok) expect(r.value).toEqual(Object.fromEntries(pairs));
        },
      ),
      { numRuns: 100 },
    );
  });

  it('rejects any file with a non-pair line, and the error carries no line of the file', () => {
    fc.assert(
      fc.property(
        pairsArb,
        fc.array(noiseArb, { maxLength: 4 }),
        badLineArb,
        fc.nat(),
        fc.array(eolArb, { minLength: 1, maxLength: 4 }),
        (pairs, noise, bad, pos, eols) => {
          const lines = [...noise, ...pairs.map(([n, v]) => `${n}=${v}`)];
          lines.splice(pos % (lines.length + 1), 0, bad);
          const r = parseEnvFile(build(lines, eols));
          expect(r.ok).toBe(false);
          if (!r.ok) {
            const text = JSON.stringify(r.error);
            for (const l of lines) if (l.trim() !== '') expect(text).not.toContain(l.trim());
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('merge: process value wins, file value fills gaps, otherwise unset', () => {
    const optValue = fc.option(valueArb, { nil: undefined });
    fc.assert(
      fc.property(
        fc.array(fc.tuple(optValue, optValue), {
          minLength: CONFIG_VARIABLES.length,
          maxLength: CONFIG_VARIABLES.length,
        }),
        (sources) => {
          const file: Record<string, string> = {};
          const env: Record<string, string> = {};
          CONFIG_VARIABLES.forEach((name, i) => {
            const [f, e] = sources[i] as [string | undefined, string | undefined];
            if (f !== undefined) file[name] = f;
            if (e !== undefined) env[name] = e;
          });
          const merged = mergeConfigSources(file, (n) => env[n]);
          CONFIG_VARIABLES.forEach((name) => {
            const expected = env[name] ?? file[name];
            if (expected === undefined) expect(name in merged).toBe(false);
            else expect(merged[name]).toBe(expected);
          });
        },
      ),
      { numRuns: 100 },
    );
  });
});
