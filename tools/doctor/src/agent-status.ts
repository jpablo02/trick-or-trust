/**
 * Agent status (Requirement 8). Reuses the Guard's `runStatus` with a capturing Tty and
 * parses its fixed output lines with regexes built from `STATUS_MESSAGES`.
 *
 * Captured lines are never printed. The Agent_Did line is ignored; only enumerations
 * and the binding expiry date leave this module.
 */
import {
  STATUS_MESSAGES,
  createClock,
  createFs,
  createProcess,
  createProcessRunner,
  runStatus,
  type Tty,
} from '@trick-or-trust/guard';
import type { AgentStatus, AgentStatusPort } from './ports.js';

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Builds an anchored regex from a template; `{name}` placeholders become `.+`, or `groups[name]`. */
function fromTemplate(template: string, groups: Readonly<Record<string, string>> = {}): RegExp {
  const body = template
    .split(/(\{\w+\})/)
    .map((part) => {
      const m = /^\{(\w+)\}$/.exec(part);
      if (m === null) return escapeRegex(part);
      const name = m[1] ?? '';
      return groups[name] ?? '.+';
    })
    .join('');
  return new RegExp(`^${body}$`);
}

const PROTECTION_RE = fromTemplate(STATUS_MESSAGES.protection, { level: '(strong|weak|mode-only)' });
const EXPIRES_RE = fromTemplate(STATUS_MESSAGES.expires, {
  date: '(\\d{4}-\\d{2}-\\d{2}T[0-9:.]+Z)',
});
const VALID_RE = fromTemplate(STATUS_MESSAGES.valid);
const NOT_VALID_RE = fromTemplate(STATUS_MESSAGES.notValid);
const NO_BINDING_RE = fromTemplate(STATUS_MESSAGES.noBinding);
const BINDING_UNREADABLE_RE = fromTemplate(STATUS_MESSAGES.bindingUnreadable);
// STATUS_MESSAGES.agentDid is deliberately not matched: the Agent_Did line is ignored.

/**
 * Pure: maps the exit code and captured lines of `runStatus` to an AgentStatus.
 * Exit 1 means the key could not be read. Unmatched lines are ignored.
 */
export function parseStatusOutput(exit: number, lines: readonly string[]): AgentStatus {
  if (exit !== 0) return { keyReadable: false, binding: 'unknown' };

  let protection: AgentStatus['protection'];
  let expires: string | undefined;
  let binding: AgentStatus['binding'] = 'unknown';

  for (const raw of lines) {
    const line = raw.trim();
    const prot = PROTECTION_RE.exec(line);
    if (prot !== null) {
      protection = prot[1] as NonNullable<AgentStatus['protection']>;
      continue;
    }
    const exp = EXPIRES_RE.exec(line);
    if (exp !== null) {
      expires = exp[1];
      continue;
    }
    if (NO_BINDING_RE.test(line)) binding = 'none';
    else if (BINDING_UNREADABLE_RE.test(line)) binding = 'unreadable';
    else if (VALID_RE.test(line)) binding = 'valid';
    else if (NOT_VALID_RE.test(line) && binding === 'unknown') binding = 'not-valid';
  }

  return {
    keyReadable: true,
    binding,
    ...(protection !== undefined ? { protection } : {}),
    ...(expires !== undefined ? { expires } : {}),
  };
}

function capturingTty(lines: string[]): Tty {
  const push = (text: string): void => {
    for (const line of text.split('\n')) if (line.length > 0) lines.push(line);
  };
  return {
    isInteractive: () => false,
    readLine: async () => undefined,
    write: push,
    writeError: push,
  };
}

/** Real agent port. The status is read once per run and shared by the three agent Checks. */
export function createAgentStatusPort(): AgentStatusPort {
  let pending: Promise<AgentStatus> | undefined;
  const readOnce = async (): Promise<AgentStatus> => {
    const lines: string[] = [];
    try {
      const exit = await runStatus({
        clock: createClock(),
        fs: createFs(),
        tty: capturingTty(lines),
        proc: createProcess(),
        runner: createProcessRunner(),
      });
      return parseStatusOutput(exit, lines);
    } catch {
      return { keyReadable: false, binding: 'unknown' };
    }
  };
  return {
    read: () => (pending ??= readOnce()),
  };
}
