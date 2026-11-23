/** Relay Check: `relay.origins` (Requirements 6.1, 6.2). Prints fixed catalog text only. */
import { DEFAULTS } from '../defaults.js';
import { detail, fix } from '../safe.js';
import type { Check, CheckOutcome } from '../types.js';

const ORIGINS_VAR = 'RELAY_ALLOWED_ORIGINS';

function listContains(list: string, origin: string): boolean {
  return list
    .split(',')
    .map((e) => e.trim())
    .includes(origin);
}

export const relayOrigins: Check = {
  id: 'relay.origins',
  name: 'RELAY_ALLOWED_ORIGINS lists the Wallet origin',
  severity: 'required',
  online: false,
  async run(ctx): Promise<CheckOutcome> {
    const read = await ctx.shared.relayEnv();
    if (read.kind === 'missing') {
      return { status: 'fail', detail: detail.fixed('missingFile'), fix: fix('copyRelayEnv') };
    }
    if (read.kind === 'invalid') {
      return { status: 'fail', detail: detail.fixed('unreadableFile'), fix: fix('fixFileFirst') };
    }
    const value = read.value[ORIGINS_VAR];
    if (value !== undefined && listContains(value, DEFAULTS.walletOrigin)) {
      return { status: 'ok', detail: detail.fixed('originsOk') };
    }
    return { status: 'fail', detail: detail.fixed('relayOriginsMissing'), fix: fix('relayOrigins') };
  },
};

export const relayChecks: readonly Check[] = [relayOrigins];
