import type { ProtectedTool } from '../config/args.js';

/** Tools whose path arguments the Guard checks against the key store. */
export const PROTECTED_TOOLS: readonly ProtectedTool[] = ['fs_read', 'grep', 'glob'];

/**
 * Maps the hook's `tool_name` to a protected tool. `_` and `-` read as spaces, case is ignored:
 * `fs read` and `read file` are `fs_read`; `grep` and `grep search` are `grep`; any name with the word
 * `glob` is `glob`. Unknown names give `undefined`.
 */
function inferTool(toolName: unknown): ProtectedTool | undefined {
  if (typeof toolName !== 'string') return undefined;
  const name = toolName.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (name === 'fs read' || name === 'read file') return 'fs_read';
  if (name === 'grep' || name === 'grep search') return 'grep';
  if (/(^| )glob( |$)/.test(name)) return 'glob';
  return undefined;
}

/**
 * Resolves the tool to check. With a declared tool (hook matcher) the name must not point to a different
 * protected tool; with `any` or nothing declared the tool is inferred from the name.
 */
export function identifyProtectedTool(
  declared: ProtectedTool | 'any' | undefined,
  toolName: unknown,
): ProtectedTool | undefined {
  const inferred = inferTool(toolName);
  if (declared === undefined || declared === 'any') return inferred;
  return inferred === undefined || inferred === declared ? declared : undefined;
}

/** Every string value at any depth, except values under a key listed in `skipKeys`. */
export function stringsOf(value: unknown, skipKeys: readonly string[] = ['explanation']): string[] {
  const found: string[] = [];
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const item = stack.pop();
    if (typeof item === 'string') found.push(item);
    else if (Array.isArray(item)) stack.push(...(item as unknown[]));
    else if (item !== null && typeof item === 'object') {
      for (const [key, child] of Object.entries(item)) {
        if (!skipKeys.includes(key)) stack.push(child);
      }
    }
  }
  return found;
}
