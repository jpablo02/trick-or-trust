/** Last-decisions Check: `log.last-decisions` (Requirements 2.7, 11.1 to 11.7). Warning_Check. */
import { resolveLogPath } from '@trick-or-trust/guard';
import { readLastDecisions } from '../guard-log.js';
import { detail, fix } from '../safe.js';
import type { Check, CheckOutcome } from '../types.js';

const TAIL_BYTES = 64 * 1024;
const SHOW = 3;

const two = (n: number): string => String(n).padStart(2, '0');

/** Local time as HH:MM:SS. */
function localTime(ms: number): string {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

const none = (): CheckOutcome => ({
  status: 'warn',
  detail: detail.fixed('decisionsNone'),
  fix: fix('logRun'),
});

export const lastDecisions: Check = {
  id: 'log.last-decisions',
  name: 'Last Guard decisions',
  severity: 'warning',
  online: false,
  async run(ctx): Promise<CheckOutcome> {
    const { fs, env } = ctx.ports;
    const path = resolveLogPath(
      { logPath: env.get('TTT_GUARD_LOG'), agentStore: env.get('TTT_AGENT_STORE') },
      { homedir: () => fs.homedir(), platform: () => (fs.platform() === 'win32' ? 'win32' : 'posix') },
    );
    const read = await fs.readTail(path, TAIL_BYTES);
    if (read.kind !== 'ok') return none();
    const entries = readLastDecisions({ text: read.text, truncated: read.truncated === true }, SHOW);
    if (entries.length === 0) return none();
    return {
      status: 'ok',
      detail: detail.fixed('decisionsFound'),
      items: entries.map((e) => detail.decision(localTime(e.at), e.decision, e.tool)),
    };
  },
};

export const decisionChecks: readonly Check[] = [lastDecisions];
