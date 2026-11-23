import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CREW_MATCHERS, validateCrewHooks, type Violation } from './index.js';

// Feature: guard, Property 53: Crew hook file validation
// **Validates: Requirements 14.4, 14.6, 14.7, 14.10, 14.12, 14.13, 14.19**

const LABEL = 'Kiro Crew hooks file';
const NUM_RUNS = 150;

type Hook = Record<string, unknown>;
type CrewFile = { hooks: Hook[] };

// A segment starts and ends with a letter or digit; spaces, dots, dashes and non-ASCII letters sit inside.
const edge = fc.constantFrom(...'abcXYZ019ñáéüÑ日本'.split(''));
const inner = fc.constantFrom(...'abc Z09 ._-ñéü日'.split(''));
const segment = fc
  .tuple(edge, fc.array(inner, { maxLength: 8 }), edge)
  .map(([a, mid, b]) => `${a}${mid.join('')}${b}`);
const segments = fc.array(segment, { minLength: 1, maxLength: 4 });

const guardRoot = fc.oneof(
  fc
    .tuple(fc.constantFrom('C', 'D', 'e', 'Z'), segments, fc.constantFrom('\\', '/'))
    .map(([d, s, sep]) => `${d}:${sep}${s.join(sep)}`),
  segments.map((s) => `/${s.join('/')}`),
);

function commandFor(root: string, matcher: string): string {
  const flag = ['fs_read', 'grep', 'glob'].includes(matcher) ? `--check-paths=${matcher}` : '--assume-sensitive';
  return `node "${root}/packages/guard/dist/bin/guard.js" ${flag}`;
}

function crewFile(root: string, ids: readonly string[]): CrewFile {
  return {
    hooks: CREW_MATCHERS.map((matcher, i) => ({
      id: ids[i] ?? `ttt-${i}`,
      name: `Guard ${matcher}`,
      event: 'PreToolUse',
      matcher,
      command: commandFor(root, matcher),
      timeout: 300,
      enabled: true,
    })),
  };
}

const idArb = fc.stringMatching(/^[a-z][a-z0-9-]{2,10}$/);
const idsArb = fc.uniqueArray(idArb, { minLength: 6, maxLength: 6 });
const indexArb = fc.integer({ min: 0, max: 5 });

const base = fc.record({ root: guardRoot, ids: idsArb, index: indexArb });

function label(h: Hook): string {
  return String(h['id'] ?? h['name']);
}

function forHook(v: Violation[], id: string): Violation[] {
  return v.filter((x) => x.hookId === id);
}

function fileLevel(v: Violation[]): Violation[] {
  return v.filter((x) => x.hookId === undefined);
}

function expectNamed(v: Violation[]): void {
  for (const x of v) {
    expect(x.format).toBe(LABEL);
    expect(x.message).toContain(LABEL);
  }
}

describe('Property 53: Crew hook file validation', () => {
  it('reports no violation for a correct file with any absolute guard root', () => {
    fc.assert(
      fc.property(base, ({ root, ids }) => {
        expect(validateCrewHooks(crewFile(root, ids), root)).toEqual([]);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('reports exactly one violation for a removed field (matcher also breaks the matcher set)', () => {
    const field = fc.constantFrom('id', 'name', 'event', 'command', 'timeout', 'enabled', 'matcher');
    fc.assert(
      fc.property(base, field, ({ root, ids, index }, key) => {
        const f = crewFile(root, ids);
        const hook = f.hooks[index] as Hook;
        const matcher = hook['matcher'] as string;
        delete hook[key];
        const v = validateCrewHooks(f, root);
        expectNamed(v);
        const own = forHook(v, label(hook));
        expect(own).toHaveLength(1);
        expect(own[0]?.message).toContain(`missing field "${key}"`);
        if (key === 'matcher') {
          const rest = fileLevel(v);
          expect(rest).toHaveLength(1);
          expect(rest[0]?.message).toContain(`matcher "${matcher}" must appear exactly once, found 0`);
          expect(v).toHaveLength(2);
        } else {
          expect(v).toHaveLength(1);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('reports exactly one violation for an event other than PreToolUse', () => {
    const event = fc.string({ maxLength: 12 }).filter((s) => s !== 'PreToolUse');
    fc.assert(
      fc.property(base, event, ({ root, ids, index }, ev) => {
        const f = crewFile(root, ids);
        (f.hooks[index] as Hook)['event'] = ev;
        const v = validateCrewHooks(f, root);
        expectNamed(v);
        expect(v).toHaveLength(1);
        expect(v[0]?.hookId).toBe(ids[index]);
        expect(v[0]?.message).toContain('event must be PreToolUse');
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('reports exactly one violation when enabled is not true', () => {
    const enabled = fc.constantFrom<unknown>(false, 'true', 1, 0, null, 'yes', {});
    fc.assert(
      fc.property(base, enabled, ({ root, ids, index }, value) => {
        const f = crewFile(root, ids);
        (f.hooks[index] as Hook)['enabled'] = value;
        const v = validateCrewHooks(f, root);
        expectNamed(v);
        expect(v).toHaveLength(1);
        expect(v[0]?.hookId).toBe(ids[index]);
        expect(v[0]?.message).toContain('enabled must be true');
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('reports exactly one violation for any integer timeout other than 300', () => {
    const timeout = fc.integer({ min: -1_000_000, max: 1_000_000 }).filter((n) => n !== 300);
    fc.assert(
      fc.property(base, timeout, ({ root, ids, index }, t) => {
        const f = crewFile(root, ids);
        (f.hooks[index] as Hook)['timeout'] = t;
        const v = validateCrewHooks(f, root);
        expectNamed(v);
        expect(v).toHaveLength(1);
        expect(v[0]?.hookId).toBe(ids[index]);
        expect(v[0]?.message).toContain(t > 300 ? 'above 300' : 'below 300');
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('reports a command without --assume-sensitive and only that hook', () => {
    fc.assert(
      fc.property(base, ({ root, ids, index }) => {
        const f = crewFile(root, ids);
        const hook = f.hooks[index] as Hook;
        hook['command'] = String(hook['command']).replace(/ --(?:assume-sensitive|check-paths=\w+)$/, '');
        const v = validateCrewHooks(f, root);
        expectNamed(v);
        expect(fileLevel(v)).toEqual([]);
        expect(forHook(v, ids[index] as string)).toHaveLength(v.length);
        expect(v.some((x) => x.message.includes('command lacks --'))).toBe(true);
        expect(v.length).toBeLessThanOrEqual(2);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('reports exactly one violation for a relative path in the command', () => {
    fc.assert(
      fc.property(base, segments, ({ root, ids, index }, rel) => {
        const f = crewFile(root, ids);
        const hook = f.hooks[index] as Hook;
        hook['command'] = commandFor(rel.join('/'), String(hook['matcher'])).replace(/^node "\//, 'node "');
        const v = validateCrewHooks(f, root);
        expectNamed(v);
        expect(v).toHaveLength(1);
        expect(v[0]?.hookId).toBe(ids[index]);
        expect(v[0]?.message).toContain('plain `node');
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('reports exactly one violation for a shell operator, redirection or NAME=value prefix', () => {
    const suffix = fc
      .tuple(fc.constantFrom('&', '&&', '|', '||', ';', '>', '>>', '<', '2>'), fc.constantFrom('calc', 'x', 'out.txt'))
      .map(([op, arg]) => ` ${op} ${arg}`);
    const prefix = fc
      .tuple(fc.stringMatching(/^[A-Z_][A-Z0-9_]{0,6}$/), fc.stringMatching(/^[a-z0-9]{1,5}$/))
      .map(([n, val]) => `${n}=${val} `);
    const mutation = fc.oneof(
      suffix.map((s) => (c: string) => `${c}${s}`),
      prefix.map((p) => (c: string) => `${p}${c}`),
    );
    fc.assert(
      fc.property(base, mutation, ({ root, ids, index }, mutate) => {
        const f = crewFile(root, ids);
        const hook = f.hooks[index] as Hook;
        hook['command'] = mutate(String(hook['command']));
        const v = validateCrewHooks(f, root);
        expectNamed(v);
        expect(v).toHaveLength(1);
        expect(v[0]?.hookId).toBe(ids[index]);
        expect(v[0]?.message).toContain('plain `node');
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('reports a changed matcher on the named hook and in the matcher set', () => {
    const other = fc.string({ minLength: 1, maxLength: 12 }).filter((s) => !CREW_MATCHERS.includes(s));
    fc.assert(
      fc.property(base, other, ({ root, ids, index }, m) => {
        const f = crewFile(root, ids);
        const hook = f.hooks[index] as Hook;
        const original = hook['matcher'] as string;
        hook['matcher'] = m;
        hook['command'] = commandFor(root, 'execute_bash');
        const v = validateCrewHooks(f, root);
        expectNamed(v);
        const own = forHook(v, ids[index] as string);
        expect(own).toHaveLength(1);
        expect(own[0]?.message).toContain('matcher must be one of');
        const rest = fileLevel(v);
        expect(rest).toHaveLength(1);
        expect(rest[0]?.message).toContain(`matcher "${original}" must appear exactly once, found 0`);
        expect(v).toHaveLength(2);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('reports a matcher swapped for another required one as a duplicate and a gap', () => {
    fc.assert(
      fc.property(base, fc.integer({ min: 1, max: 5 }), ({ root, ids, index }, shift) => {
        const f = crewFile(root, ids);
        const hook = f.hooks[index] as Hook;
        const original = hook['matcher'] as string;
        const dup = CREW_MATCHERS[(index + shift) % 6] as string;
        hook['matcher'] = dup;
        hook['command'] = commandFor(root, dup);
        const v = validateCrewHooks(f, root);
        expectNamed(v);
        expect(forHook(v, ids[index] as string)).toEqual([]);
        const rest = fileLevel(v).map((x) => x.message);
        expect(rest).toHaveLength(2);
        expect(rest.some((m) => m.includes(`matcher "${original}" must appear exactly once, found 0`))).toBe(true);
        expect(rest.some((m) => m.includes(`matcher "${dup}" must appear exactly once, found 2`))).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
