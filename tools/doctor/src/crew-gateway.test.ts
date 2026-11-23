import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createCheckContext } from './check-context.js';
import { hooksChecks } from './checks/hooks.js';
import { decideStale, matchCrewApp, parseGatewayLog, resolveGatewayStart } from './crew-gateway.js';
import type { LiveProcess } from './ports.js';
import { formatResult } from './report.js';
import { exitCode, runChecks } from './runner.js';
import { HOME, ROOT } from './testing/checks.js';
import { createFakeEnv, createFakePorts } from './testing/fakes.js';

// Requirements 9.11 to 9.17, 15.12. Log examples are fixed and contain no real secret.

const CANARY = 'canary-message-text-xyz';

const LOG_SEVERAL_PIDS = [
  `09:00:00 INFO gateway [PID 1111]: ${CANARY} first run`,
  `09:00:05 INFO gateway [PID 1111]: ready`,
  `10:00:01 INFO gateway [PID 2222]: ${CANARY} second run`,
  `10:00:02 INFO gateway [PID 2222]: ready`,
  '',
].join('\n');

const at = (h: number, m: number, s = 0) => new Date(2026, 9, 31, h, m, s, 0).getTime();

describe('parseGatewayLog', () => {
  it('uses the last PID and the first line of that PID', () => {
    expect(parseGatewayLog(LOG_SEVERAL_PIDS, false)).toEqual({ pid: 2222, startTime: { h: 10, m: 0, s: 1 } });
  });

  it('returns nothing without a marker', () => {
    expect(parseGatewayLog('10:00:01 INFO gateway: no marker here\nplain text\n', false)).toEqual({});
    expect(parseGatewayLog('', false)).toEqual({});
  });

  it('drops the cut first line of a truncated window', () => {
    const text = `ut line [PID 1111]: cut\n10:00:01 INFO gateway [PID 2222]: ${CANARY}\n10:00:02 INFO gateway [PID 2222]: ok\n`;
    // the cut line is dropped, but 2222 starts at the first complete line: real start may be outside
    expect(parseGatewayLog(text, true)).toEqual({ pid: 2222 });
  });

  it('keeps the start time when the same PID started after the first complete line', () => {
    const text = [
      'rtial cut [PID 1111]: x',
      '09:00:00 INFO gateway [PID 1111]: a',
      '10:00:01 INFO gateway [PID 2222]: b',
      '',
    ].join('\n');
    expect(parseGatewayLog(text, true)).toEqual({ pid: 2222, startTime: { h: 10, m: 0, s: 1 } });
  });

  it('ignores out-of-range times', () => {
    expect(parseGatewayLog('25:61:61 INFO gateway [PID 7]: x\n', false)).toEqual({ pid: 7 });
  });
});

describe('resolveGatewayStart', () => {
  it('uses the date of the log modification time', () => {
    expect(resolveGatewayStart({ h: 10, m: 0, s: 1 }, at(10, 30))).toBe(at(10, 0, 1));
  });

  it('rolls over midnight: 23:59:58 resolves to the previous day', () => {
    const mtime = new Date(2026, 10, 1, 0, 0, 5, 0).getTime();
    expect(resolveGatewayStart({ h: 23, m: 59, s: 58 }, mtime)).toBe(new Date(2026, 9, 31, 23, 59, 58, 0).getTime());
  });
});

describe('matchCrewApp', () => {
  it('matches only on the KiroCrew program path, case-insensitive, with / or \\', () => {
    const procs: LiveProcess[] = [
      { exePath: 'C:\\Users\\fake\\AppData\\Local\\Programs\\KiroCrew\\KiroCrew.exe', startedAtMs: 10 },
      { exePath: 'c:/users/fake/appdata/local/programs/kirocrew/x.exe', startedAtMs: 20 },
    ];
    expect(matchCrewApp(procs)).toEqual([10, 20]);
  });

  it('does not match a process named Kiro under Programs\\Kiro', () => {
    const procs: LiveProcess[] = [
      { exePath: 'C:\\Users\\fake\\AppData\\Local\\Programs\\Kiro\\Kiro.exe', startedAtMs: 10 },
      { exePath: 'C:\\Tools\\KiroCrew.exe', startedAtMs: 20 },
    ];
    expect(matchCrewApp(procs)).toEqual([]);
  });
});

describe('decideStale', () => {
  it('skips without a hooks mtime', () => {
    expect(
      decideStale({ hooksMtimeMs: undefined, log: { pid: 1, startMs: 5 }, pidAlive: true, crewAppStarts: [1] }),
    ).toBe('skip');
  });
});

// Through the hooks.stale Check with fake ports.

const hooksPath = path.win32.join(HOME, '.kiro/crew/hooks.json');
const logPath = path.win32.join(HOME, '.kiro/crew/gateway.log');
const stale = hooksChecks.find((c) => c.id === 'hooks.stale')!;

interface Scenario {
  readonly hooksMtime?: number;
  readonly log?: string;
  readonly logMtime?: number;
  readonly alive?: Record<number, boolean>;
  readonly list?: readonly LiveProcess[];
}

function run(s: Scenario) {
  const files: Record<string, string> = { [hooksPath]: '{}' };
  if (s.log !== undefined) files[logPath] = s.log;
  const mtimes: Record<string, number> = {};
  if (s.hooksMtime !== undefined) mtimes[hooksPath] = s.hooksMtime;
  if (s.logMtime !== undefined) mtimes[logPath] = s.logMtime;
  const ports = createFakePorts({
    fsOptions: { platform: 'win32', homedir: HOME, files, mtimes },
    env: createFakeEnv({}),
    process: createFakeProcessFrom(s),
  });
  const secrets = { add: () => undefined, windows: () => new Set<string>() };
  const ctx = createCheckContext({ root: ROOT, online: false, ports, secrets });
  return { ctx, ports };
}

import { createFakeProcess } from './testing/fakes.js';
function createFakeProcessFrom(s: Scenario) {
  return createFakeProcess({
    ...(s.alive !== undefined ? { alive: s.alive } : {}),
    ...(s.list !== undefined ? { list: s.list } : {}),
  });
}

const LOGGED = { log: LOG_SEVERAL_PIDS, logMtime: at(10, 30), alive: { 2222: true } };

describe('hooks.stale Check', () => {
  it('WARN: hooks written after the live gateway started (9.12)', async () => {
    const { ctx } = run({ ...LOGGED, hooksMtime: at(10, 15) });
    const r = await stale.run(ctx);
    expect(r.status).toBe('warn');
    expect(r.fix).toBe('Quit Crew from the tray and start it again.');
  });

  it('OK: hooks older than the live gateway start (9.13)', async () => {
    const { ctx } = run({ ...LOGGED, hooksMtime: at(9, 30) });
    expect((await stale.run(ctx)).status).toBe('ok');
  });

  it('SKIP: hooks.json mtime unknown', async () => {
    const { ctx } = run({ ...LOGGED });
    expect((await stale.run(ctx)).status).toBe('skip');
  });

  it('SKIP: the logged pid is not alive (9.14)', async () => {
    const { ctx, ports } = run({ ...LOGGED, alive: { 2222: false }, hooksMtime: at(10, 15) });
    expect((await stale.run(ctx)).status).toBe('skip');
    expect(ports.process.isAliveCalls).toEqual([2222]);
  });

  it('SKIP: the pid liveness cannot be determined', async () => {
    const { ctx } = run({ ...LOGGED, alive: {}, hooksMtime: at(10, 15) });
    expect((await stale.run(ctx)).status).toBe('skip');
  });

  it('SKIP: no log and the process list is unavailable (9.15)', async () => {
    const { ctx, ports } = run({ hooksMtime: at(10, 15) });
    expect((await stale.run(ctx)).status).toBe('skip');
    expect(ports.process.isAliveCalls).toEqual([]);
  });

  it('SKIP: no log and no Crew app process', async () => {
    const { ctx } = run({ hooksMtime: at(10, 15), list: [] });
    expect((await stale.run(ctx)).status).toBe('skip');
  });

  it('secondary signal: Crew app start before the hooks mtime warns, after it is ok (9.15)', async () => {
    const proc = (startedAtMs: number): LiveProcess[] => [
      { exePath: 'C:\\Users\\fake\\AppData\\Local\\Programs\\KiroCrew\\KiroCrew.exe', startedAtMs },
    ];
    const warn = run({ hooksMtime: at(10, 15), list: proc(at(9, 0)) });
    expect((await stale.run(warn.ctx)).status).toBe('warn');
    const ok = run({ hooksMtime: at(10, 15), list: proc(at(11, 0)) });
    expect((await stale.run(ok.ctx)).status).toBe('ok');
  });

  it('uses the process list when the log has a pid but no usable start time (9.16)', async () => {
    const log = `99:99:99 INFO gateway [PID 2222]: ${CANARY}\n`;
    const list: LiveProcess[] = [
      { exePath: 'C:\\Users\\fake\\AppData\\Local\\Programs\\KiroCrew\\KiroCrew.exe', startedAtMs: at(9, 0) },
    ];
    const { ctx, ports } = run({ log, logMtime: at(10, 30), alive: { 2222: true }, list, hooksMtime: at(10, 15) });
    expect((await stale.run(ctx)).status).toBe('warn');
    expect(ports.process.listCalls.count).toBe(1);
  });

  it('does not call the process list when the primary signal is complete', async () => {
    const { ctx, ports } = run({ ...LOGGED, hooksMtime: at(10, 15) });
    await stale.run(ctx);
    expect(ports.process.listCalls.count).toBe(0);
  });

  it('a process named Kiro under Programs\\Kiro is not the Crew app', async () => {
    const list: LiveProcess[] = [
      { exePath: 'C:\\Users\\fake\\AppData\\Local\\Programs\\Kiro\\Kiro.exe', startedAtMs: at(9, 0) },
    ];
    const { ctx } = run({ hooksMtime: at(10, 15), list });
    expect((await stale.run(ctx)).status).toBe('skip');
  });

  it('prints no log text and leaves the exit code unchanged for WARN and SKIP', async () => {
    const scenarios: Scenario[] = [
      { ...LOGGED, hooksMtime: at(10, 15) },
      { ...LOGGED, alive: { 2222: false }, hooksMtime: at(10, 15) },
      { ...LOGGED, hooksMtime: at(9, 30) },
    ];
    const statuses: string[] = [];
    for (const s of scenarios) {
      const { ctx } = run(s);
      const results = await runChecks([stale], ctx);
      statuses.push(results[0]!.status);
      expect(exitCode(results)).toBe(0);
      const printed = results.flatMap((r) => formatResult(r)).join('\n');
      expect(printed).not.toContain(CANARY);
      expect(printed).not.toContain('2222');
    }
    expect(statuses).toEqual(['warn', 'skip', 'ok']);
  });
});
