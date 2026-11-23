import { describe, expect, it } from 'vitest';
import { createCheckContext } from './check-context.js';
import { createSecretRegistry } from './report.js';
import { createFakeEnv, createFakePorts } from './testing/fakes.js';
import { fakePrivateJwk, fakePrivateJwkText, fakeTelegramToken } from './testing/secrets.js';

const ROOT = 'C:\\repo';
const HOME = 'C:\\Users\\fake';

function build(files: Record<string, string>, env: Record<string, string> = {}) {
  const ports = createFakePorts({ fsOptions: { files, homedir: HOME }, env: createFakeEnv(env) });
  const secrets = createSecretRegistry();
  return { ports, secrets, ctx: createCheckContext({ root: ROOT, online: false, ports, secrets }) };
}

describe('check context', () => {
  it('uses the given root and memoizes reads', async () => {
    const { ctx, ports } = build({ [`${ROOT}\\apps\\relay\\.env`]: 'PORT=1' });
    expect(ctx.root).toBe(ROOT);
    const a = await ctx.shared.relayEnv();
    const b = await ctx.shared.relayEnv();
    expect(a).toEqual({ kind: 'ok', value: { PORT: '1' } });
    expect(b).toBe(a);
    expect(ports.fs.reads).toHaveLength(1);
  });

  it('reports missing and invalid without throwing', async () => {
    const { ctx } = build({ [`${ROOT}\\apps\\wallet\\.env.local`]: { kind: 'not_utf8' } as never });
    expect(await ctx.shared.registryEnv()).toEqual({ kind: 'missing' });
    expect(await ctx.shared.walletEnv()).toEqual({ kind: 'invalid' });
  });

  it('registers the raw registry key and its d member', async () => {
    const jwk = fakePrivateJwk(1);
    const raw = fakePrivateJwkText(1);
    const { ctx, secrets } = build({ [`${ROOT}\\apps\\registry\\.env`]: `REGISTRY_KEY='${raw}'` });
    expect((await ctx.shared.registryEnv()).kind).toBe('ok');
    const w = secrets.windows();
    expect(w.has(raw.slice(0, 8))).toBe(true);
    expect(w.has((jwk.d as string).slice(0, 8))).toBe(true);
  });

  it('reads guard.env from home by default and registers non-public values', async () => {
    const token = fakeTelegramToken(3);
    const { ctx, secrets } = build({
      [`${HOME}\\.trick-or-trust\\guard.env`]: `TTT_TELEGRAM_BOT_TOKEN=${token}\nTTT_EXTRA_ID=123456789012\n`,
    });
    const g = await ctx.shared.guardEnv();
    expect(g.path).toBe(`${HOME}\\.trick-or-trust\\guard.env`);
    expect(g.read.kind).toBe('ok');
    expect(secrets.windows().has(token.slice(0, 8))).toBe(true);
    expect(secrets.windows().has('23456789')).toBe(true);
  });

  it('does not register public guard.env values but still registers unknown keys and paths in secret keys', async () => {
    const token = fakeTelegramToken(4);
    const { ctx, secrets } = build({
      [`${HOME}\\.trick-or-trust\\guard.env`]: [
        'TTT_WORKSPACE_ROOT=D:\\proyectos\\trick-or-trust',
        'TTT_RELAY_ORIGIN=http://localhost:8788',
        'TTT_WALLET_URL=https://wallet.example.org',
        'TTT_GUARD_DEV=1',
        'TTT_TELEGRAM_CHAT_ID=123456789012',
        `TTT_TELEGRAM_BOT_TOKEN=${token}`,
        'TTT_UNKNOWN=D:\\other\\unknown-path',
        'TTT_WALLET_URL_EXTRA=http://localhost:1/abcdefgh',
      ].join('\n'),
    });
    expect((await ctx.shared.guardEnv()).read.kind).toBe('ok');
    const w = secrets.windows();
    expect(w.has('trick-or')).toBe(false);
    expect(w.has('23456789')).toBe(false);
    expect(w.has('wallet.e')).toBe(false);
    expect(w.has(token.slice(0, 8))).toBe(true);
    expect(w.has('unknown-')).toBe(true);
    expect(w.has('abcdefgh')).toBe(true);
  });

  it('registers a wallet URL that carries a path or query', async () => {
    const { ctx, secrets } = build({
      [`${HOME}\\.trick-or-trust\\guard.env`]: 'TTT_WALLET_URL=http://localhost:5173/zzzzzzzz\n',
    });
    await ctx.shared.guardEnv();
    expect(secrets.windows().has('zzzzzzzz')).toBe(true);
  });

  it('honors TTT_GUARD_ENV_FILE and marks bad syntax invalid', async () => {
    const custom = 'D:\\cfg\\g.env';
    const { ctx } = build({ [custom]: 'not a valid line' }, { TTT_GUARD_ENV_FILE: custom });
    const g = await ctx.shared.guardEnv();
    expect(g.path).toBe(custom);
    expect(g.read.kind).toBe('invalid');
  });

  it('reads hooks.json under ~/.kiro/crew', async () => {
    const ok = build({ [`${HOME}\\.kiro\\crew\\hooks.json`]: '{"hooks":[]}' });
    expect(await ok.ctx.shared.hooks()).toMatchObject({ read: { kind: 'ok', value: { hooks: [] } } });
    const bad = build({ [`${HOME}\\.kiro\\crew\\hooks.json`]: '{' });
    expect((await bad.ctx.shared.hooks()).read.kind).toBe('invalid');
    expect((await build({}).ctx.shared.hooks()).read.kind).toBe('missing');
  });
});
