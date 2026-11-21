import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseHookInput, serializeHookInput, type HookInput } from './hook-input.js';

// Feature: guard, Property 21: Hook input parse round trip
// **Validates: Requirements 8.1, 8.5, 8.6, 8.8**

const RUNS = { numRuns: 200 };

// fc.jsonValue can produce -0, which JSON cannot represent (it serializes as 0).
// Normalize through JSON so generated values are exactly what a wire round trip yields.
const jsonArb = (maxDepth: number) =>
  fc.jsonValue({ maxDepth }).map((v) => JSON.parse(JSON.stringify(v)) as unknown);

const toolNameArb = fc.string({ minLength: 1, maxLength: 30 });
const toolInputArb = fc.dictionary(fc.string({ maxLength: 12 }), jsonArb(3), { maxKeys: 6 });
const sessionArb = fc.string({ maxLength: 40 });
const extraArb = fc.dictionary(
  fc.string({ maxLength: 10 }).filter((k) => !['tool_name', 'tool_input', 'session_key', 'session_id'].includes(k)),
  jsonArb(2),
  { maxKeys: 3 },
);

type Session = 'none' | 'key' | 'id' | 'both';

const rawArb = fc
  .record({
    toolName: toolNameArb,
    toolInput: toolInputArb,
    key: sessionArb,
    id: sessionArb,
    mode: fc.constantFrom<Session>('none', 'key', 'id', 'both'),
    extra: extraArb,
  })
  .map(({ toolName, toolInput, key, id, mode, extra }) => {
    const wire: Record<string, unknown> = { ...extra, tool_name: toolName, tool_input: toolInput };
    if (mode === 'key' || mode === 'both') wire['session_key'] = key;
    if (mode === 'id' || mode === 'both') wire['session_id'] = id;
    const expectedSession = mode === 'none' ? undefined : mode === 'id' ? id : key;
    return { raw: JSON.stringify(wire), toolName, expectedSession };
  });

/** Split the UTF-8 bytes at the given cut points and decode them as a stream. */
function viaChunks(raw: string, cuts: number[]): string {
  const bytes = new TextEncoder().encode(raw);
  const points = [...new Set(cuts.map((c) => c % (bytes.length + 1)))].sort((a, b) => a - b);
  const decoder = new TextDecoder();
  let out = '';
  let prev = 0;
  for (const p of [...points, bytes.length]) {
    out += decoder.decode(bytes.subarray(prev, p), { stream: true });
    prev = p;
  }
  return out + decoder.decode();
}

describe('Property 21: hook input parse round trip', () => {
  it('parse(serialize(parse(raw))) equals parse(raw), and session_key wins', () => {
    fc.assert(
      fc.property(rawArb, ({ raw, toolName, expectedSession }) => {
        const first = parseHookInput(raw);
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        expect(first.value.toolName).toBe(toolName);
        expect(first.value.sessionKey).toBe(expectedSession);
        const again = parseHookInput(serializeHookInput(first.value));
        expect(again).toEqual(first);
      }),
      RUNS,
    );
  });

  it('serialize then parse returns the same value for any HookInput', () => {
    fc.assert(
      fc.property(toolNameArb, toolInputArb, fc.option(sessionArb, { nil: undefined }), (toolName, toolInput, key) => {
        const h: HookInput = { toolName, toolInput };
        if (key !== undefined) h.sessionKey = key;
        expect(parseHookInput(serializeHookInput(h))).toEqual({ ok: true, value: h });
      }),
      RUNS,
    );
  });

  it('regression (seed 159712508): -0 is not JSON-representable and comes back as 0', () => {
    const h: HookInput = { toolName: ' ', toolInput: { '': -0 } };
    expect(parseHookInput(serializeHookInput(h))).toEqual({ ok: true, value: { toolName: ' ', toolInput: { '': 0 } } });
  });

  it('the result is the same for any chunking of the bytes', () => {
    fc.assert(
      fc.property(rawArb, fc.array(fc.nat(), { maxLength: 8 }), ({ raw }, cuts) => {
        expect(parseHookInput(viaChunks(raw, cuts))).toEqual(parseHookInput(raw));
      }),
      RUNS,
    );
  });
});
