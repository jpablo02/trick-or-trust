/** Maximum Hook_Input size in bytes (1 MiB). */
export const MAX_HOOK_INPUT_BYTES = 1_048_576;

export interface HookInput {
  toolName: string;
  toolInput: Record<string, unknown>;
  sessionKey?: string;
}

export type HookInputErrorCode =
  | 'input_empty'
  | 'input_too_large'
  | 'input_not_json'
  | 'tool_name_invalid'
  | 'tool_input_invalid'
  | 'session_field_invalid';

export interface HookInputError {
  code: HookInputErrorCode;
  /** Name of the offending field, when the error is about one field. */
  field?: 'tool_name' | 'tool_input' | 'session_key' | 'session_id';
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: HookInputError };

const fail = (code: HookInputErrorCode, field?: HookInputError['field']): ParseResult<never> =>
  field === undefined ? { ok: false, error: { code } } : { ok: false, error: { code, field } };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function parseJson(raw: string): ParseResult<unknown> {
  if (raw.length === 0) return fail('input_empty');
  if (new TextEncoder().encode(raw).length > MAX_HOOK_INPUT_BYTES) return fail('input_too_large');
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return fail('input_not_json');
  }
}

function pickSession(obj: Record<string, unknown>): ParseResult<string | undefined> {
  for (const field of ['session_key', 'session_id'] as const) {
    if (!(field in obj)) continue;
    const value = obj[field];
    if (typeof value !== 'string') return fail('session_field_invalid', field);
  }
  const key = obj['session_key'];
  const id = obj['session_id'];
  const chosen = typeof key === 'string' ? key : typeof id === 'string' ? id : undefined;
  return { ok: true, value: chosen };
}

/** Total and pure: never throws. `session_key` wins over `session_id`. */
export function parseHookInput(raw: string): ParseResult<HookInput> {
  const json = parseJson(raw);
  if (!json.ok) return json;
  const obj = json.value;
  if (!isRecord(obj)) return fail('tool_name_invalid', 'tool_name');
  const name = obj['tool_name'];
  if (typeof name !== 'string' || name.length === 0) return fail('tool_name_invalid', 'tool_name');
  const input = obj['tool_input'];
  if (!isRecord(input)) return fail('tool_input_invalid', 'tool_input');
  const session = pickSession(obj);
  if (!session.ok) return session;
  const value: HookInput = { toolName: name, toolInput: input };
  if (session.value !== undefined) value.sessionKey = session.value;
  return { ok: true, value };
}

/** Canonical wire JSON; unknown members are dropped, the session is written as `session_key`. */
export function serializeHookInput(h: HookInput): string {
  const wire: Record<string, unknown> = { tool_name: h.toolName, tool_input: h.toolInput };
  if (h.sessionKey !== undefined) wire['session_key'] = h.sessionKey;
  return JSON.stringify(wire);
}
