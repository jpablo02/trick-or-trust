/**
 * Pure reader for the Guard decision log (Requirements 2.7, 11.2, 11.3, 11.5, 11.6).
 * Reads only `at`, `decision` and `tool`. It never accesses `challengeId`, `reason` or `tool_input`.
 */
import { safeName, type SafeName } from './safe.js';

export interface LogTail {
  readonly text: string;
  /** True when the file was larger than the window, so the first line may be cut. */
  readonly truncated: boolean;
}

export interface LastDecision {
  readonly at: number;
  readonly decision: 'allow' | 'deny';
  readonly tool: SafeName;
}

const MAX_TIME_MS = 8.64e15;

function parseLine(line: string): LastDecision | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const at = record['at'];
  const decision = record['decision'];
  const tool = record['tool'];
  if (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > MAX_TIME_MS) return undefined;
  if (decision !== 'allow' && decision !== 'deny') return undefined;
  if (typeof tool !== 'string') return undefined;
  return { at, decision, tool: safeName(tool) };
}

/** Last `count` valid entries, oldest first. A possibly cut first line is dropped. */
export function readLastDecisions(tail: LogTail, count: number): readonly LastDecision[] {
  if (!Number.isInteger(count) || count <= 0) return [];
  const lines = tail.text.split('\n');
  if (tail.truncated) lines.shift();
  const found: LastDecision[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line === '') continue;
    const entry = parseLine(line);
    if (entry !== undefined) found.push(entry);
  }
  return found.slice(-count);
}
