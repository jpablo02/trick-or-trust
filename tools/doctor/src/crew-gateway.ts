/**
 * Crew gateway detection (pure). Never matches a process by name.
 * Only numbers leave these functions; no log message text is kept.
 */

export interface TimeOfDay {
  readonly h: number;
  readonly m: number;
  readonly s: number;
}

export interface GatewayLog {
  readonly pid?: number;
  readonly startTime?: TimeOfDay;
}

export interface CrewProcess {
  readonly exePath: string;
  readonly startedAtMs: number;
}

export type StaleResult = 'ok' | 'warn' | 'skip';

const LINE = /^(\d{2}):(\d{2}):(\d{2})\s+\S+\s+.*?\[PID (\d+)\]:/;
const CREW_APP_PATH = '\\programs\\kirocrew\\';

function inRange(h: number, m: number, s: number): boolean {
  return h <= 23 && m <= 59 && s <= 59;
}

/**
 * The last `[PID n]` marker gives the pid; the first line with that pid and a
 * valid time gives the start time. When the text is a truncated window, the
 * first line may be cut and is dropped; if the start line is then the first
 * complete line, the real start may lie outside the window and is left unknown.
 */
export function parseGatewayLog(text: string, truncated: boolean): GatewayLog {
  let lines = text.split(/\r?\n/);
  if (truncated) lines = lines.slice(1);

  const parsed: { pid: number; time: TimeOfDay | undefined }[] = [];
  for (const line of lines) {
    const match = LINE.exec(line);
    if (match === null) {
      parsed.push({ pid: -1, time: undefined });
      continue;
    }
    const h = Number(match[1]);
    const m = Number(match[2]);
    const s = Number(match[3]);
    const pid = Number(match[4]);
    if (!Number.isSafeInteger(pid)) {
      parsed.push({ pid: -1, time: undefined });
      continue;
    }
    parsed.push({ pid, time: inRange(h, m, s) ? { h, m, s } : undefined });
  }

  let pid: number | undefined;
  for (let i = parsed.length - 1; i >= 0; i--) {
    const entry = parsed[i];
    if (entry !== undefined && entry.pid >= 0) {
      pid = entry.pid;
      break;
    }
  }
  if (pid === undefined) return {};

  const startIndex = parsed.findIndex((e) => e.pid === pid);
  if (startIndex < 0) return { pid };
  if (truncated && startIndex === 0) return { pid };
  const time = parsed[startIndex]?.time;
  return time === undefined ? { pid } : { pid, startTime: time };
}

/**
 * Places the time of day on the local date of the log modification time, and on
 * the previous day when that would be later than the modification time.
 */
export function resolveGatewayStart(t: TimeOfDay, logMtimeMs: number): number {
  const mtime = new Date(logMtimeMs);
  const candidate = new Date(mtime.getFullYear(), mtime.getMonth(), mtime.getDate(), t.h, t.m, t.s, 0);
  if (candidate.getTime() > logMtimeMs) {
    candidate.setDate(candidate.getDate() - 1);
  }
  return candidate.getTime();
}

/** Start times of live processes whose executable path contains \Programs\KiroCrew\ . */
export function matchCrewApp(procs: readonly CrewProcess[]): readonly number[] {
  const starts: number[] = [];
  for (const proc of procs) {
    const path = proc.exePath.replace(/\//g, '\\').toLowerCase();
    if (path.includes(CREW_APP_PATH)) starts.push(proc.startedAtMs);
  }
  return starts;
}

export function decideStale(i: {
  readonly hooksMtimeMs: number | undefined;
  readonly log: { readonly pid?: number; readonly startMs?: number };
  readonly pidAlive: boolean | undefined;
  readonly crewAppStarts: readonly number[] | undefined;
}): StaleResult {
  const { hooksMtimeMs, log, pidAlive, crewAppStarts } = i;
  if (hooksMtimeMs === undefined) return 'skip';

  if (log.pid !== undefined && log.startMs !== undefined) {
    if (pidAlive !== true) return 'skip';
    return hooksMtimeMs > log.startMs ? 'warn' : 'ok';
  }

  if (crewAppStarts === undefined || crewAppStarts.length === 0) return 'skip';
  const earliest = Math.min(...crewAppStarts);
  return hooksMtimeMs > earliest ? 'warn' : 'ok';
}
