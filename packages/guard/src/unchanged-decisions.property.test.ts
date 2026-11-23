// Feature: agent-key-store-protection, Property 19: Calls that do not name the store keep their decision
// For calls that do not name the store, exit code, deny code and Relay calls equal those of the
// pre-change flow (V1 key, POSIX) and of a Key_File_V1 and a Key_File_V2 store on Windows.
// **Validates: Requirements 15.6, 16.1, 16.5, 16.6**
import { randomBytes } from 'node:crypto';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { VAR_AGENT_STORE, VAR_LOG } from './config/types.js';
import { denyReason } from './core/deny.js';
import { printKeyFileV2 } from './core/key-file.js';
import type { GuardDeps } from './deps.js';
import { callJson, ownerMessages, relayPosts, ASSUME } from './e2e/fatigue-support.js';
import { createE2eHarness, type E2eHarness } from './e2e/harness.js';
import { APPROVED_LINE, runGuard } from './guard.js';
import { AGENT_KEY_FILE, BINDING_FILE } from './keystore.js';
import { createFakeDpapi } from './testing/dpapi.js';
import { createMemoryFs } from './testing/fs.js';
import { createFakeProcess, createFakeStdin } from './testing/io.js';
import type { TestKey } from './testing/keys.js';

type World = 'posix-v1' | 'win-v1' | 'win-v2';
const WORLDS: readonly World[] = ['posix-v1', 'win-v1', 'win-v2'];
type Answer = 'owner' | 'attacker' | 'silent';

interface Observed {
  readonly exitCode: number;
  readonly decision: string | undefined;
  readonly posts: number;
  readonly messages: number;
  readonly logLines: number;
}

const WIN_STORE = 'C:\\store';
const WIN_LOG = 'C:\\logs\\guard.log';

/** Seeds a Windows-flavored file system for the Guard and returns it with its environment. */
async function winWorld(h: E2eHarness, version: 1 | 2): Promise<{ fs: ReturnType<typeof createMemoryFs>; env: Record<string, string> }> {
  const fs = createMemoryFs({ platform: 'win32', cwd: 'C:\\work', now: () => h.clock.now() });
  fs.seedDir('C:\\work');
  const agent: TestKey = h.keys.agent;
  const keyText =
    version === 1
      ? JSON.stringify({ v: 1, privateJwk: agent.privateJwk })
      : printKeyFileV2({
          v: 2,
          protection: 'dpapi',
          did: agent.did,
          publicJwk: agent.publicJwk,
          blob: await blobOf(agent),
        });
  fs.seedFile(`${WIN_STORE}\\${AGENT_KEY_FILE}`, keyText);
  fs.seedFile(`${WIN_STORE}\\${BINDING_FILE}`, JSON.stringify({ v: 1, credential: await h.bindingFor() }));
  return { fs, env: { ...h.env, [VAR_AGENT_STORE]: WIN_STORE, [VAR_LOG]: WIN_LOG } };
}

async function blobOf(agent: TestKey): Promise<string> {
  const r = await createFakeDpapi().protect(Buffer.from(JSON.stringify(agent.privateJwk)).toString('base64'));
  return r.ok ? r.value : '';
}

async function observe(world: World, answer: Answer, argv: readonly string[], stdin: string): Promise<Observed> {
  const h = await createE2eHarness();
  h.respondWith(answer === 'silent' ? undefined : answer === 'owner' ? h.keys.owner : h.keys.attacker);
  if (world === 'posix-v1') {
    const run = await h.runGuard({ argv, stdin });
    return {
      exitCode: run.exitCode,
      decision: run.log[0]?.['decision'] as string | undefined,
      posts: relayPosts(h),
      messages: ownerMessages(h),
      logLines: run.log.length,
    };
  }
  const { fs, env } = await winWorld(h, world === 'win-v1' ? 1 : 2);
  const proc = createFakeProcess({ env, argv });
  const deps: GuardDeps = {
    clock: h.clock,
    net: h.net,
    fs,
    stdin: createFakeStdin([stdin]),
    proc,
    random: (n) => new Uint8Array(randomBytes(n)),
    dpapi: createFakeDpapi(),
  };
  const exitCode = await runGuard(deps);
  const log = (fs.read(WIN_LOG) ?? '')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  return {
    exitCode,
    decision: log[0]?.['decision'] as string | undefined,
    posts: relayPosts(h),
    messages: ownerMessages(h),
    logLines: log.length,
  };
}

const arbName = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_]{0,11}$/);
const arbValue = fc.stringMatching(/^[A-Za-z0-9]{1,12}$/);
const arbInput = fc.dictionary(fc.stringMatching(/^[a-z]{1,6}$/), arbValue, { minKeys: 1, maxKeys: 3 });

describe('Property 19: Calls that do not name the store keep their decision', () => {
  it('non-sensitive calls exit 0 with no Relay call, message or log line in every world', async () => {
    await fc.assert(
      fc.asyncProperty(arbValue, fc.constantFrom(...WORLDS), async (path, world) => {
        const seen = await observe(world, 'silent', [], callJson('fs_read', { path }));
        expect(seen).toEqual({ exitCode: 0, decision: undefined, posts: 0, messages: 0, logLines: 0 });
      }),
      { numRuns: 100 },
    );
  }, 120_000);

  it('sensitive calls go to the approval flow and decide the same on V1 and V2 keys', async () => {
    await fc.assert(
      fc.asyncProperty(arbName, arbInput, fc.constantFrom<Answer>('owner', 'attacker'), async (tool, input, answer) => {
        const stdin = callJson(tool, input);
        const [base, v1, v2] = await Promise.all(WORLDS.map((w) => observe(w, answer, ASSUME, stdin)));
        const expected: Observed =
          answer === 'owner'
            ? { exitCode: 0, decision: 'allow', posts: 1, messages: 1, logLines: 1 }
            : { exitCode: 2, decision: 'deny', posts: 1, messages: 1, logLines: 1 };
        expect(base).toEqual(expected);
        expect(v1).toEqual(expected);
        expect(v2).toEqual(expected);
      }),
      { numRuns: 100 },
    );
  }, 600_000);

  it('shell calls that do not name the store follow the classifier on V1 and V2 keys alike', async () => {
    await fc.assert(
      fc.asyncProperty(arbValue, fc.constantFrom('pwd', 'curl'), async (arg, command) => {
        const stdin = callJson('execute_bash', { command: `${command} ${arg}` });
        const [base, v1, v2] = await Promise.all(WORLDS.map((w) => observe(w, 'owner', [], stdin)));
        const expected: Observed =
          command === 'pwd'
            ? { exitCode: 0, decision: undefined, posts: 0, messages: 0, logLines: 0 }
            : { exitCode: 0, decision: 'allow', posts: 1, messages: 1, logLines: 1 };
        expect(base).toEqual(expected);
        expect(v1).toEqual(expected);
        expect(v2).toEqual(expected);
      }),
      { numRuns: 100 },
    );
  }, 600_000);
});

// Feature: doctor-command, Property 17: Guard decisions and streams are unchanged except for the approval line
// **Validates: Requirements 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7**
describe('Property 17: Guard decisions and streams are unchanged except for the approval line', () => {
  it('stdout is always empty; stderr is the approval line only for an approved sensitive allow that was logged', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbName,
        arbInput,
        fc.constantFrom<Answer | 'nonsensitive'>('owner', 'attacker', 'silent', 'nonsensitive'),
        async (tool, input, answer) => {
          const h = await createE2eHarness();
          h.respondWith(answer === 'owner' ? h.keys.owner : answer === 'attacker' ? h.keys.attacker : undefined);
          const stdin = answer === 'nonsensitive' ? callJson('fs_read', input) : callJson(tool, input);
          const run = await h.runGuard({ argv: answer === 'nonsensitive' ? [] : ASSUME, stdin });
          const stderr = run.stderr.join('');
          const logged = run.log.some((e) => e['decision'] === 'allow');

          // Stdout is always empty (Requirements 12.2, 12.6).
          expect(run.proc.stdoutText).toEqual([]);

          if (answer === 'owner') {
            // Approved sensitive allow with a successful log append: exit 0 and exactly the approval line.
            expect(run.exitCode).toBe(0);
            expect(logged).toBe(true);
            expect(run.stderr).toEqual([`${APPROVED_LINE}\n`]);
          } else if (answer === 'nonsensitive') {
            // Pre-change behavior: allow, nothing written anywhere.
            expect(run.exitCode).toBe(0);
            expect(run.stderr).toEqual([]);
            expect(run.log).toEqual([]);
          } else {
            // Denials keep their exit code and their own message, never the approval line.
            expect(run.exitCode).toBe(2);
            expect(stderr).not.toContain(APPROVED_LINE);
            expect(stderr).toBe(`${denyReason(answer === 'attacker' ? 'signature_mismatch' : 'owner_no_answer')}\n`);
          }
        },
      ),
      { numRuns: 100 },
    );
  }, 600_000);
});
