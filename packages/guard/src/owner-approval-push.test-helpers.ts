// Test support for the push step of `askOwner` (wallet-push, Property 5 and unit tests). Not shipped: tests only.
import type { PublicJwk } from '@trick-or-trust/seal';
import type { LoadedBinding } from './binding.js';
import type { GuardConfig } from './config/index.js';
import { type Network } from './deps.js';
import { askOwner, type AskOwnerResult } from './owner-approval.js';
import type { PushConfig, PushResult } from './push-alert.js';
import { createVirtualClock } from './testing/index.js';

export const START = 1_700_000_000_000;
export const CHALLENGE_ID = 'A'.repeat(43);
export const SUBSCRIPTION: PushConfig = {
  subscription: { endpoint: 'https://push.example.test/send/abc', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } },
  vapid: { publicKey: 'pub-key', privateKey: 'priv-key' },
};

export const CONFIG: GuardConfig = {
  relayOrigin: 'https://relay.example',
  walletUrl: 'https://wallet.example',
  telegramBotToken: '123456:SECRET-TOKEN',
  telegramChatId: '4242',
  dev: false,
  retryCooldownSeconds: 30,
  denialBurst: 3,
};

export const BINDING: LoadedBinding = {
  ownerKey: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } as unknown as PublicJwk,
  agentDid: 'did:jwk:agent' as LoadedBinding['agentDid'],
  bindingId: 'b1',
};

/** What the push sender does: a result, a throw, or never answering (timeout). */
export type PushBehaviour = PushResult | 'throw' | 'hang';
/** What each Telegram send does. `fail_after_first` lets the approval pass and breaks later sends. */
export type TelegramBehaviour = 'ok' | 'fail' | 'fail_notice';

export interface Harness {
  /** Approval messages and notices. History lines are kept apart in `history`. */
  readonly telegram: string[];
  readonly history: string[];
  readonly sends: { payload: string; ttlSeconds: number }[];
  /** Run one `askOwner`. Nobody answers, so it ends with `owner_no_answer` unless the approval could not be sent. */
  ask(): Promise<AskOwnerResult>;
  hasSubscription(): boolean;
  readonly forgets: () => number;
  /** The `agentStore` values the push factory was called with. */
  readonly factoryCalls: (string | undefined)[];
}

export interface HarnessOptions {
  readonly push: PushBehaviour | 'none';
  readonly telegram: TelegramBehaviour;
  readonly forgetFails?: boolean;
  readonly withPushDeps?: boolean;
  /** Pass `push` as a factory and set the merged config's `agentStore`; the factory records what it was given. */
  readonly factory?: { readonly agentStore: string };
}

export function harness(opts: HarnessOptions): Harness {
  const clock = createVirtualClock(START, true);
  const telegram: string[] = [];
  const history: string[] = [];
  const sends: { payload: string; ttlSeconds: number }[] = [];
  let stored = opts.push !== 'none';
  let forgetCount = 0;
  const net: Network = {
    request: async (req) => {
      if (req.method === 'POST' && req.url.endsWith('/v1/challenges')) {
        return { status: 201, body: JSON.stringify({ id: CHALLENGE_ID }), headers: {} };
      }
      if (req.method === 'POST' && req.url.startsWith('https://api.telegram.org/')) {
        const text = (JSON.parse(req.body ?? '{}') as { text: string }).text;
        if (/^(✅ Approved|❌ Denied|⏳ No answer|⚠️ Stopped \(error\)): /.test(text)) {
          history.push(text);
          return { status: opts.telegram === 'fail' ? 500 : 200, body: '{}', headers: {} };
        }
        telegram.push(text);
        const isNotice = text.startsWith('Wallet alerts stopped');
        const broken = opts.telegram === 'fail' || (opts.telegram === 'fail_notice' && isNotice);
        return { status: broken ? 500 : 200, body: '{}', headers: {} };
      }
      // The poll: the challenge expired without an answer.
      return { status: 410, body: '', headers: {} };
    },
  };
  const behaviour = opts.push;
  const factoryCalls: (string | undefined)[] = [];
  const pushDeps = {
            config: async () => (stored ? SUBSCRIPTION : undefined),
            forget: async () => {
              forgetCount += 1;
              if (opts.forgetFails === true) throw new Error('disk');
              stored = false;
            },
            sender: {
              send: async (req: { payload: string; ttlSeconds: number }): Promise<PushResult> => {
                sends.push({ payload: req.payload, ttlSeconds: req.ttlSeconds });
                if (behaviour === 'throw') throw new Error('boom');
                if (behaviour === 'hang') return new Promise<PushResult>(() => {});
                return behaviour === 'none' ? 'failed' : behaviour;
              },
            },
  };
  const push =
    opts.factory === undefined
      ? pushDeps
      : (agentStore: string | undefined) => {
          factoryCalls.push(agentStore);
          return pushDeps;
        };
  const deps = { clock, net, ...(opts.withPushDeps === false ? {} : { push }) };
  const config = opts.factory === undefined ? CONFIG : { ...CONFIG, agentStore: opts.factory.agentStore };
  return {
    factoryCalls,
    telegram,
    history,
    sends,
    ask: () => askOwner(deps, config, BINDING, { purpose: 'pay the shop', deadlineAt: clock.now() + 120_000 }),
    hasSubscription: () => stored,
    forgets: () => forgetCount,
  };
}
