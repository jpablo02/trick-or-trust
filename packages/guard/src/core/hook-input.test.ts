import { describe, expect, it } from 'vitest';
import { MAX_HOOK_INPUT_BYTES, parseHookInput, serializeHookInput } from './hook-input.js';

const err = (raw: string) => {
  const r = parseHookInput(raw);
  if (r.ok) throw new Error('expected failure');
  return r.error;
};

describe('parseHookInput', () => {
  it('parses a minimal input without a session', () => {
    expect(parseHookInput('{"tool_name":"Write","tool_input":{"a":1}}')).toEqual({
      ok: true,
      value: { toolName: 'Write', toolInput: { a: 1 } },
    });
  });

  it('denies empty input', () => {
    expect(err('').code).toBe('input_empty');
  });

  it('denies input over 1 MiB and accepts exactly 1 MiB of bytes', () => {
    expect(err(' '.repeat(MAX_HOOK_INPUT_BYTES + 1)).code).toBe('input_too_large');
    // multi-byte characters count as bytes, not code units
    expect(err('é'.repeat(MAX_HOOK_INPUT_BYTES / 2 + 1)).code).toBe('input_too_large');
    expect(err(' '.repeat(MAX_HOOK_INPUT_BYTES)).code).toBe('input_not_json');
  });

  it('denies bad JSON and non-object JSON', () => {
    expect(err('{nope').code).toBe('input_not_json');
    expect(err('[]').code).toBe('tool_name_invalid');
    expect(err('null').code).toBe('tool_name_invalid');
  });

  it('denies missing, empty or non-string tool_name', () => {
    for (const raw of [
      '{"tool_input":{}}',
      '{"tool_name":"","tool_input":{}}',
      '{"tool_name":3,"tool_input":{}}',
    ]) {
      expect(err(raw)).toEqual({ code: 'tool_name_invalid', field: 'tool_name' });
    }
  });

  it('denies missing or non-object tool_input naming the field', () => {
    for (const raw of [
      '{"tool_name":"x"}',
      '{"tool_name":"x","tool_input":null}',
      '{"tool_name":"x","tool_input":[]}',
      '{"tool_name":"x","tool_input":"s"}',
    ]) {
      expect(err(raw)).toEqual({ code: 'tool_input_invalid', field: 'tool_input' });
    }
  });

  it('denies non-string session fields naming the field', () => {
    const base = '"tool_name":"x","tool_input":{}';
    expect(err(`{${base},"session_key":1}`).field).toBe('session_key');
    expect(err(`{${base},"session_id":null}`).field).toBe('session_id');
    expect(err(`{${base},"session_key":"a","session_id":2}`).field).toBe('session_id');
  });

  it('prefers session_key over session_id', () => {
    const r = parseHookInput('{"tool_name":"x","tool_input":{},"session_id":"b","session_key":"a"}');
    expect(r).toEqual({ ok: true, value: { toolName: 'x', toolInput: {}, sessionKey: 'a' } });
  });

  it('falls back to session_id', () => {
    const r = parseHookInput('{"tool_name":"x","tool_input":{},"session_id":"b"}');
    expect(r).toEqual({ ok: true, value: { toolName: 'x', toolInput: {}, sessionKey: 'b' } });
  });
});

describe('serializeHookInput', () => {
  it('round-trips and drops unknown members', () => {
    const parsed = parseHookInput(
      '{"tool_name":"x","tool_input":{"p":[1]},"session_id":"s","cwd":"/","hook_event_name":"e"}',
    );
    if (!parsed.ok) throw new Error('parse failed');
    const text = serializeHookInput(parsed.value);
    expect(text).toBe('{"tool_name":"x","tool_input":{"p":[1]},"session_key":"s"}');
    expect(parseHookInput(text)).toEqual(parsed);
  });
});
