/**
 * Descriptor of every hook config format the Guard ships. A corrected format
 * changes one entry here. All accessors are total: they return `undefined`
 * when the shape is wrong, so validators report a violation instead of throwing.
 */

export type FormatName = 'ide' | 'cli' | 'cliAgent' | 'crew';

export type Unit = 's' | 'ms';

export type FormatDescriptor = {
  readonly name: FormatName;
  readonly label: string;
  readonly file: string;
  readonly unit: Unit;
  readonly requiredTimeout: number;
  readonly hooks: (json: unknown) => readonly unknown[] | undefined;
  readonly trigger: (hook: unknown) => unknown;
  readonly command: (hook: unknown) => unknown;
  readonly timeout: (hook: unknown) => unknown;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function arrayField(value: unknown, key: string): readonly unknown[] | undefined {
  const v = field(value, key);
  return Array.isArray(v) ? v : undefined;
}

const ideLike = {
  unit: 's',
  requiredTimeout: 300,
  hooks: (j: unknown) => arrayField(j, 'hooks'),
  trigger: (h: unknown) => field(h, 'trigger'),
  command: (h: unknown) => field(field(h, 'action'), 'command'),
  timeout: (h: unknown) => field(h, 'timeout'),
} as const;

export const FORMATS: Readonly<Record<FormatName, FormatDescriptor>> = Object.freeze({
  ide: { name: 'ide', label: 'Kiro IDE hook file', file: 'hooks/ide.json', ...ideLike },
  cli: { name: 'cli', label: 'Kiro CLI hook file', file: 'hooks/cli-v3.json', ...ideLike },
  cliAgent: {
    name: 'cliAgent',
    label: 'Kiro CLI agent hook snippet',
    file: 'hooks/cli-agent-snippet.json',
    unit: 'ms',
    requiredTimeout: 300_000,
    hooks: (j) => arrayField(field(j, 'hooks'), 'preToolUse'),
    trigger: () => 'PreToolUse',
    command: (h) => field(h, 'command'),
    timeout: (h) => field(h, 'timeout_ms'),
  },
  crew: {
    name: 'crew',
    label: 'Kiro Crew hooks file',
    file: 'hooks/crew-hooks.json',
    unit: 's',
    requiredTimeout: 300,
    hooks: (j) => arrayField(j, 'hooks'),
    trigger: (h) => field(h, 'event'),
    command: (h) => field(h, 'command'),
    timeout: (h) => field(h, 'timeout'),
  },
});
