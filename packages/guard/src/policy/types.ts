/** Sensitivity Policy (Requirement 9). Pure data, no I/O. */
export interface Policy {
  version: 1;
  readOnlyTools: string[];
  sensitiveTools: string[];
  fileWriteTools: string[];
  /** Keys searched in tool_input (string values and arrays of strings). */
  pathFields: string[];
  shellTools: string[];
  commandFields: string[];
  /** First token plus optional subcommand, for example "ls" or "git status". */
  safeShellCommands: string[];
}

export type PolicyErrorCategory =
  | 'too_large'
  | 'unreadable'
  | 'malformed_json'
  | 'schema'
  | 'conflicting_classes';

/** Typed policy failure. Never carries file content. */
export interface PolicyError {
  code: 'policy_invalid';
  category: PolicyErrorCategory;
  message: string;
}

export type PolicyResult<T> = { ok: true; value: T } | { ok: false; error: PolicyError };

/** Maximum Policy file size: 1 MB (Req 9.2). */
export const MAX_POLICY_BYTES = 1_000_000;
