// Test support only. Scripted `Network`: each rule matches a request and yields steps in order
// (the last step repeats). A step answers with status and body, after an optional delay, or fails.
import { NetworkError, type Clock, type Network } from '../deps.js';

export type NetRequest = Parameters<Network['request']>[0];
export type NetResponse = Awaited<ReturnType<Network['request']>>;

export type NetStep =
  | { status: number; body?: string; headers?: Record<string, string>; delayMs?: number }
  /** `timeout` waits `timeoutMs` on the clock, then rejects. `connect` and `aborted` reject at once. */
  | { drop: 'timeout' | 'connect' | 'aborted' }
  | { handler: (req: NetRequest) => NetStep };

export type NetMatch = string | RegExp | ((req: NetRequest) => boolean);

export interface ScriptedNetwork extends Network {
  /** Adds a rule. A bare step is repeated forever; an array is consumed in order and its last step repeats. */
  script(match: NetMatch, steps: NetStep | readonly NetStep[], method?: 'GET' | 'POST'): void;
  /** Every request seen, including unmatched ones. */
  readonly requests: readonly NetRequest[];
}

interface Rule {
  match: NetMatch;
  method: 'GET' | 'POST' | undefined;
  steps: readonly NetStep[];
  used: number;
}

function matches(rule: Rule, req: NetRequest): boolean {
  if (rule.method !== undefined && rule.method !== req.method) return false;
  const m = rule.match;
  if (typeof m === 'string') return req.url === m || req.url.startsWith(m);
  if (m instanceof RegExp) return m.test(req.url);
  return m(req);
}

export function createScriptedNetwork(clock: Clock): ScriptedNetwork {
  const rules: Rule[] = [];
  const requests: NetRequest[] = [];

  const run = async (step: NetStep, req: NetRequest): Promise<NetResponse> => {
    if ('handler' in step) return run(step.handler(req), req);
    if ('drop' in step) {
      if (step.drop === 'timeout') await clock.sleep(req.timeoutMs);
      throw new NetworkError(step.drop);
    }
    const delay = step.delayMs ?? 0;
    if (delay > req.timeoutMs) {
      await clock.sleep(req.timeoutMs);
      throw new NetworkError('timeout');
    }
    if (delay > 0) await clock.sleep(delay);
    return { status: step.status, body: step.body ?? '', headers: { ...(step.headers ?? {}) } };
  };

  return {
    requests,
    script(match, steps, method) {
      rules.push({ match, method, steps: Array.isArray(steps) ? steps : [steps as NetStep], used: 0 });
    },
    async request(req) {
      requests.push(req);
      const rule = rules.find((r) => matches(r, req));
      if (rule === undefined) throw new NetworkError('connect');
      const step = rule.steps[Math.min(rule.used, rule.steps.length - 1)];
      rule.used += 1;
      if (step === undefined) throw new NetworkError('connect');
      return run(step, req);
    },
  };
}
