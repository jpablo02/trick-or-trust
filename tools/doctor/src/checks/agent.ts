/**
 * Agent Checks (Requirement 8): `agent.key`, `agent.protection`, `agent.binding`.
 * Status comes from the agent port (the Guard's `runStatus`); nothing secret is read here.
 */
import { detail, fix } from '../safe.js';
import type { Check, CheckOutcome } from '../types.js';
import type { DoctorContext } from '../check-context.js';

export const agentKeyCheck: Check = {
  id: 'agent.key',
  name: 'agent.key',
  severity: 'required',
  online: false,
  async run(ctx: DoctorContext): Promise<CheckOutcome> {
    const status = await ctx.ports.agent.read();
    if (status.keyReadable) return { status: 'ok', detail: detail.fixed('agentKeyOk') };
    return { status: 'fail', detail: detail.fixed('agentKeyBad'), fix: fix('agentInit') };
  },
};

export const agentProtectionCheck: Check = {
  id: 'agent.protection',
  name: 'agent.protection',
  severity: 'warning',
  online: false,
  async run(ctx: DoctorContext): Promise<CheckOutcome> {
    const status = await ctx.ports.agent.read();
    if (!status.keyReadable || status.protection === undefined) {
      return { status: 'skip', detail: detail.fixed('protectionUnknown') };
    }
    if (status.protection === 'strong') {
      return { status: 'ok', detail: detail.protection('strong') };
    }
    return { status: 'warn', detail: detail.protection(status.protection), fix: fix('agentProtect') };
  },
};

export const agentBindingCheck: Check = {
  id: 'agent.binding',
  name: 'agent.binding',
  severity: 'required',
  online: false,
  async run(ctx: DoctorContext): Promise<CheckOutcome> {
    const status = await ctx.ports.agent.read();
    if (!status.keyReadable) {
      return { status: 'fail', detail: detail.fixed('fixKeyFirst'), fix: fix('agentInit') };
    }
    if (status.binding === 'valid') {
      const text =
        status.expires !== undefined ? detail.expires(status.expires) : detail.fixed('bindingValid');
      return { status: 'ok', detail: text };
    }
    const message =
      status.binding === 'none'
        ? 'bindingNone'
        : status.binding === 'unreadable'
          ? 'bindingUnreadable'
          : 'bindingNotValid';
    return { status: 'fail', detail: detail.fixed(message), fix: fix('agentBind') };
  },
};

export const agentChecks: readonly Check[] = [agentKeyCheck, agentProtectionCheck, agentBindingCheck];
