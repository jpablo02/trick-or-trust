import { describe, expect, it } from 'vitest';
import { createCheckContext } from '../check-context.js';
import { createFakePorts, createFakeProcess } from '../testing/fakes.js';
import {
  buildAgentCheck,
  buildGuardCheck,
  buildRegistryCheck,
  buildRelayCheck,
  isNodeMajorAtLeast,
  nodeVersionCheck,
  pnpmVersionCheck,
  toolsChecks,
} from './tools.js';

const root = 'C:\\repo';
const secrets = { add: () => undefined, windows: () => new Set<string>() };

function ctxWith(ports = createFakePorts()) {
  return createCheckContext({ root, online: false, ports, secrets });
}

describe('isNodeMajorAtLeast', () => {
  it('compares the major version', () => {
    expect(isNodeMajorAtLeast('22.0.0')).toBe(true);
    expect(isNodeMajorAtLeast('v24.1.2')).toBe(true);
    expect(isNodeMajorAtLeast('21.9.9')).toBe(false);
    expect(isNodeMajorAtLeast('abc')).toBe(false);
  });
});

describe('tools checks', () => {
  it('exposes six required checks', () => {
    expect(toolsChecks).toHaveLength(6);
    expect(toolsChecks.every((c) => c.severity === 'required' && !c.online)).toBe(true);
  });

  it('node check passes on the running Node', async () => {
    const r = await nodeVersionCheck.run(ctxWith());
    expect(r.status).toBe('ok');
  });

  it.each([
    ['21.9.9', 'fail'],
    ['22.0.0', 'ok'],
  ] as const)('node check on Node %s is %s', async (version, status) => {
    const original = Object.getOwnPropertyDescriptor(process.versions, 'node')!;
    Object.defineProperty(process.versions, 'node', { value: version, configurable: true });
    try {
      const r = await nodeVersionCheck.run(ctxWith());
      expect(r.status).toBe(status);
      if (status === 'fail') expect(r.fix).toBeTruthy();
    } finally {
      Object.defineProperty(process.versions, 'node', original);
    }
  });

  it.each([
    ['guard', buildGuardCheck, 'packages\\guard\\dist\\bin\\guard.js'],
    ['agent', buildAgentCheck, 'packages\\guard\\dist\\bin\\agent.js'],
    ['registry', buildRegistryCheck, 'apps\\registry\\dist\\server.js'],
    ['relay', buildRelayCheck, 'apps\\relay\\dist\\server.js'],
  ] as const)('build.%s check fails with the build fix when missing and passes when present', async (_n, check, rel) => {
    const missing = await check.run(ctxWith());
    expect(missing.status).toBe('fail');
    expect(missing.fix).toBe('Run "pnpm build".');
    const present = createFakePorts({ fsOptions: { platform: 'win32', files: { [`C:\\repo\\${rel}`]: '' } } });
    expect((await check.run(ctxWith(present))).status).toBe('ok');
  });

  it('pnpm check runs pnpm --version through the process port', async () => {
    const proc = createFakeProcess({ runs: { 'pnpm --version': { exitCode: 0, stdout: '9.0.0' } } });
    const ctx = ctxWith(createFakePorts({ process: proc }));
    expect((await pnpmVersionCheck.run(ctx)).status).toBe('ok');
    expect(proc.runCalls).toEqual([{ file: 'pnpm', args: ['--version'] }]);
  });

  it('pnpm check fails with a fix when pnpm cannot run or exits non-zero', async () => {
    const missing = await pnpmVersionCheck.run(ctxWith());
    expect(missing.status).toBe('fail');
    expect(missing.fix).toContain('pnpm');
    const proc = createFakeProcess({ runs: { 'pnpm --version': { exitCode: 1, stdout: '' } } });
    expect((await pnpmVersionCheck.run(ctxWith(createFakePorts({ process: proc })))).status).toBe('fail');
  });

  it('build check passes when the file exists and fails with the build fix otherwise', async () => {
    const ports = createFakePorts({
      fsOptions: { platform: 'win32', files: { 'C:\\repo\\packages\\guard\\dist\\bin\\guard.js': '' } },
    });
    expect((await buildGuardCheck.run(ctxWith(ports))).status).toBe('ok');
    const r = await buildRelayCheck.run(ctxWith(ports));
    expect(r.status).toBe('fail');
    expect(r.fix).toBe('Run "pnpm build".');
  });
});
