import { describe, expect, it } from 'vitest';
import { createCheckContext } from '../check-context.js';
import { runChecks } from '../runner.js';
import { createFakeEnv, createFakeNet, createFakePorts, type NetScript } from '../testing/fakes.js';
import { envText, guardEnvPath, HOME, registryKeyAndDid, ROOT, walletEnvPath } from '../testing/checks.js';
import { fakeTelegramToken } from '../testing/secrets.js';
import { onlineChecks } from './online.js';

const REGISTRY_URL = 'http://localhost:8787/registry-key';
const RELAY_URL = 'http://localhost:8788/v1/challenges/doctor-probe';
const WALLET_URL = 'http://localhost:5173/';
const WALLET_ORIGIN = 'http://localhost:5173';

const byId = (id: string) => {
  const c = onlineChecks.find((x) => x.id === id);
  if (!c) throw new Error(`unknown check ${id}`);
  return c;
};

function setup(
  scripts: Record<string, NetScript>,
  files: Record<string, string> = {},
  online = true,
) {
  const net = createFakeNet(scripts);
  const ports = createFakePorts({
    fsOptions: { platform: 'win32', homedir: HOME, files },
    gitOptions: { files: [] },
    net,
    env: createFakeEnv({}),
  });
  const secrets = { add: () => undefined, windows: () => new Set<string>() };
  const ctx = createCheckContext({ root: ROOT, online, ports, secrets });
  return { ctx, net, ports };
}

describe('online.registry-reachable', () => {
  it('passes on a 2xx answer and sends one GET with the 5000 ms timeout', async () => {
    const { ctx, net } = setup({ [REGISTRY_URL]: { kind: 'response', status: 200 } });
    const r = await byId('online.registry-reachable').run(ctx);
    expect(r.status).toBe('ok');
    expect(net.urls).toEqual([REGISTRY_URL]);
    expect(net.requests[0]?.opts.timeoutMs).toBe(5000);
  });

  it('timeout fails and names the Registry in the fix', async () => {
    const { ctx } = setup({ [REGISTRY_URL]: { kind: 'timeout' } });
    const r = await byId('online.registry-reachable').run(ctx);
    expect(r.status).toBe('fail');
    expect(r.detail).toBe('No answer within 5 seconds');
    expect(r.fix).toContain('Registry');
  });

  it('network error fails with the fixed unreachable text', async () => {
    const { ctx } = setup({ [REGISTRY_URL]: { kind: 'error' } });
    const r = await byId('online.registry-reachable').run(ctx);
    expect(r.status).toBe('fail');
    expect(r.detail).toBe('Not reachable');
  });

  it('error status prints only the code, never the body', async () => {
    const { ctx, net } = setup({
      [REGISTRY_URL]: { kind: 'response', status: 503, body: 'internal stack trace' },
    });
    const r = await byId('online.registry-reachable').run(ctx);
    expect(r.status).toBe('fail');
    expect(r.detail).toBe('HTTP 503');
    expect(net.requests[0]?.opts.readBody).toBe(false);
  });
});

describe('online.registry-did', () => {
  const { did } = registryKeyAndDid(1);
  const walletFiles = (value: string) => ({ [walletEnvPath]: envText({ VITE_REGISTRY_DID: value }) });

  it('passes when the Registry DID equals VITE_REGISTRY_DID', async () => {
    const { ctx } = setup(
      { [REGISTRY_URL]: { kind: 'response', status: 200, body: JSON.stringify({ did }) } },
      walletFiles(did),
    );
    const r = await byId('online.registry-did').run(ctx);
    expect(r.status).toBe('ok');
    expect(r.detail).not.toContain(did);
  });

  it('fails with the fixed mismatch message and prints neither DID', async () => {
    const other = registryKeyAndDid(2).did;
    const { ctx } = setup(
      { [REGISTRY_URL]: { kind: 'response', status: 200, body: JSON.stringify({ did: other }) } },
      walletFiles(did),
    );
    const r = await byId('online.registry-did').run(ctx);
    expect(r.status).toBe('fail');
    expect(r.detail).toBe('Registry DID does not match VITE_REGISTRY_DID');
    expect(`${r.detail} ${r.fix ?? ''}`).not.toContain(other);
    expect(`${r.detail} ${r.fix ?? ''}`).not.toContain(did);
  });

  it('fails without a request when the Wallet DID is unreadable', async () => {
    const { ctx, net } = setup({});
    const r = await byId('online.registry-did').run(ctx);
    expect(r.status).toBe('fail');
    expect(r.detail).toBe('VITE_REGISTRY_DID is not available to compare');
    expect(net.urls).toEqual([]);
  });

  it('fails when the answer has no usable DID', async () => {
    const { ctx } = setup(
      { [REGISTRY_URL]: { kind: 'response', status: 200, body: 'not json' } },
      walletFiles(did),
    );
    const r = await byId('online.registry-did').run(ctx);
    expect(r.status).toBe('fail');
    expect(r.detail).toBe('Registry answer has no usable DID');
  });
});

describe('online.relay-cors', () => {
  it('passes when Access-Control-Allow-Origin equals the Wallet origin, sending the Origin header', async () => {
    const { ctx, net } = setup({
      [RELAY_URL]: { kind: 'response', status: 404, headers: { 'Access-Control-Allow-Origin': WALLET_ORIGIN } },
    });
    const r = await byId('online.relay-cors').run(ctx);
    expect(r.status).toBe('ok');
    expect(net.requests[0]?.headers['Origin']).toBe(WALLET_ORIGIN);
  });

  it('fails when the CORS header is missing', async () => {
    const { ctx } = setup({ [RELAY_URL]: { kind: 'response', status: 200 } });
    const r = await byId('online.relay-cors').run(ctx);
    expect(r.status).toBe('fail');
    expect(r.detail).toBe('Relay does not allow the Wallet origin');
    expect(r.fix).toContain('RELAY_ALLOWED_ORIGINS');
  });

  it('fails when the header names another origin', async () => {
    const { ctx } = setup({
      [RELAY_URL]: { kind: 'response', status: 200, headers: { 'Access-Control-Allow-Origin': 'https://x.test' } },
    });
    expect((await byId('online.relay-cors').run(ctx)).status).toBe('fail');
  });

  it('timeout fails and names the Relay', async () => {
    const { ctx } = setup({ [RELAY_URL]: { kind: 'timeout' } });
    const r = await byId('online.relay-cors').run(ctx);
    expect(r.status).toBe('fail');
    expect(r.fix).toContain('Relay');
  });
});

describe('online.wallet', () => {
  it('any HTTP answer passes, including an error status', async () => {
    const { ctx } = setup({ [WALLET_URL]: { kind: 'response', status: 404 } });
    expect((await byId('online.wallet').run(ctx)).status).toBe('ok');
  });

  it('network error fails and names the Wallet', async () => {
    const { ctx } = setup({ [WALLET_URL]: { kind: 'error' } });
    const r = await byId('online.wallet').run(ctx);
    expect(r.status).toBe('fail');
    expect(r.fix).toContain('Wallet');
  });
});

describe('online.telegram', () => {
  const token = fakeTelegramToken(7);
  const url = `https://api.telegram.org/bot${token}/getMe`;
  const guardFiles = { [guardEnvPath]: envText({ TTT_TELEGRAM_BOT_TOKEN: token }) };

  it('passes on 2xx and uses the token only in the getMe URL', async () => {
    const { ctx, net } = setup({ [url]: { kind: 'response', status: 200 } }, guardFiles);
    const r = await byId('online.telegram').run(ctx);
    expect(r.status).toBe('ok');
    expect(net.urls).toEqual([url]);
    expect(net.requests[0]?.headers).toEqual({});
    expect(`${r.detail} ${r.fix ?? ''}`).not.toContain(token);
  });

  it('error status prints only the code and not the token', async () => {
    const { ctx } = setup({ [url]: { kind: 'response', status: 401, body: token } }, guardFiles);
    const r = await byId('online.telegram').run(ctx);
    expect(r.status).toBe('fail');
    expect(r.detail).toBe('HTTP 401');
    expect(`${r.detail} ${r.fix ?? ''}`).not.toContain(token);
  });

  it('fails without a request when there is no token', async () => {
    const { ctx, net } = setup({});
    const r = await byId('online.telegram').run(ctx);
    expect(r.status).toBe('fail');
    expect(net.urls).toEqual([]);
  });

  it('timeout fails without echoing the token', async () => {
    const { ctx } = setup({ [url]: { kind: 'timeout' } }, guardFiles);
    const r = await byId('online.telegram').run(ctx);
    expect(r.status).toBe('fail');
    expect(`${r.detail} ${r.fix ?? ''}`).not.toContain(token);
  });
});

describe('online checks through the runner', () => {
  it('sends no request and skips every Online_Check when --online is absent', async () => {
    const { ctx, net } = setup({}, {}, false);
    const results = await runChecks(onlineChecks, ctx);
    expect(net.urls).toEqual([]);
    expect(results).toHaveLength(onlineChecks.length);
    expect(results.every((r) => r.status === 'skip')).toBe(true);
  });

  it('runs the Checks with --online even when an offline prerequisite failed, GET only', async () => {
    // No env files exist: every offline prerequisite would fail.
    const { ctx, net } = setup({ [WALLET_URL]: { kind: 'response', status: 200 } }, {}, true);
    const results = await runChecks(onlineChecks, ctx);
    expect(net.urls).toContain(REGISTRY_URL);
    expect(net.urls).toContain(RELAY_URL);
    expect(net.urls).toContain(WALLET_URL);
    expect(results.find((r) => r.id === 'online.wallet')?.status).toBe('ok');
    expect(net.requests.every((q) => q.opts.timeoutMs === 5000)).toBe(true);
    // The port has no method other than get, so every request is a GET by construction.
    expect(Object.keys(net).filter((k) => ['post', 'put', 'delete', 'patch'].includes(k))).toEqual([]);
  });

  it('a throwing network port becomes a fail without leaking the message', async () => {
    const token = fakeTelegramToken(9);
    const url = `https://api.telegram.org/bot${token}/getMe`;
    const { ctx } = setup(
      { [url]: { kind: 'throw', secret: token } },
      { [guardEnvPath]: envText({ TTT_TELEGRAM_BOT_TOKEN: token }) },
    );
    const results = await runChecks(onlineChecks, ctx);
    const t = results.find((r) => r.id === 'online.telegram');
    expect(t?.status).toBe('fail');
    expect(`${t?.detail} ${t?.fix ?? ''}`).not.toContain(token);
  });
});
