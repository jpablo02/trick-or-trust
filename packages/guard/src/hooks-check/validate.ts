import { DEFAULT_POLICY } from '../policy/default.js';
import { FORMATS, isRecord, type FormatName } from './formats.js';

export type Violation = {
  /** Format label, e.g. "Kiro Crew hooks file" or "Crew agent spec". */
  readonly format: string;
  /** Hook id (or matcher / index when the hook has no id). Absent for file-level violations. */
  readonly hookId?: string;
  readonly message: string;
};

export const ASSUME_SENSITIVE_FLAG = '--assume-sensitive';
export const CHECK_PATHS_FLAG = '--check-paths';
/** Read-only tools the Guard checks by path; they must never be pre-approved in the Agent_Spec. */
export const PROTECTED_TOOLS: readonly string[] = ['fs_read', 'grep', 'glob'];
export const CREW_MATCHERS: readonly string[] = [
  'execute_bash',
  'fs_write',
  '*trick-or-trust*',
  ...PROTECTED_TOOLS,
];
export const CREW_FIELDS: readonly string[] = [
  'id',
  'name',
  'event',
  'matcher',
  'command',
  'timeout',
  'enabled',
];
export const CREW_COMMAND_REGEX =
  /^node "(?:[A-Za-z]:[\\/]|\/)[^"\r\n&|<>;%^`$]*[\\/]packages[\\/]guard[\\/]dist[\\/]bin[\\/]guard\.js" (?:--assume-sensitive|--check-paths=(?:fs_read|grep|glob))$/;

const AGENT_SPEC_LABEL = 'Crew agent spec';
const GUARD_BIN = /(?:^|[\s"'/\\])ttt-guard(?:$|[\s"'])|guard\.js/;

function parseInput(input: unknown, label: string): { value: unknown } | { violation: Violation } {
  if (typeof input !== 'string') return { value: input };
  try {
    return { value: JSON.parse(input) as unknown };
  } catch {
    return { violation: { format: label, message: `${label}: file is not valid JSON` } };
  }
}

function hookLabel(hook: unknown, index: number): string {
  if (isRecord(hook)) {
    for (const key of ['id', 'name', 'matcher']) {
      const v = hook[key];
      if (typeof v === 'string' && v !== '') return v;
    }
  }
  return `#${index}`;
}

/**
 * Validates an IDE, CLI or CLI-agent hook file (and the shared checks of the Crew file):
 * the trigger is PreToolUse, the command names the Guard bin, and the timeout equals 300 s
 * (300000 ms for the CLI agent snippet). IDE and CLI files also follow the v3 shape
 * (version "v1", matcher, action {type:"command"}) and must not pass --assume-sensitive.
 */
export function validateHookFile(format: FormatName, input: unknown): Violation[] {
  const desc = FORMATS[format];
  const label = desc.label;
  const parsed = parseInput(input, label);
  if ('violation' in parsed) return [parsed.violation];
  const json = parsed.value;
  const out: Violation[] = [];
  const add = (hookId: string | undefined, message: string): void => {
    out.push(
      hookId === undefined
        ? { format: label, message: `${label}: ${message}` }
        : { format: label, hookId, message: `${label}, hook "${hookId}": ${message}` },
    );
  };

  if (!isRecord(json)) {
    add(undefined, 'top level must be a JSON object');
    return out;
  }
  const v3 = format === 'ide' || format === 'cli';
  if (v3 && json['version'] !== 'v1') add(undefined, 'version must be "v1"');
  const hooks = desc.hooks(json);
  if (hooks === undefined) {
    add(undefined, 'hooks list is missing or not an array');
    return out;
  }
  if (hooks.length === 0) add(undefined, 'hooks list is empty');

  hooks.forEach((hook, i) => {
    const id = hookLabel(hook, i);
    if (!isRecord(hook)) {
      add(id, 'hook must be an object');
      return;
    }
    if (desc.trigger(hook) !== 'PreToolUse') add(id, 'trigger must be PreToolUse');
    if (v3) {
      // The matcher is optional (no matcher means every tool); when present it is a string.
      if ('matcher' in hook && typeof hook['matcher'] !== 'string') add(id, 'matcher must be a string');
      const action = hook['action'];
      if (!isRecord(action) || action['type'] !== 'command') {
        add(id, 'action.type must be "command"');
      }
    }
    const command = desc.command(hook);
    if (typeof command !== 'string' || command === '') {
      add(id, 'command is missing');
    } else {
      if (!GUARD_BIN.test(command)) add(id, 'command must run the Guard bin (guard.js)');
      const hasFlag = command.split(/\s+/).includes(ASSUME_SENSITIVE_FLAG);
      if (v3 || format === 'cliAgent') {
        if (hasFlag) add(id, `command must not carry ${ASSUME_SENSITIVE_FLAG}`);
      }
    }
    const timeout = desc.timeout(hook);
    if (timeout !== desc.requiredTimeout) {
      add(id, `timeout must be exactly ${desc.requiredTimeout} (${desc.unit === 's' ? 'seconds' : 'milliseconds'})`);
    }
  });
  return out;
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * Validates the Crew hooks file against the ScriptHook schema and the Crew rules.
 * `guardRoot` is the absolute project root; every command must run
 * `<guardRoot>/packages/guard/dist/bin/guard.js`. Returns every violation found.
 */
export function validateCrewHooks(input: unknown, guardRoot: string): Violation[] {
  const label = FORMATS.crew.label;
  const parsed = parseInput(input, label);
  if ('violation' in parsed) return [parsed.violation];
  const json = parsed.value;
  const out: Violation[] = [];
  const add = (hookId: string | undefined, message: string): void => {
    out.push(
      hookId === undefined
        ? { format: label, message: `${label}: ${message}` }
        : { format: label, hookId, message: `${label}, hook "${hookId}": ${message}` },
    );
  };

  if (!isRecord(json)) {
    add(undefined, 'top level must be a JSON object');
    return out;
  }
  const hooks = FORMATS.crew.hooks(json);
  if (hooks === undefined) {
    add(undefined, 'hooks list is missing or not an array');
    return out;
  }

  const expectedPath = `${normalizePath(guardRoot)}/packages/guard/dist/bin/guard.js`;
  const seen = new Map<string, number>();

  hooks.forEach((hook, i) => {
    const id = hookLabel(hook, i);
    if (!isRecord(hook)) {
      add(id, 'hook must be an object');
      return;
    }
    for (const key of CREW_FIELDS) {
      if (!(key in hook) || hook[key] === undefined) add(id, `missing field "${key}"`);
    }
    if ('event' in hook && hook['event'] !== 'PreToolUse') add(id, 'event must be PreToolUse');
    if ('enabled' in hook && hook['enabled'] !== true) add(id, 'enabled must be true');
    if ('timeout' in hook) {
      const t = hook['timeout'];
      if (typeof t !== 'number' || !Number.isFinite(t)) add(id, 'timeout must be the number 300');
      else if (t > 300) add(id, `timeout ${t} is above 300 seconds (Crew maximum)`);
      else if (t < 300) add(id, `timeout ${t} is below 300 seconds`);
    }
    const matcher = hook['matcher'];
    if ('matcher' in hook) {
      if (typeof matcher !== 'string' || !CREW_MATCHERS.includes(matcher)) {
        add(id, `matcher must be one of ${CREW_MATCHERS.join(', ')}`);
      } else {
        seen.set(matcher, (seen.get(matcher) ?? 0) + 1);
      }
    }
    if ('command' in hook) {
      const c = hook['command'];
      if (typeof c !== 'string') {
        add(id, 'command must be a string');
      } else {
        // A missing or unknown matcher is reported above; only a known matcher fixes the flag.
        if (typeof matcher === 'string' && CREW_MATCHERS.includes(matcher)) {
          const expectedFlag = PROTECTED_TOOLS.includes(matcher)
            ? `${CHECK_PATHS_FLAG}=${matcher}`
            : ASSUME_SENSITIVE_FLAG;
          if (!c.split(/\s+/).includes(expectedFlag)) add(id, `command lacks ${expectedFlag}`);
        }
        if (!CREW_COMMAND_REGEX.test(c)) {
          add(
            id,
            'command must be one plain `node "<absolute path>/packages/guard/dist/bin/guard.js" --assume-sensitive` (or `--check-paths=<fs_read|grep|glob>` matching the matcher) with no operators, redirection or variable assignment',
          );
        } else {
          const m = /^node "([^"]*)" /.exec(c);
          if (m?.[1] !== undefined && normalizePath(m[1]) !== expectedPath) {
            add(id, `command path must be ${expectedPath}`);
          }
        }
      }
    }
  });

  if (hooks.length !== CREW_MATCHERS.length) {
    add(undefined, `must contain exactly ${CREW_MATCHERS.length} hooks, found ${hooks.length}`);
  }
  for (const m of CREW_MATCHERS) {
    const n = seen.get(m) ?? 0;
    if (n !== 1) add(undefined, `matcher "${m}" must appear exactly once, found ${n}`);
  }
  return out;
}

/**
 * Validates the Crew Agent_Spec: `allowedTools` holds only Read_Only_Tools and no
 * `mcpServers` entry has an `autoApprove` key.
 */
export function validateAgentSpec(input: unknown): Violation[] {
  const parsed = parseInput(input, AGENT_SPEC_LABEL);
  if ('violation' in parsed) return [parsed.violation];
  const json = parsed.value;
  const out: Violation[] = [];
  const add = (message: string): void => {
    out.push({ format: AGENT_SPEC_LABEL, message: `${AGENT_SPEC_LABEL}: ${message}` });
  };
  if (!isRecord(json)) {
    add('top level must be a JSON object');
    return out;
  }
  const readOnly: readonly string[] = DEFAULT_POLICY.readOnlyTools;
  const allowed = json['allowedTools'];
  if (allowed !== undefined) {
    if (!Array.isArray(allowed)) {
      add('allowedTools must be an array');
    } else {
      for (const tool of allowed) {
        if (typeof tool === 'string' && PROTECTED_TOOLS.includes(tool)) {
          add(`allowedTools entry ${JSON.stringify(tool)} is protected by the Guard and must not be pre-approved`);
        } else if (typeof tool !== 'string' || !readOnly.includes(tool)) {
          add(`allowedTools entry ${JSON.stringify(tool)} is not a read-only tool`);
        }
      }
    }
  }
  const servers = json['mcpServers'];
  if (servers !== undefined) {
    if (!isRecord(servers)) {
      add('mcpServers must be an object');
    } else {
      for (const [name, entry] of Object.entries(servers)) {
        if (isRecord(entry) && 'autoApprove' in entry) {
          add(`mcpServers entry "${name}" must not have autoApprove`);
        }
      }
    }
  }
  return out;
}
