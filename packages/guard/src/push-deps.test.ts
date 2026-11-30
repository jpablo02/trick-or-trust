import { afterEach, describe, expect, it, vi } from 'vitest';
import { PUSH_SUBSCRIPTION_FILE, VAPID_FILE } from './push-config.js';
import { createPushDeps, createPushDepsFactory } from './push-deps.js';
import { createMemoryFs } from './testing/fs.js';

const DIR = '/store';

describe('createPushDeps', () => {
  it('forget deletes only the subscription file', async () => {
    const fs = createMemoryFs();
    fs.seedFile(`${DIR}/${PUSH_SUBSCRIPTION_FILE}`, '{}');
    fs.seedFile(`${DIR}/${VAPID_FILE}`, '{}');
    fs.seedFile(`${DIR}/binding.json`, '{}');
    const deps = createPushDeps(fs, DIR);
    await deps.forget();
    expect(fs.list().filter((p) => p.startsWith(`${DIR}/`)).sort()).toEqual([`${DIR}/binding.json`, `${DIR}/${VAPID_FILE}`]);
  });

  it('forget succeeds when the subscription file is already gone', async () => {
    const deps = createPushDeps(createMemoryFs(), DIR);
    await expect(deps.forget()).resolves.toBeUndefined();
  });

  it('config reads from the store directory and gives undefined without files', async () => {
    const deps = createPushDeps(createMemoryFs(), DIR);
    expect(await deps.config()).toBeUndefined();
    expect(typeof deps.sender.send).toBe('function');
  });
});

describe('createPushDepsFactory', () => {
  it('forget removes the subscription in the store it was given, not the default one', async () => {
    const fs = createMemoryFs();
    fs.seedFile(`/env-store/${PUSH_SUBSCRIPTION_FILE}`, '{}');
    fs.seedFile(`${DIR}/${PUSH_SUBSCRIPTION_FILE}`, '{}');
    await createPushDepsFactory(fs)('/env-store').forget();
    expect(fs.list().filter((p) => p.endsWith(PUSH_SUBSCRIPTION_FILE))).toEqual([`${DIR}/${PUSH_SUBSCRIPTION_FILE}`]);
  });
});

describe('bin/guard.ts wiring', () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    vi.doUnmock('./guard.js');
  });

  it('passes a push field into runGuard', async () => {
    const runGuard = vi.fn(async () => 0 as const);
    vi.doMock('./guard.js', () => ({ runGuard }));
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    await import('./bin/guard.js');
    expect(runGuard).toHaveBeenCalledTimes(1);
    const deps = (runGuard.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(typeof deps['push']).toBe('function');
    const push = (deps['push'] as (store: string | undefined) => { sender: unknown; config: unknown; forget: unknown })('/s');
    expect(typeof push.config).toBe('function');
    expect(typeof push.forget).toBe('function');
    expect(push.sender).toBeDefined();
    expect(exit).toHaveBeenCalledWith(0);
  });
});
