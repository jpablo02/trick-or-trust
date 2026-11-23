/**
 * Crew hooks checks (Requirement 9.1 to 9.10). Failure details list only canonical matcher
 * names or `safeName()` output; the hooks file text and its paths are never printed.
 * `hooks.stale` is a Warning_Check (Requirement 9.11 to 9.17); it prints no log text.
 */
import type { DoctorContext } from '../check-context.js';
import { DEFAULTS, FILES } from '../defaults.js';
import { decideStale, matchCrewApp, parseGatewayLog, resolveGatewayStart } from '../crew-gateway.js';
import { validateGuardHooks, type HookFindings } from '../hooks.js';
import { detail, fix, safeName, type FixId, type MessageId } from '../safe.js';
import type { Check, CheckOutcome } from '../types.js';

type Loaded =
  | { readonly kind: 'ok'; readonly findings: HookFindings }
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid' };

async function load(ctx: DoctorContext): Promise<Loaded> {
  const h = await ctx.shared.hooks();
  if (h.read.kind === 'missing') return { kind: 'missing' };
  if (h.read.kind === 'invalid') return { kind: 'invalid' };
  const findings = validateGuardHooks(h.read.value, {
    checkout: ctx.root,
    platform: ctx.ports.fs.platform(),
  });
  return findings.fileValid ? { kind: 'ok', findings } : { kind: 'invalid' };
}

const blocked: CheckOutcome = {
  status: 'fail',
  detail: detail.fixed('fixFileFirst'),
  fix: fix('fixFileFirst'),
};

function failNames(names: readonly string[], prefix: MessageId, fixId: FixId): CheckOutcome {
  return {
    status: 'fail',
    detail: detail.names(names.map(safeName), prefix),
    fix: fix(fixId),
  };
}

const file: Check = {
  id: 'hooks.file',
  name: 'Crew hooks.json exists and is valid',
  severity: 'required',
  online: false,
  async run(ctx) {
    const r = await load(ctx);
    if (r.kind === 'ok') return { status: 'ok', detail: detail.fixed('hooksFileOk') };
    return {
      status: 'fail',
      detail: detail.fixed('hooksFileBad'),
      fix: fix('hooksFile'),
    };
  },
};

const set: Check = {
  id: 'hooks.set',
  name: 'Crew has the six Guard hooks, once each',
  severity: 'required',
  online: false,
  async run(ctx) {
    const r = await load(ctx);
    if (r.kind !== 'ok') return blocked;
    const { missing, duplicated } = r.findings;
    if (missing.length === 0 && duplicated.length === 0) {
      return { status: 'ok', detail: detail.fixed('hooksSetOk') };
    }
    const first =
      missing.length > 0
        ? detail.names(missing.map(safeName), 'hooksMissing')
        : detail.names(duplicated.map(safeName), 'hooksDuplicated');
    const items =
      missing.length > 0 && duplicated.length > 0
        ? [detail.names(duplicated.map(safeName), 'hooksDuplicated')]
        : undefined;
    return {
      status: 'fail',
      detail: first,
      fix: fix('hooksSet'),
      ...(items === undefined ? {} : { items }),
    };
  },
};

const extra: Check = {
  id: 'hooks.extra',
  name: 'No extra Guard hooks',
  severity: 'required',
  online: false,
  async run(ctx) {
    const r = await load(ctx);
    if (r.kind !== 'ok') return blocked;
    if (r.findings.extra.length === 0) return { status: 'ok', detail: detail.fixed('hooksExtraNone') };
    return failNames(r.findings.extra, 'hooksExtra', 'hooksExtra');
  },
};

const enabled: Check = {
  id: 'hooks.enabled',
  name: 'Guard hooks are enabled',
  severity: 'required',
  online: false,
  async run(ctx) {
    const r = await load(ctx);
    if (r.kind !== 'ok') return blocked;
    if (r.findings.disabled.length === 0) return { status: 'ok', detail: detail.fixed('hooksEnabledOk') };
    return failNames(r.findings.disabled, 'hooksDisabled', 'hooksEnabled');
  },
};

const flags: Check = {
  id: 'hooks.flags',
  name: 'Guard hooks have the right flags',
  severity: 'required',
  online: false,
  async run(ctx) {
    const r = await load(ctx);
    if (r.kind !== 'ok') return blocked;
    if (r.findings.badFlags.length === 0) return { status: 'ok', detail: detail.fixed('hooksFlagsOk') };
    return failNames(r.findings.badFlags, 'hooksBadFlags', 'hooksFlags');
  },
};

const hookPath: Check = {
  id: 'hooks.path',
  name: 'Guard hooks point to this checkout',
  severity: 'required',
  online: false,
  async run(ctx) {
    const r = await load(ctx);
    if (r.kind !== 'ok') return blocked;
    const { foreignPaths, guardPaths } = r.findings;
    if (foreignPaths.length > 0) return failNames(foreignPaths, 'hooksForeignPath', 'guardRoot');
    const missingFile: string[] = [];
    for (const g of guardPaths) {
      let present = false;
      try {
        present = await ctx.ports.fs.exists(g.path);
      } catch {
        present = false;
      }
      if (!present && !missingFile.includes(g.matcher)) missingFile.push(g.matcher);
    }
    if (missingFile.length > 0) return failNames(missingFile, 'hooksMissingFile', 'guardRoot');
    return { status: 'ok', detail: detail.fixed('hooksPathOk') };
  },
};

async function attempt<T>(f: () => Promise<T>): Promise<T | undefined> {
  try {
    return await f();
  } catch {
    return undefined;
  }
}

const skipUnknown: CheckOutcome = { status: 'skip', detail: detail.fixed('staleUnknown') };

const stale: Check = {
  id: 'hooks.stale',
  name: 'Crew does not run old hooks',
  severity: 'warning',
  online: false,
  async run(ctx) {
    const { fs, process: proc } = ctx.ports;
    const hooksFile = await ctx.shared.hooks();
    const hooksMtimeMs = await attempt(() => fs.mtimeMs(hooksFile.path));
    if (hooksMtimeMs === undefined) return skipUnknown;

    const sep = fs.platform() === 'win32' ? '\\' : '/';
    const home = fs.homedir();
    const logPath = `${home.endsWith(sep) ? home : home + sep}${FILES.crewGatewayLog.split('/').join(sep)}`;
    const tail = await attempt(() => fs.readTail(logPath, DEFAULTS.gatewayLogTailBytes));
    let log: { pid?: number; startMs?: number } = {};
    if (tail?.kind === 'ok') {
      const parsed = parseGatewayLog(tail.text, tail.truncated === true);
      if (parsed.pid !== undefined) {
        log = { pid: parsed.pid };
        if (parsed.startTime !== undefined) {
          const logMtimeMs = await attempt(() => fs.mtimeMs(logPath));
          if (logMtimeMs !== undefined) {
            log = { pid: parsed.pid, startMs: resolveGatewayStart(parsed.startTime, logMtimeMs) };
          }
        }
      }
    }

    const pid = log.pid;
    const pidAlive = pid === undefined ? undefined : await attempt(() => proc.isAlive(pid));

    let crewAppStarts: readonly number[] | undefined;
    if (log.pid === undefined || log.startMs === undefined) {
      const procs = await attempt(() => proc.list());
      crewAppStarts = procs === undefined ? undefined : matchCrewApp(procs);
    }

    const result = decideStale({ hooksMtimeMs, log, pidAlive, crewAppStarts });
    if (result === 'warn') {
      return { status: 'warn', detail: detail.fixed('staleWarn'), fix: fix('staleRestart') };
    }
    if (result === 'ok') return { status: 'ok', detail: detail.fixed('staleOk') };
    return skipUnknown;
  },
};

export const hooksChecks: readonly Check[] = [file, set, extra, enabled, flags, hookPath, stale];
