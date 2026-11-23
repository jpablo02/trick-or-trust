import { describe, expect, it } from 'vitest';
import { envText, guardEnvPath, makeCtx } from '../testing/checks.js';
import { fakeTelegramToken } from '../testing/secrets.js';
import { guardEnvChecks, isPlaceholderRoot } from './guard-env.js';

const byId = (id: string) => {
  const c = guardEnvChecks.find((x) => x.id === id);
  if (!c) throw new Error(id);
  return c;
};

const WORK = 'C:\\work\\ttt';

function good(): Record<string, string> {
  return {
    TTT_RELAY_ORIGIN: 'http://localhost:8788',
    TTT_WALLET_URL: 'http://localhost:5173',
    TTT_TELEGRAM_BOT_TOKEN: fakeTelegramToken(11),
    TTT_TELEGRAM_CHAT_ID: '-123456',
    TTT_WORKSPACE_ROOT: WORK,
    TTT_GUARD_DEV: '1',
  };
}

function withGuard(values: Record<string, string>, dirs: string[] = [WORK]) {
  return makeCtx({ files: { [guardEnvPath]: envText(values) }, dirs }).ctx;
}

describe('guard-env checks', () => {
  it('pass for a valid file', async () => {
    const ctx = withGuard(good());
    for (const c of guardEnvChecks) expect((await c.run(ctx)).status, c.id).toBe('ok');
  });

  it('file: missing fails and names guard.env in the fix (7.2, 7.10)', async () => {
    const r = await byId('guardenv.file').run(makeCtx().ctx);
    expect(r.status).toBe('fail');
    expect(r.fix).toContain('guard.env');
    expect(r.fix).toContain('docs/local-e2e.md');
  });

  it('file: a line the Guard parser rejects fails', async () => {
    const ctx = makeCtx({ files: { [guardEnvPath]: 'this line has no equals sign' } }).ctx;
    const r = await byId('guardenv.file').run(ctx);
    expect(r.status).toBe('fail');
  });

  it('file: TTT_GUARD_ENV_FILE overrides the default location (7.1)', async () => {
    const custom = 'C:\\elsewhere\\g.env';
    const { ctx } = makeCtx({
      files: { [custom]: envText(good()) },
      env: { TTT_GUARD_ENV_FILE: custom },
    });
    expect((await byId('guardenv.file').run(ctx)).status).toBe('ok');
  });

  it('outside-git: fails when a parent directory is a git work tree (7.3)', async () => {
    const check = byId('guardenv.outside-git');
    expect((await check.run(withGuard(good()))).status).toBe('ok');
    for (const gitDir of ['C:\\Users\\fake\\.trick-or-trust\\.git', 'C:\\Users\\fake\\.git', 'C:\\.git']) {
      const r = await check.run(withGuard(good(), [WORK, gitDir]));
      expect(r.status, gitDir).toBe('fail');
      expect(r.fix).toContain('guard.env');
      expect(r.fix).toContain('docs/local-e2e.md');
    }
  });

  it('each bad variable fails with a fix that names it and the guide (7.4 to 7.7, 7.10)', async () => {
    const cases: [string, string, string, string | undefined][] = [
      ['guardenv.relay-origin', 'TTT_RELAY_ORIGIN', 'http://localhost:8788/', undefined],
      ['guardenv.relay-origin', 'TTT_RELAY_ORIGIN', 'nope', undefined],
      ['guardenv.wallet-url', 'TTT_WALLET_URL', 'ftp://x', undefined],
      ['guardenv.telegram-token', 'TTT_TELEGRAM_BOT_TOKEN', 'abc:def', undefined],
      ['guardenv.telegram-chat', 'TTT_TELEGRAM_CHAT_ID', '12ab', undefined],
    ];
    for (const [id, name, value] of cases) {
      const r = await byId(id).run(withGuard({ ...good(), [name]: value }));
      expect(r.status, `${id} ${value}`).toBe('fail');
      expect(r.fix).toContain(name);
      expect(r.fix).toContain('docs/local-e2e.md');
      expect(r.detail).not.toContain(value);
    }
  });

  it('telegram token: ok prints only "ok"; a bad token is never printed (7.6)', async () => {
    const ok = await byId('guardenv.telegram-token').run(withGuard(good()));
    expect(ok.detail).toBe('ok');
    const bad = fakeTelegramToken(12) + 'x';
    const r = await byId('guardenv.telegram-token').run(withGuard({ ...good(), TTT_TELEGRAM_BOT_TOKEN: bad }));
    expect(r.status).toBe('fail');
    expect(`${r.detail}${r.fix}`).not.toContain(bad);
  });

  it('telegram chat id accepts a leading minus (7.7)', async () => {
    for (const v of ['12345', '-100123']) {
      const r = await byId('guardenv.telegram-chat').run(withGuard({ ...good(), TTT_TELEGRAM_CHAT_ID: v }));
      expect(r.status, v).toBe('ok');
    }
  });

  it('workspace-root: placeholder, missing variable and non-directory fail (7.8)', async () => {
    const check = byId('guardenv.workspace-root');
    const placeholders = ['C:\\path\\to\\trick-or-trust', 'c:/PATH/to/Trick-Or-Trust/'];
    for (const v of placeholders) {
      expect(isPlaceholderRoot(v), v).toBe(true);
      // the placeholder fails even when a directory exists at that path
      const r = await check.run(withGuard({ ...good(), TTT_WORKSPACE_ROOT: v }, [WORK, v]));
      expect(r.status, v).toBe('fail');
      expect(r.fix).toContain('TTT_WORKSPACE_ROOT');
      expect(r.fix).toContain('docs/local-e2e.md');
    }
    const notDir = await check.run(withGuard({ ...good(), TTT_WORKSPACE_ROOT: 'C:\\nowhere' }));
    expect(notDir.status).toBe('fail');
    const { TTT_WORKSPACE_ROOT: _omit, ...rest } = good();
    expect((await check.run(withGuard(rest))).status).toBe('fail');
  });

  it('dev-flag: required for local origins, skipped otherwise (7.9)', async () => {
    const check = byId('guardenv.dev-flag');
    for (const origin of ['http://localhost:8788', 'http://127.0.0.1:8788']) {
      const missing = { ...good(), TTT_RELAY_ORIGIN: origin };
      delete (missing as Record<string, string>).TTT_GUARD_DEV;
      const fail = await check.run(withGuard(missing));
      expect(fail.status, origin).toBe('fail');
      expect(fail.fix).toContain('TTT_GUARD_DEV');
      expect(fail.fix).toContain('docs/local-e2e.md');
      const wrong = await check.run(withGuard({ ...missing, TTT_GUARD_DEV: '0' }));
      expect(wrong.status).toBe('fail');
      const ok = await check.run(withGuard({ ...missing, TTT_GUARD_DEV: '1' }));
      expect(ok.status).toBe('ok');
    }
    const remote = await check.run(
      withGuard({ ...good(), TTT_RELAY_ORIGIN: 'https://relay.example.com', TTT_GUARD_DEV: '' }),
    );
    expect(remote.status).toBe('skip');
  });

  it('settings checks fail closed when guard.env is unreadable', async () => {
    for (const id of ['guardenv.relay-origin', 'guardenv.telegram-token', 'guardenv.dev-flag']) {
      const r = await byId(id).run(makeCtx().ctx);
      expect(r.status, id).toBe('fail');
    }
  });
});
