// Property 20: a single injected fault in an otherwise valid, owner-approved run always denies.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { NetworkError } from '../deps.js';
import { AGENT_KEY_FILE, BINDING_FILE } from '../keystore.js';
import {
  arbForgedJws,
  CHAOS_BOT_TOKEN,
  CHAOS_ENV,
  CHAOS_SENSITIVE_CALL,
  CHAOS_STORE,
  FsError,
  runGuardWithChaos,
  type ChaosAnswer,
  type ChaosRunOptions,
  type FsMethod,
  type NetStep,
} from '../testing/index.js';

/** The valid owner answer: the owner signed the Challenge the Guard posted. */
const VALID: readonly ChaosAnswer[] = [{ kind: 'signed', signer: 'owner', target: 'posted', delayMs: 0 }];

/** What a fault changes in an otherwise valid run, and whether it must keep Telegram silent. */
interface Fault {
  readonly label: string;
  readonly options: Partial<ChaosRunOptions>;
  readonly noTelegram: boolean;
}

const throwing = (kind: 'timeout' | 'connect' | 'aborted'): NetStep => ({
  handler: () => {
    throw new NetworkError(kind);
  },
});

const arbDrop = fc.constantFrom('timeout', 'connect', 'aborted') as fc.Arbitrary<'timeout' | 'connect' | 'aborted'>;
const arbErrorStatus = fc.integer({ min: 400, max: 599 });
const arbBody = fc.oneof(fc.constant(''), fc.string({ maxLength: 40 }), fc.constant('{}'), fc.constant('{"ok":false}'));

const fault = (label: string, options: Partial<ChaosRunOptions>, noTelegram = false): Fault => ({
  label,
  options,
  noTelegram,
});

// stdin read
const arbStdinFault: fc.Arbitrary<Fault> = fc
  .constantFrom('', 'not json', '[]', 'null', '{}', '{"tool_name":5}', '{"tool_name":"x","tool_input":[]}', '\u0000')
  .map((stdinText) => fault('stdin', { stdinText }));

// config load: a missing or invalid variable
const REQUIRED = ['TTT_RELAY_ORIGIN', 'TTT_WALLET_URL', 'TTT_TELEGRAM_BOT_TOKEN', 'TTT_TELEGRAM_CHAT_ID'] as const;
const arbConfigFault: fc.Arbitrary<Fault> = fc
  .tuple(
    fc.constantFrom(...REQUIRED),
    fc.constantFrom<'missing' | 'empty' | 'garbage' | 'insecure'>('missing', 'empty', 'garbage', 'insecure'),
  )
  .filter(([name, how]) => !(how === 'insecure' && name !== 'TTT_RELAY_ORIGIN'))
  .filter(([name, how]) => !(how === 'garbage' && name !== 'TTT_RELAY_ORIGIN' && name !== 'TTT_WALLET_URL'))
  .map(([name, how]) => {
    const env: Record<string, string> = { ...CHAOS_ENV };
    if (how === 'missing') delete env[name];
    else if (how === 'empty') env[name] = '';
    else if (how === 'garbage') env[name] = 'not a url';
    else env[name] = 'http://relay.example';
    return fault(`config ${name} ${how}`, { env }, true);
  });

// binding / key store
const arbStoreFault: fc.Arbitrary<Fault> = fc.oneof(
  fc.constant(fault('binding missing', { bound: false })),
  fc
    .constantFrom('', 'garbage', '{}', '{"v":1}', '{"v":1,"credential":"a.b.c"}', '{"v":2,"credential":""}')
    .map((text) => fault('binding corrupt', { setup: (fs) => fs.seedFile(`${CHAOS_STORE}/${BINDING_FILE}`, text, 0o600) })),
  fc
    .constantFrom('', 'garbage', '{}', '{"v":1,"privateJwk":{}}')
    .map((text) => fault('agent key corrupt', { setup: (fs) => fs.seedFile(`${CHAOS_STORE}/${AGENT_KEY_FILE}`, text, 0o600) })),
);

// Fs method failure (binding load, env file probe, log append)
const arbFsFault: fc.Arbitrary<Fault> = fc
  .tuple(
    fc.constantFrom<FsMethod>('readFile', 'exists', 'appendFile', 'mkdirp'),
    fc.constantFrom(new Error('boom'), new FsError('EIO', 'x'), new FsError('EACCES', 'x')),
  )
  .map(([method, error]) => fault(`fs ${method}`, { setup: (fs) => fs.fail(method, error) }));

// Relay post
const arbPostFault: fc.Arbitrary<Fault> = fc.oneof(
  arbDrop.map((kind) => fault('post transport', { post: throwing(kind) }, true)),
  fc.tuple(arbErrorStatus, arbBody).map(([status, body]) => fault('post status', { post: { status, body } }, true)),
  fc
    .constantFrom('', 'x', '{}', '[]', '{"id":1}', '{"id":""}', '{"id":"short"}', '{"id":"../x"}')
    .map((body) => fault('post malformed', { post: { status: 201, body } }, true)),
);

// Telegram send
const arbNotifyFault: fc.Arbitrary<Fault> = fc.oneof(
  arbDrop.map((kind) => fault('notify transport', { notify: throwing(kind) })),
  fc.tuple(arbErrorStatus, arbBody).map(([status, body]) => fault('notify status', { notify: { status, body } })),
);

// Relay poll: the poll step itself keeps failing, or answers with something malformed
const arbPollFault: fc.Arbitrary<Fault> = fc.oneof(
  fc.constant<ChaosAnswer>({ kind: 'drop' }),
  fc.integer({ min: 500, max: 599 }).map<ChaosAnswer>((status) => ({ kind: 'raw', status, body: '', delayMs: 0 })),
  fc
    .integer({ min: 400, max: 499 })
    .map<ChaosAnswer>((status) => ({ kind: 'raw', status, body: '', delayMs: 0 })),
  arbBody.map<ChaosAnswer>((body) => ({ kind: 'raw', status: 200, body, delayMs: 0 })),
  fc.constantFrom('{"jws":5}', '{"jws":null}', '{"jws":""}', '[]', '"x"').map<ChaosAnswer>((body) => ({
    kind: 'raw',
    status: 200,
    body,
    delayMs: 0,
  })),
).map((answer) => fault(`poll ${answer.kind}`, { script: [answer] }));

// verifyChallengeResponse: an answer that does not verify
const arbVerifyFault: fc.Arbitrary<Fault> = fc.oneof(
  arbForgedJws.map<ChaosAnswer>((jws) => ({ kind: 'forged', jws, delayMs: 0 })),
  fc
    .constantFrom<[ 'owner' | 'attacker', 'posted' | 'other' ]>(['attacker', 'posted'], ['owner', 'other'], ['attacker', 'other'])
    .map<ChaosAnswer>(([signer, target]) => ({ kind: 'signed', signer, target, delayMs: 0 })),
).map((answer) => fault(`verify ${answer.kind}`, { script: [answer] }));

const arbFault: fc.Arbitrary<Fault> = fc.oneof(
  arbStdinFault,
  arbConfigFault,
  arbStoreFault,
  arbFsFault,
  arbPostFault,
  arbNotifyFault,
  arbPollFault,
  arbVerifyFault,
);

describe('a single injected fault', () => {
  it('baseline: the unfaulted run is allowed', async () => {
    const run = await runGuardWithChaos({ script: VALID });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toEqual([]);
  }, 60_000);

  // Feature: guard, Property 20: A single injected fault always denies
  // **Validates: Requirements 7.7, 10.8, 10.9, 10.10, 11.7, 12.4, 12.5, 12.7, 13.7, 20.8**
  it('always exits 2 with an empty stdout and a Deny_Reason on stderr', async () => {
    await fc.assert(
      fc.asyncProperty(arbFault, async (f) => {
        const run = await runGuardWithChaos({ script: VALID, stdinText: CHAOS_SENSITIVE_CALL, ...f.options });
        expect(run.exitCode, f.label).toBe(2);
        expect(run.stdout, f.label).toEqual([]);
        expect(run.stderr.length, f.label).toBeGreaterThan(0);
        expect(run.stderr.join(''), f.label).not.toContain(CHAOS_BOT_TOKEN);
        if (f.noTelegram) {
          expect(run.requests.some((r) => r.url.startsWith('https://api.telegram.org/')), f.label).toBe(false);
        }
      }),
      { numRuns: 200 },
    );
  }, 600_000);
});
