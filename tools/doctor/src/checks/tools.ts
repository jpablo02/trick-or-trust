/**
 * Tools and build output Checks (Requirement 3): Node.js version, pnpm, and the
 * four build files that later steps need. All I/O goes through ports.
 */
import path from 'node:path';
import { FILES } from '../defaults.js';
import { detail, fix } from '../safe.js';
import type { Check, CheckOutcome } from '../types.js';
import type { DoctorContext } from '../check-context.js';

export const MIN_NODE_MAJOR = 22;

/** Pure: true when the version string "MAJOR.minor.patch" has a major of at least `min`. */
export function isNodeMajorAtLeast(version: string, min: number = MIN_NODE_MAJOR): boolean {
  const m = /^v?(\d+)(?:\.|$)/.exec(version.trim());
  if (!m) return false;
  return Number(m[1]) >= min;
}

export const nodeVersionCheck: Check = {
  id: 'node.version',
  name: 'node',
  severity: 'required',
  online: false,
  async run(): Promise<CheckOutcome> {
    if (isNodeMajorAtLeast(process.versions.node)) {
      return { status: 'ok', detail: detail.fixed('nodeOk') };
    }
    return { status: 'fail', detail: detail.fixed('nodeOld'), fix: fix('installNode') };
  },
};

export const pnpmVersionCheck: Check = {
  id: 'pnpm.version',
  name: 'pnpm',
  severity: 'required',
  online: false,
  async run(ctx: DoctorContext): Promise<CheckOutcome> {
    const r = await ctx.ports.process.run('pnpm', ['--version']);
    if (r !== undefined && r.exitCode === 0) {
      return { status: 'ok', detail: detail.fixed('pnpmOk') };
    }
    return { status: 'fail', detail: detail.fixed('noPnpm'), fix: fix('installPnpm') };
  },
};

function buildFileCheck(id: string, name: string, relPath: string): Check {
  return {
    id,
    name,
    severity: 'required',
    online: false,
    async run(ctx: DoctorContext): Promise<CheckOutcome> {
      const p = ctx.ports.fs.platform() === 'win32' ? path.win32 : path.posix;
      const file = p.join(ctx.root, ...relPath.split('/'));
      if (await ctx.ports.fs.exists(file)) {
        return { status: 'ok', detail: detail.fixed('buildOk') };
      }
      return { status: 'fail', detail: detail.fixed('buildMissing'), fix: fix('build') };
    },
  };
}

export const buildGuardCheck = buildFileCheck('build.guard-guard', 'build.guard', FILES.guardBin);
export const buildAgentCheck = buildFileCheck('build.guard-agent', 'build.agent', FILES.agentBin);
export const buildRegistryCheck = buildFileCheck('build.registry', 'build.registry', FILES.registryEntry);
export const buildRelayCheck = buildFileCheck('build.relay', 'build.relay', FILES.relayEntry);

export const toolsChecks: readonly Check[] = [
  nodeVersionCheck,
  pnpmVersionCheck,
  buildGuardCheck,
  buildAgentCheck,
  buildRegistryCheck,
  buildRelayCheck,
];
