// Action key: the normalized value the retry cooldown hashes. Pure, no I/O.
// It covers only what is executed, so free text the model rewrites between attempts does not change it.
import type { Policy } from '../policy/types.js';
import type { ToolKind } from './classify.js';

/** Top-level `tool_input` fields the model writes as free text. They are not executed. Matched case-insensitively. */
export const DESCRIPTIVE_FIELDS: readonly string[] = [
  'explanation',
  'summary',
  'description',
  'reason',
  'title',
  'comment',
  'note',
  'purpose',
];

/** Spellings of the working directory of a shell call, in priority order. */
export const CWD_FIELDS: readonly string[] = ['cwd', 'workdir', 'working_directory', 'workingDirectory', 'working_dir'];

export type ActionKey = Readonly<Record<string, unknown>>;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

const collapse = (text: string): string => text.trim().replace(/\s+/g, ' ');

/** Collapsed command strings found in the Policy `commandFields`, in policy order. */
function commandStrings(input: Record<string, unknown>, policy: Policy): string[] {
  const out: string[] = [];
  for (const field of policy.commandFields) {
    const value = input[field];
    if (typeof value === 'string') out.push(collapse(value));
  }
  return out;
}

/**
 * True for a shell call: it has a command string, and either the tool kind is `shell` or (Kiro Crew) the
 * `tool_name` is the visible title, which for the shell tool is the command text itself.
 */
export function isShellCall(toolName: string, toolInput: unknown, kind: ToolKind, policy: Policy): boolean {
  const input = asRecord(toolInput);
  if (input === undefined || commandStrings(input, policy).length === 0) return false;
  if (kind === 'shell') return true;
  const command = input['command'];
  return typeof command === 'string' && toolName.trim() === command.trim();
}

function withoutDescriptive(input: unknown): unknown {
  const record = asRecord(input);
  if (record === undefined) return input;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (!DESCRIPTIVE_FIELDS.includes(key.toLowerCase())) out[key] = record[key];
  }
  return out;
}

/**
 * The value to hash. Shell calls: `{ command, cwd? }` (the tool name is not part of it).
 * Everything else, and malformed shell input: the input without top-level descriptive fields.
 */
export function actionKey(toolName: string, toolInput: unknown, kind: ToolKind, policy: Policy): unknown {
  const input = asRecord(toolInput);
  if (input !== undefined && isShellCall(toolName, toolInput, kind, policy)) {
    const key: Record<string, unknown> = { command: commandStrings(input, policy).join('\n') };
    for (const field of CWD_FIELDS) {
      const value = input[field];
      if (typeof value === 'string') {
        key['cwd'] = value.trim();
        break;
      }
    }
    return key;
  }
  return withoutDescriptive(toolInput);
}
