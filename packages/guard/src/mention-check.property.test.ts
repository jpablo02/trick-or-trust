// Drives the real `runGuard` flow (real Relay, Seal and Guard; in-memory Windows-like Fs) with shell and
// write tools whose input names the key store in many spellings.
import { randomBytes } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { VAR_AGENT_STORE, VAR_LOG } from './config/types.js';
import { denyReason } from './core/deny.js';
import type { GuardDeps } from './deps.js';
import { callJson, ownerMessages, relayPosts, ASSUME } from './e2e/fatigue-support.js';
import { createE2eHarness, type E2eHarness } from './e2e/harness.js';
import { runGuard } from './guard.js';
import { AGENT_KEY_FILE, BINDING_FILE } from './keystore.js';
import { createFakeProcess, createFakeStdin, createMemoryFs, type MemoryFs } from './testing/index.js';

const HOME = 'C:\\Users\\me';
const STORE_PARENT = `${HOME}\\.trick-or-trust`;
const STORE = `${STORE_PARENT}\\agent`;
const OTHER = `${STORE_PARENT}\\agent-other`;
const LOG = 'C:\\logs\\guard.log';
const OFF_LIMITS = `${denyReason('key_store_off_limits')}\n`;

interface World {
  readonly h: E2eHarness;
  readonly fs: MemoryFs;
  run(toolName: string, toolInput: unknown): Promise<{ exitCode: 0 | 2; stderr: string }>;
  logEntries(): Record<string, unknown>[];
}

async function world(): Promise<World> {
  const h = await createE2eHarness();
  const fs = createMemoryFs({ platform: 'win32', cwd: 'C:\\work' });
  const key = h.fs.read(`/store/${AGENT_KEY_FILE}`) ?? '';
  const binding = h.fs.read(`/store/${BINDING_FILE}`) ?? '';
  fs.seedFile(`${STORE}\\${AGENT_KEY_FILE}`, key, 0o600);
  fs.seedFile(`${STORE}\\${BINDING_FILE}`, binding, 0o600);
  fs.seedFile(`${STORE}\\guard.log`, '', 0o600);
  fs.seedFile(`${OTHER}\\x.json`, '{}');
  fs.seedFile(`${STORE_PARENT}\\other.txt`, 'x');
  fs.seedFile('C:\\work\\a.txt', 'x');
  fs.seedJunction(`${HOME}\\jx`, STORE);
  fs.seedSymlink(`${HOME}\\sl`, STORE);
  fs.seedJunction(`${HOME}\\jp`, STORE_PARENT);
  fs.seedJunction(`${HOME}\\jo`, OTHER);
  fs.seedShortName(`${HOME}\\TRICK~1`, STORE_PARENT);
  fs.seedShortName(`${STORE_PARENT}\\AGENTO~1`, OTHER);
  const env = { ...h.env, [VAR_AGENT_STORE]: STORE, [VAR_LOG]: LOG, USERPROFILE: HOME, HOME };
  return {
    h,
    fs,
    async run(toolName, toolInput) {
      const proc = createFakeProcess({ env, argv: ASSUME });
      const deps: GuardDeps = {
        clock: h.clock,
        net: h.net,
        fs,
        stdin: createFakeStdin([callJson(toolName, toolInput)]),
        proc,
        random: (n) => new Uint8Array(randomBytes(n)),
      };
      const exitCode = await runGuard(deps);
      return { exitCode, stderr: proc.stderrText.join('') };
    },
    logEntries() {
      return (fs.read(LOG) ?? '')
        .split('\n')
        .filter((l) => l !== '')
        .map((l) => JSON.parse(l) as Record<string, unknown>);
    },
  };
}

const SEPS = ['\\', '/', '\\\\', '//', '/\\', '\\/'] as const;
const HEADS = ['abs', 'device', 'tilde', 'userprofile', 'home', 'homebrace'] as const;
const DETOURS = ['', '', '', '.', 'zz\\..', '.\\.'] as const;

const spelling = fc.record({
  head: fc.constantFrom(...HEADS),
  lowerDrive: fc.boolean(),
  flips: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
  seps: fc.array(fc.constantFrom(...SEPS), { minLength: 8, maxLength: 8 }),
  detours: fc.array(fc.constantFrom(...DETOURS), { minLength: 8, maxLength: 8 }),
});
type Spelling = {
  head: (typeof HEADS)[number];
  lowerDrive: boolean;
  flips: boolean[];
  seps: (typeof SEPS)[number][];
  detours: (typeof DETOURS)[number][];
};

/** Writes `rest` (segments below the user's home directory) in one of the many spellings. */
function spell(rest: readonly string[], s: Spelling): string {
  const abs = s.head === 'abs' || s.head === 'device';
  const segs = abs ? ['Users', 'me', ...rest] : [...rest];
  const drive = s.lowerDrive ? 'c:' : 'C:';
  const head =
    s.head === 'abs' ? drive
    : s.head === 'device' ? `\\\\?\\${drive}`
    : s.head === 'tilde' ? '~'
    : s.head === 'userprofile' ? '%USERPROFILE%'
    : s.head === 'home' ? '$HOME'
    : '${HOME}';
  let out = head;
  segs.forEach((seg, i) => {
    const sep = i === 0 && s.head === 'device' ? '\\' : (s.seps[i % 8] as string);
    out += sep + (s.flips[i % 8] ? seg.toUpperCase() : seg);
    const detour = s.detours[i % 8] as string;
    if (detour !== '') out += sep + detour;
  });
  return out;
}

const KEY_TAILS = [[], ['agent-key.json'], ['binding.json'], ['guard.log'], ['new', 'deep.txt']] as const;
const insideRest = fc
  .tuple(
    fc.constantFrom(['.trick-or-trust', 'agent'], ['TRICK~1', 'agent'], ['jx'], ['sl'], ['jp', 'agent']),
    fc.constantFrom(...KEY_TAILS),
  )
  .map(([base, tail]) => [...base, ...tail]);

const outsideRest = fc.constantFrom<string[]>(
  ['.trick-or-trust', 'agent-other'],
  ['.trick-or-trust', 'AGENT-OTHER'],
  ['.trick-or-trust', 'agent-other', 'x.json'],
  ['.trick-or-trust', 'agentx'],
  ['jo'],
  ['.trick-or-trust', 'AGENTO~1'],
  ['.trick-or-trust'],
  ['.trick-or-trust', 'other.txt'],
  ['TRICK~1', 'other.txt'],
  ['jp', 'other.txt'],
);

const PREFIXES = ['', 'cat ', 'type "', "echo hi > ", 'rm -rf ', 'Get-Content -Path ', 'copy /y x '] as const;
const SUFFIXES = ['', ' | head', '"', ' && echo done', ';', ' -Force', ' 2>&1'] as const;
const arbText = (path: fc.Arbitrary<string>): fc.Arbitrary<string> =>
  fc.tuple(fc.constantFrom(...PREFIXES), path, fc.constantFrom(...SUFFIXES)).map(([p, x, s]) => `${p}${x}${s}`);

type Shape = 'command' | 'cmd' | 'write' | 'nested';
/** A shell or write tool call with `text` as one of its string values. */
function callOf(shape: Shape, text: string): { tool: string; input: unknown } {
  switch (shape) {
    case 'command':
      return { tool: 'execute_bash', input: { command: text } };
    case 'cmd':
      return { tool: 'bash', input: { cmd: text, explanation: 'x' } };
    case 'write':
      return { tool: 'fs_write', input: { path: 'C:\\work\\a.txt', text } };
    case 'nested':
      return { tool: 'shell', input: { a: { b: ['zz', { c: text }] } } };
  }
}
const arbShape = fc.constantFrom<Shape>('command', 'cmd', 'write', 'nested');

describe('mention check through the real guard flow', () => {
  // Feature: agent-key-store-protection, Property 18: A command that names the store is denied at once
  // **Validates: Requirements 15.1, 15.2, 15.3, 15.9**
  it('Property 18: a call that names the store exits 2 with key_store_off_limits and no side effect', async () => {
    await fc.assert(
      fc.asyncProperty(arbShape, arbText(fc.tuple(insideRest, spelling).map(([r, s]) => spell(r, s))), async (shape, text) => {
        const w = await world();
        const { tool, input } = callOf(shape, text);
        const run = await w.run(tool, input);
        expect(run.exitCode, text).toBe(2);
        expect(run.stderr, text).toBe(OFF_LIMITS);
        const log = w.logEntries();
        expect(log).toHaveLength(1);
        expect(log[log.length - 1], text).toMatchObject({ decision: 'deny', tool, challengeId: '' });
        // No notification, challenge, Relay call, any network call, or retry-denial record.
        expect(ownerMessages(w.h)).toBe(0);
        expect(relayPosts(w.h)).toBe(0);
        expect(w.h.net.requests).toHaveLength(0);
        expect(w.fs.list().some((p) => /retry-denials/i.test(p))).toBe(false);
      }),
      { numRuns: 100 },
    );
  }, 120_000);

  // Feature: agent-key-store-protection, Property 18: A command that names the store is denied at once
  // **Validates: Requirements 15.1, 15.2, 15.3, 15.9**
  it('Property 18: nearby text that does not name the store reaches the existing flow', async () => {
    await fc.assert(
      fc.asyncProperty(arbShape, arbText(fc.tuple(outsideRest, spelling).map(([r, s]) => spell(r, s))), async (shape, text) => {
        const w = await world();
        const { tool, input } = callOf(shape, text);
        const run = await w.run(tool, input);
        // Silent Owner: the existing flow posts one challenge, tells the Owner once, then denies.
        expect(run.exitCode, text).toBe(2);
        expect(run.stderr, text).not.toBe(OFF_LIMITS);
        expect(relayPosts(w.h), text).toBe(1);
        expect(ownerMessages(w.h), text).toBe(1);
      }),
      { numRuns: 100 },
    );
  }, 600_000);
});
