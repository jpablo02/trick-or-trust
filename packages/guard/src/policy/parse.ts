import type { Policy, PolicyError, PolicyErrorCategory, PolicyResult } from './types.js';

const KEYS = [
  'version',
  'readOnlyTools',
  'sensitiveTools',
  'fileWriteTools',
  'pathFields',
  'shellTools',
  'commandFields',
  'safeShellCommands',
] as const;

const CLASS_LISTS = ['readOnlyTools', 'sensitiveTools', 'fileWriteTools', 'shellTools'] as const;

function fail(category: PolicyErrorCategory, message: string): { ok: false; error: PolicyError } {
  return { ok: false, error: { code: 'policy_invalid', category, message } };
}

function canonicalList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  if (!v.every((s) => typeof s === 'string' && s.trim().length > 0 && s === s.trim())) {
    return undefined;
  }
  return [...new Set(v as string[])].sort();
}

function findConflict(p: Policy): string | undefined {
  const seen = new Map<string, string>();
  for (const list of CLASS_LISTS) {
    for (const name of p[list]) {
      const prev = seen.get(name);
      if (prev !== undefined && prev !== list) return name;
      seen.set(name, list);
    }
  }
  return undefined;
}

/** Validates an already-parsed JSON value. Lists are deduplicated and sorted. */
export function validatePolicy(value: unknown): PolicyResult<Policy> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return fail('schema', 'policy must be a JSON object');
  }
  const obj = value as Record<string, unknown>;
  const unknownKey = Object.keys(obj).find((k) => !(KEYS as readonly string[]).includes(k));
  if (unknownKey !== undefined) return fail('schema', 'policy has an unknown field');
  if (obj.version !== 1) return fail('schema', 'policy version must be 1');
  const out: Record<string, unknown> = { version: 1 };
  for (const key of KEYS) {
    if (key === 'version') continue;
    const list = canonicalList(obj[key]);
    if (list === undefined) return fail('schema', `policy field ${key} must be a list of names`);
    out[key] = list;
  }
  const policy = out as unknown as Policy;
  if (findConflict(policy) !== undefined) {
    return fail('conflicting_classes', 'a tool name appears in two lists with different classes');
  }
  return { ok: true, value: policy };
}

/** Parses Policy JSON text into a validated Policy. */
export function parsePolicy(json: string): PolicyResult<Policy> {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return fail('malformed_json', 'policy file is not valid JSON');
  }
  return validatePolicy(value);
}

/** Canonical JSON: fixed key order, sorted unique arrays. */
export function serializePolicy(p: Policy): string {
  const out: Record<string, unknown> = { version: 1 };
  for (const key of KEYS) {
    if (key === 'version') continue;
    out[key] = [...new Set(p[key])].sort();
  }
  return JSON.stringify(out);
}
