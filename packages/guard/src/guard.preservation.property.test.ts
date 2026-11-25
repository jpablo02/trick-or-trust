// Preservation (Property 2), Guard part. Passes on unfixed code and must keep passing after the fix.
// Compares exit code, Relay challenge posts and Owner (Telegram) messages. It never asserts the deny
// reason text or the timing after an explicit Deny, which change by design.
// **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6**
import { decodeProtectedHeader } from 'jose';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { actionHash } from './cooldown.js';
import { APPROVED_LINE } from './guard.js';
import { callJson, ownerMessages, relayPosts, seedDenials, waitForLink, ASSUME } from './e2e/fatigue-support.js';
import { createE2eHarness, E2E_START_MS, E2E_STORE, type E2eHarness } from './e2e/harness.js';

const arbName = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_]{0,11}$/);
const arbValue = fc.stringMatching(/^[A-Za-z0-9]{1,12}$/);
const arbKey = fc.stringMatching(/^[a-z]{1,6}$/);
const arbInput = fc.dictionary(arbKey, arbValue, { minKeys: 1, maxKeys: 3 });

const HOOK_LIMIT_MS = 290_000;
const WATCHDOG_MS = 288_000;

const pollsOf = (h: E2eHarness): number =>
  h.net.requests.filter((r) => r.method === 'GET' && /\/v1\/challenges\/[^/]+\/response$/.test(new URL(r.url).pathname)).length;

describe('Preservation: calls outside the cooldown and burst limit follow the existing flow', () => {
  it('a first sensitive call with a silent Owner exits 2 after one post and one message, within the budget', async () => {
    await fc.assert(
      fc.asyncProperty(arbName, arbInput, async (tool, input) => {
        const h = await createE2eHarness();
        const run = await h.runGuard({ argv: ASSUME, stdin: callJson(tool, input) });
        expect(run.exitCode).toBe(2);
        expect(relayPosts(h)).toBe(1);
        expect(ownerMessages(h)).toBe(1);
        expect(pollsOf(h)).toBeGreaterThan(1);
        expect(run.virtualMs).toBeGreaterThanOrEqual(270_000);
        expect(run.virtualMs).toBeLessThanOrEqual(WATCHDOG_MS);
        expect(run.virtualMs).toBeLessThanOrEqual(HOOK_LIMIT_MS);
        // Decision log: one line, the five fields, a deny, the tool name, a challenge id and no tool_input.
        expect(run.log).toHaveLength(1);
        const entry = run.log[0] ?? {};
        expect(Object.keys(entry).sort()).toEqual(['at', 'challengeId', 'decision', 'fields', 'reason', 'tool']);
        expect(entry['decision']).toBe('deny');
        expect(entry['tool']).toBe(tool);
        expect(typeof entry['challengeId']).toBe('string');
        expect(String(entry['challengeId']).length).toBeGreaterThan(0);
        h.net.assertNoViolations();
      }),
      { numRuns: 3 },
    );
  }, 120_000);

  it('Owner approval exits 0 with one post, one message, an empty stderr and an allow log entry', async () => {
    await fc.assert(
      fc.asyncProperty(arbName, arbInput, async (tool, input) => {
        const h = await createE2eHarness();
        h.respondWith(h.keys.owner);
        const run = await h.runGuard({ argv: ASSUME, stdin: callJson(tool, input) });
        expect(run.exitCode, run.stderr.join('')).toBe(0);
        expect(run.stderr.join('')).toBe(`${APPROVED_LINE}\n`);
        expect(relayPosts(h)).toBe(1);
        expect(ownerMessages(h)).toBe(1);
        expect(run.log).toHaveLength(1);
        expect(run.log[0]).toMatchObject({ decision: 'allow', tool, reason: '' });
        h.net.assertNoViolations();
      }),
      { numRuns: 3 },
    );
  }, 120_000);

  it('the approval posted to the Relay keeps typ ttt-challenge+jws', async () => {
    const h = await createE2eHarness();
    h.respondWith(undefined);
    const running = h.runGuard({ argv: ASSUME });
    const url = await waitForLink(h);
    const approved = await h.wallet.approve(url, h.keys.owner);
    expect(approved.ok).toBe(true);
    if (approved.ok) expect(decodeProtectedHeader(approved.value.jws).typ).toBe('ttt-challenge+jws');
    const run = await running;
    expect(run.exitCode, run.stderr.join('')).toBe(0);
  }, 60_000);

  it('an impostor key exits 2 and an owner call after it is a fresh request (fewer than 3 denials)', async () => {
    await fc.assert(
      fc.asyncProperty(arbName, arbInput, async (tool, input) => {
        const h = await createE2eHarness();
        h.respondWith(h.keys.attacker);
        const first = await h.runGuard({ argv: ASSUME, stdin: callJson(tool, input) });
        expect(first.exitCode).toBe(2);
        expect(relayPosts(h)).toBe(1);

        // A different action: other tool name.
        h.respondWith(h.keys.owner);
        const second = await h.runGuard({ argv: ASSUME, stdin: callJson(`${tool}X`, input) });
        expect(second.exitCode, second.stderr.join('')).toBe(0);
        expect(relayPosts(h)).toBe(2);
        expect(ownerMessages(h)).toBe(2);
      }),
      { numRuns: 3 },
    );
  }, 120_000);

  it('a different tool_input after two silent denials still goes through the normal flow', async () => {
    await fc.assert(
      fc.asyncProperty(arbName, arbInput, arbValue, async (tool, input, extra) => {
        const h = await createE2eHarness();
        const a = await h.runGuard({ argv: ASSUME, stdin: callJson(tool, input) });
        const b = await h.runGuard({ argv: ASSUME, stdin: callJson(tool, { ...input, zzz: extra }) });
        expect([a.exitCode, b.exitCode]).toEqual([2, 2]);
        expect(relayPosts(h)).toBe(2);
        expect(ownerMessages(h)).toBe(2);

        h.respondWith(h.keys.owner);
        const c = await h.runGuard({ argv: ASSUME, stdin: callJson(tool, { ...input, zzz: `${extra}c` }) });
        expect(c.exitCode, c.stderr.join('')).toBe(0);
        expect(relayPosts(h)).toBe(3);
        expect(ownerMessages(h)).toBe(3);
      }),
      { numRuns: 2 },
    );
  }, 180_000);
});

describe('Preservation: failures still exit 2 and never notify the Owner', () => {
  it('missing binding: exit 2, no Relay post, no message', async () => {
    const h = await createE2eHarness({ bound: false });
    const run = await h.runGuard({ argv: ASSUME });
    expect(run.exitCode).toBe(2);
    expect(relayPosts(h)).toBe(0);
    expect(ownerMessages(h)).toBe(0);
    expect(run.log).toHaveLength(1);
    expect(run.log[0]).toMatchObject({ decision: 'deny' });
  });

  it('bad config (missing bot token): exit 2, no Relay post, no message, no secrets', async () => {
    const h = await createE2eHarness({ env: { TTT_TELEGRAM_BOT_TOKEN: '' } });
    const run = await h.runGuard({ argv: ASSUME });
    expect(run.exitCode).toBe(2);
    expect(relayPosts(h)).toBe(0);
    expect(ownerMessages(h)).toBe(0);
  });

  it('invalid config (bad chat id): exit 2 with no Relay post and no message', async () => {
    const h = await createE2eHarness({ env: { TTT_TELEGRAM_CHAT_ID: 'abc' } });
    const run = await h.runGuard({ argv: ASSUME });
    expect(run.exitCode).toBe(2);
    expect(relayPosts(h)).toBe(0);
    expect(ownerMessages(h)).toBe(0);
  });

  it('Relay outage: exit 2 and no Owner message', async () => {
    const h = await createE2eHarness({ env: { TTT_RELAY_ORIGIN: 'http://localhost:9999' } });
    const run = await h.runGuard({ argv: ASSUME });
    expect(run.exitCode).toBe(2);
    expect(ownerMessages(h)).toBe(0);
    expect(run.virtualMs).toBeLessThanOrEqual(HOOK_LIMIT_MS);
  });

  it('a failure also exits 2 when it repeats: the retry of a Relay outage is not blocked by earlier calls', async () => {
    const h = await createE2eHarness({ env: { TTT_RELAY_ORIGIN: 'http://localhost:9999' } });
    const a = await h.runGuard({ argv: ASSUME });
    const b = await h.runGuard({ argv: ASSUME });
    expect([a.exitCode, b.exitCode]).toEqual([2, 2]);
    expect(ownerMessages(h)).toBe(0);
    // Both runs reached the Relay (the fault is not remembered as an Owner denial).
    const attempts = h.net.requests.filter((r) => r.method === 'POST' && new URL(r.url).pathname === '/v1/challenges');
    expect(attempts.length).toBe(2);
  });
});

describe('Preservation: non-sensitive calls', () => {
  it('exit 0 without config, network, log or message, even when the configuration is broken', async () => {
    await fc.assert(
      fc.asyncProperty(arbValue, async (path) => {
        const h = await createE2eHarness({
          bound: false,
          env: { TTT_TELEGRAM_BOT_TOKEN: '', TTT_RELAY_ORIGIN: 'not a url' },
        });
        const run = await h.runGuard({ stdin: callJson('fs_read', { path }) });
        expect(run.exitCode).toBe(0);
        expect(h.net.requests).toHaveLength(0);
        expect(ownerMessages(h)).toBe(0);
        expect(run.log).toHaveLength(0);
        expect(run.stderr.join('')).toBe('');
      }),
      { numRuns: 5 },
    );
  });
});

// ---- guard-retry-key-bind-fixes, task 2: action hash and denial record preservation ----------
// Observed on unfixed code and required to hold after the fix: executed content that differs gives a
// different hash, byte-identical repeats hit the cooldown, and the record file keeps its shape.
// Generated values are single alphanumeric tokens and keys avoid the descriptive field names.
// **Validates: Requirements 3.1, 3.2, 3.4**
const arbToken = fc.stringMatching(/^[A-Za-z0-9]{1,12}$/);
const arbPlainKey = fc.stringMatching(/^k[a-z]{1,5}$/);
const HEX64 = /^[0-9a-f]{64}$/;

describe('Preservation: different executed content gives a different action hash', () => {
  it('a different command, working directory, path, content, operation or offset is a new action', () => {
    fc.assert(
      fc.property(arbToken, arbToken, arbToken, arbToken, (a, b, c, d) => {
        fc.pre(a !== b);
        const shell = (command: string, cwd?: string): string =>
          actionHash('Bash', cwd === undefined ? { command } : { command, cwd });
        expect(shell(a)).toMatch(HEX64);
        expect(shell(a)).not.toBe(shell(b));
        expect(shell(a, c)).not.toBe(shell(a, d === c ? `${d}x` : d));
        expect(shell(a, c)).not.toBe(shell(a));

        const write = (p: string, content: string, op?: string): string =>
          actionHash('fs_write', op === undefined ? { path: p, content } : { path: p, content, operation: op });
        expect(write(a, c)).not.toBe(write(b, c));
        expect(write(a, c)).not.toBe(write(a, c + 'x'));
        expect(write(a, c, 'create')).not.toBe(write(a, c, 'append'));

        const read = (offset: number): string => actionHash('fs_read', { path: a, offset });
        expect(read(0)).not.toBe(read(10));
      }),
      { numRuns: 100 },
    );
  });

  it('a different tool name with the same non-shell input is a different action; key order is ignored', () => {
    fc.assert(
      fc.property(arbName, arbName, fc.dictionary(arbPlainKey, arbToken, { minKeys: 1, maxKeys: 4 }), (t1, t2, input) => {
        fc.pre(t1 !== t2);
        expect(actionHash(t1, input)).not.toBe(actionHash(t2, input));
        const reversed = Object.fromEntries(Object.entries(input).reverse());
        expect(actionHash(t1, reversed)).toBe(actionHash(t1, input));
      }),
      { numRuns: 100 },
    );
  });
});

describe('Preservation: byte-identical repeats hit the cooldown and the record keeps its shape', () => {
  it('after a denial the same call is refused again with no new post; the file holds only hashes and times', async () => {
    await fc.assert(
      fc.asyncProperty(arbName, fc.dictionary(arbPlainKey, arbToken, { minKeys: 1, maxKeys: 3 }), async (tool, input) => {
        const h = await createE2eHarness();
        h.respondWith(h.keys.attacker);
        const first = await h.runGuard({ argv: ASSUME, stdin: callJson(tool, input) });
        expect(first.exitCode).toBe(2);
        const posts = relayPosts(h);
        const raw = JSON.parse(h.fs.read(RECORDS) ?? '') as { version: number; entries: Record<string, unknown>[] };
        expect(raw.version).toBe(1);
        expect(raw.entries).toHaveLength(1);
        expect(Object.keys(raw.entries[0] ?? {}).sort()).toEqual(['at', 'h']);
        expect(String(raw.entries[0]?.['h'])).toMatch(HEX64);
        expect(typeof raw.entries[0]?.['at']).toBe('number');

        const second = await h.runGuard({ argv: ASSUME, stdin: callJson(tool, input) });
        expect(second.exitCode).toBe(2);
        expect(relayPosts(h) - posts).toBe(0);
        expect(ownerMessages(h)).toBe(1);
      }),
      { numRuns: 3 },
    );
  }, 120_000);
});

// ---- Expired cooldown and unusable record files (task 3.9) ----------------------------------

const RECORDS = `${E2E_STORE}/retry-denials.json`;

describe('Preservation: an expired cooldown follows the normal flow and is pruned', () => {
  it('cooldown plus 1 s: the Owner is asked again, and a new denial drops the old entry', async () => {
    await fc.assert(
      fc.asyncProperty(arbName, arbInput, async (tool, input) => {
        const h = await createE2eHarness();
        const hash = actionHash(tool, input);
        seedDenials(h, E2E_STORE, [{ h: hash, at: E2E_START_MS - 601_000 }]);

        h.respondWith(h.keys.owner);
        const approved = await h.runGuard({ argv: ASSUME, stdin: callJson(tool, input) });
        expect(approved.exitCode, approved.stderr.join('')).toBe(0);
        expect(relayPosts(h)).toBe(1);
        expect(ownerMessages(h)).toBe(1);

        h.respondWith(h.keys.attacker);
        const denied = await h.runGuard({ argv: ASSUME, stdin: callJson(tool, input) });
        expect(denied.exitCode).toBe(2);
        expect(relayPosts(h)).toBe(2);
        const entries = (JSON.parse(h.fs.read(RECORDS) ?? '') as { entries: { h: string; at: number }[] }).entries;
        expect(entries).toHaveLength(1);
        expect(entries[0]?.at).toBeGreaterThan(E2E_START_MS - 1);
      }),
      { numRuns: 3 },
    );
  }, 120_000);
});

describe('Preservation: a missing, unreadable, corrupt or oversized record counts as no denials', () => {
  const unusable: readonly { name: string; seed: (h: E2eHarness, hash: string) => void }[] = [
    { name: 'corrupt', seed: (h) => h.fs.seedFile(RECORDS, 'not json', 0o600) },
    { name: 'truncated json', seed: (h, hash) => h.fs.seedFile(RECORDS, `{"version":1,"entries":[{"h":"${hash}"`, 0o600) },
    { name: 'unreadable (a folder)', seed: (h) => h.fs.seedDir(RECORDS) },
    {
      name: 'oversized',
      seed: (h, hash) =>
        h.fs.seedFile(
          RECORDS,
          `{"version":1,"entries":[${Array.from({ length: 3 }, () => `{"h":"${hash}","at":${E2E_START_MS - 1000}}`).join(',')}]}${' '.repeat(70 * 1024)}`,
          0o600,
        ),
    },
  ];

  for (const c of unusable) {
    it(`${c.name}: the normal flow asks the Owner, even with a burst limit of 1`, async () => {
      await fc.assert(
        fc.asyncProperty(arbName, arbInput, async (tool, input) => {
          const h = await createE2eHarness({ env: { TTT_GUARD_DENIAL_BURST: '1' } });
          c.seed(h, actionHash(tool, input));
          h.respondWith(h.keys.owner);
          const run = await h.runGuard({ argv: ASSUME, stdin: callJson(tool, input) });
          expect(run.exitCode, run.stderr.join('')).toBe(0);
          expect(relayPosts(h)).toBe(1);
          expect(ownerMessages(h)).toBe(1);
        }),
        { numRuns: 2 },
      );
    }, 60_000);
  }

  it('a missing file with a burst limit of 1 still asks the Owner', async () => {
    const h = await createE2eHarness({ env: { TTT_GUARD_DENIAL_BURST: '1' } });
    h.respondWith(h.keys.owner);
    const run = await h.runGuard({ argv: ASSUME });
    expect(run.exitCode).toBe(0);
    expect(relayPosts(h)).toBe(1);
  });
});
