// Feature: agent-key-store-protection, Property 10: Unreadable V2 keys always deny without leaks
// **Validates: Requirements 3.6, 9.1, 9.2, 9.3, 9.4, 9.5, 16.4**
import { jwkToDid, type Did, type PrivateJwk } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { denyReason } from './core/deny.js';
import type { Dpapi, DpapiErrorCode, GuardDeps, ProcessRunner, RunResult } from './deps.js';
import { runGuard } from './guard.js';
import { AGENT_KEY_FILE } from './keystore.js';
import {
  createFakeProcess,
  createFakeStdin,
  createMemoryFs,
  createScriptedNetwork,
  createVirtualClock,
  getKey,
  type MemoryFs,
  type TestKey,
} from './testing/index.js';

const START = 1_700_000_000_000;
const WIN_STORE = 'C:\\Users\\tester\\.trick-or-trust\\agent';
const POSIX_STORE = '/home/tester/.trick-or-trust/agent';
const WIN_LOG = 'C:\\logs\\guard.log';
const POSIX_LOG = '/logs/guard.log';
const BOT_TOKEN = '123456:SECRET-TOKEN';
const SENSITIVE_CALL = JSON.stringify({ tool_name: 'sendMessage', tool_input: { text: 'hello' } });
const SID = 'S-1-5-21-1004336348-1177238915-682003330-1001';
const UNREADABLE = `${denyReason('key_store_unreadable')}\n`;
const DPAPI_CODES: readonly DpapiErrorCode[] = ['dpapi_unsupported', 'dpapi_failed', 'dpapi_timeout', 'dpapi_bad_output'];

type Failure =
  | { kind: 'dpapi_error'; code: DpapiErrorCode }
  | { kind: 'bad_plain'; plain: 'not_json' | 'no_d' | 'empty_d' | 'array' | 'bad_key' }
  | { kind: 'other_did' }
  | { kind: 'runner_timeout' }
  | { kind: 'runner_exit'; code: number }
  | { kind: 'runner_bad_output' }
  | { kind: 'no_runner' }
  | { kind: 'non_windows' };

const failureArb: fc.Arbitrary<Failure> = fc.oneof(
  fc.constantFrom(...DPAPI_CODES).map((code): Failure => ({ kind: 'dpapi_error', code })),
  fc
    .constantFrom('not_json', 'no_d', 'empty_d', 'array', 'bad_key' as const)
    .map((plain): Failure => ({ kind: 'bad_plain', plain: plain as 'not_json' })),
  fc.constant<Failure>({ kind: 'other_did' }),
  fc.constant<Failure>({ kind: 'runner_timeout' }),
  fc.integer({ min: 1, max: 255 }).map((code): Failure => ({ kind: 'runner_exit', code })),
  fc.constant<Failure>({ kind: 'runner_bad_output' }),
  fc.constant<Failure>({ kind: 'no_runner' }),
  fc.constant<Failure>({ kind: 'non_windows' }),
);

let pool: TestKey[] = [];

beforeAll(async () => {
  pool = await Promise.all([getKey('owner'), getKey('attacker'), getKey('agent')]);
});

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
const privateText = (k: TestKey): string => JSON.stringify(k.privateJwk);

/** A `Dpapi` that answers `unprotect` with `plainBase64` and fails `protect`, recording calls. */
function fixedDpapi(result: { ok: true; value: string } | { ok: false; code: DpapiErrorCode }, protectCalls: string[]): Dpapi {
  return {
    protect: async (plain) => {
      protectCalls.push(plain);
      return { ok: false, code: 'dpapi_failed' };
    },
    unprotect: async () => result,
  };
}

function plainFor(kind: 'not_json' | 'no_d' | 'empty_d' | 'array' | 'bad_key', key: TestKey): string {
  const { d: _d, ...pub } = key.privateJwk as PrivateJwk & { d: string };
  switch (kind) {
    case 'not_json':
      return b64('this is not json');
    case 'no_d':
      return b64(JSON.stringify(pub));
    case 'empty_d':
      return b64(JSON.stringify({ ...pub, d: '' }));
    case 'array':
      return b64(JSON.stringify([key.privateJwk]));
    case 'bad_key':
      return b64(JSON.stringify({ kty: 'EC', crv: 'P-256', x: 'a', y: 'b', d: 'c' }));
  }
}

interface Run {
  readonly code: 0 | 2;
  readonly stdout: string;
  readonly stderr: string;
  readonly stderrParts: string[];
  readonly log: string;
  readonly reads: string[];
  readonly requests: number;
  readonly protectCalls: string[];
  readonly runnerCalls: number;
}

async function runWith(key: TestKey, other: TestKey, blob: string, marker: string, failure: Failure): Promise<Run> {
  const win = failure.kind !== 'non_windows';
  const store = win ? WIN_STORE : POSIX_STORE;
  const logPath = win ? WIN_LOG : POSIX_LOG;
  const sep = win ? '\\' : '/';
  const clock = createVirtualClock(START, false);
  const net = createScriptedNetwork(clock);
  const memory: MemoryFs = createMemoryFs({ platform: win ? 'win32' : 'posix' });
  memory.seedDir(win ? 'C:\\work' : '/work');
  const v2 = {
    v: 2,
    protection: 'dpapi',
    did: key.did as Did,
    publicJwk: key.publicJwk,
    blob,
  };
  memory.seedFile(`${store}${sep}${AGENT_KEY_FILE}`, `${JSON.stringify(v2)}\n`, 0o600);
  // Decoys that a fallback to another key source would read.
  memory.seedFile(`${store}${sep}agent-key.v1.json`, JSON.stringify({ v: 1, privateJwk: key.privateJwk }), 0o600);
  memory.seedFile(`${store}${sep}agent-key.json.bak`, JSON.stringify({ v: 1, privateJwk: key.privateJwk }), 0o600);

  const reads: string[] = [];
  const fs: MemoryFs = {
    ...memory,
    readFile: (p, m) => {
      reads.push(p);
      return memory.readFile(p, m);
    },
    exists: (p) => {
      reads.push(p);
      return memory.exists(p);
    },
  };

  const protectCalls: string[] = [];
  let dpapi: Dpapi | undefined;
  let runner: ProcessRunner | undefined;
  let runnerCalls = 0;
  const runnerOf = (res: RunResult): ProcessRunner => ({
    run: async () => {
      runnerCalls += 1;
      return res;
    },
  });
  switch (failure.kind) {
    case 'dpapi_error':
      dpapi = fixedDpapi({ ok: false, code: failure.code }, protectCalls);
      break;
    case 'bad_plain':
      dpapi = fixedDpapi({ ok: true, value: plainFor(failure.plain, key) }, protectCalls);
      break;
    case 'other_did':
      dpapi = fixedDpapi({ ok: true, value: b64(privateText(other)) }, protectCalls);
      break;
    case 'runner_timeout':
      runner = runnerOf({ code: null, stdout: `${marker} ${SID}`, timedOut: true });
      break;
    case 'runner_exit':
      runner = runnerOf({ code: failure.code, stdout: `${marker} ${SID}`, timedOut: false });
      break;
    case 'runner_bad_output':
      runner = runnerOf({ code: 0, stdout: `${marker} ${SID}`, timedOut: false });
      break;
    case 'no_runner':
      break;
    case 'non_windows':
      // Would succeed if the platform were not checked.
      dpapi = fixedDpapi({ ok: true, value: b64(privateText(key)) }, protectCalls);
      break;
  }

  const proc = createFakeProcess({
    env: {
      TTT_RELAY_ORIGIN: 'https://relay.example',
      TTT_WALLET_URL: 'https://wallet.example',
      TTT_TELEGRAM_BOT_TOKEN: BOT_TOKEN,
      TTT_TELEGRAM_CHAT_ID: '4242',
      TTT_AGENT_STORE: store,
      TTT_GUARD_LOG: logPath,
      SystemRoot: 'C:\\Windows',
    },
    argv: ['--assume-sensitive'],
  });
  const deps: GuardDeps = {
    clock,
    net,
    fs,
    stdin: createFakeStdin([SENSITIVE_CALL]),
    proc,
    random: (n) => new Uint8Array(n),
    ...(dpapi === undefined ? {} : { dpapi }),
    ...(runner === undefined ? {} : { runner }),
  };

  const code = await runGuard(deps);
  return {
    code,
    stdout: proc.stdoutText.join(''),
    stderr: proc.stderrText.join(''),
    stderrParts: [...proc.stderrText],
    log: memory.read(logPath) ?? '',
    reads,
    requests: net.requests.length,
    protectCalls,
    runnerCalls,
  };
}

describe('Property 10: Unreadable V2 keys always deny without leaks', () => {
  it('denies key_store_unreadable, uses no other key source and leaks no secret', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.nat({ max: 2 }),
        fc.uint8Array({ minLength: 24, maxLength: 64 }),
        fc.uint8Array({ minLength: 8, maxLength: 12 }),
        failureArb,
        async (index, blobBytes, markerBytes, failure) => {
          const markerHex = Buffer.from(markerBytes).toString('hex');
          const key = pool[index] as TestKey;
          const other = pool[(index + 1) % pool.length] as TestKey;
          const blob = Buffer.from(blobBytes).toString('base64');
          const marker = `CHILD-${markerHex}`;

          const run = await runWith(key, other, blob, marker, failure);

          // Deny, with the one fixed reason.
          expect(run.code).toBe(2);
          expect(run.stdout).toBe('');
          expect(run.stderrParts).toEqual([UNREADABLE]);

          // The decision log carries the same fixed reason.
          const entries = run.log
            .split('\n')
            .filter((l) => l !== '')
            .map((l) => JSON.parse(l) as { decision: string; reason: string });
          expect(entries).toHaveLength(1);
          expect(entries[0]?.decision).toBe('deny');
          expect(entries[0]?.reason).toBe(denyReason('key_store_unreadable'));

          // No other key source and no Owner request: no decoy, no binding, no network, no protect call.
          expect(run.reads.some((p) => /agent-key\.json$/.test(p))).toBe(true);
          expect(run.reads.filter((p) => /binding|\.bak|\.v1|\.tmp/i.test(p))).toEqual([]);
          expect(run.requests).toBe(0);
          expect(run.protectCalls).toEqual([]);
          if (failure.kind === 'no_runner') expect(run.runnerCalls).toBe(0);

          // No leak in any output channel.
          const secrets = [
            (key.privateJwk as { d: string }).d,
            (other.privateJwk as { d: string }).d,
            b64(privateText(key)),
            b64(privateText(other)),
            blob,
            marker,
            SID,
            'S-1-5-21',
          ];
          for (const text of [run.stdout, run.stderr, run.log]) {
            for (const secret of secrets) expect(text).not.toContain(secret);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('derives a DID for every generated key (generator sanity)', () => {
    for (const key of pool) expect(jwkToDid(key.publicJwk).ok).toBe(true);
  });
});
