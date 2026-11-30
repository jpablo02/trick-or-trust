import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { generatePrivateKey } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { addressOf, PAY_KEY_FILE, payKeyV1, printPayKeyFile } from '../pay-key.js';
import { createWorld, STORE, type World } from '../testing/world.js';
import { COMMANDS, notWired, runCli, USAGE, type CommandHandler } from './dispatch.js';
import { buildServeDeps, startServer } from './serve.js';

const collect = () => {
  const lines: string[] = [];
  return { lines, io: { stdout: (text: string) => void lines.push(text), stderr: (text: string) => void lines.push(text) } };
};

describe('runCli', () => {
  it('has one table with serve, keygen, mandate, revocations and connect wired', () => {
    expect(Object.keys(COMMANDS).sort()).toEqual(['connect', 'keygen', 'mandate', 'revocations', 'serve']);
  });

  it('keygen and mandate refuse unknown arguments with a fixed usage line and exit code 2', async () => {
    for (const argv of [['keygen', '--anything'], ['mandate'], ['mandate', 'nope'], ['mandate', 'import'], ['mandate', 'receive', '--anything']]) {
      const { io, lines } = collect();
      expect(await runCli(argv, io)).toBe(2);
      expect(lines.join('')).toMatch(/^usage: ttt-pay /);
      expect(lines.join('')).not.toContain('anything');
    }
  });

  it('an unknown or missing command prints the usage and returns 2', async () => {
    for (const argv of [[], ['nope'], ['constructor'], ['__proto__'], ['toString']]) {
      const { io, lines } = collect();
      expect(await runCli(argv, io)).toBe(2);
      expect(lines).toEqual([USAGE]);
    }
  });

  it('runs the handler named by the first argument with the rest, and returns its code', async () => {
    const seen: (readonly string[])[] = [];
    const table: Record<string, CommandHandler> = {
      one: async (args) => {
        seen.push(args);
        return 0;
      },
      keep: async () => undefined,
      boom: async () => {
        throw new Error('C:\\secret\\path');
      },
    };
    const { io, lines } = collect();
    expect(await runCli(['one', 'a', 'b'], io, table)).toBe(0);
    expect(seen).toEqual([['a', 'b']]);
    expect(await runCli(['keep'], io, table)).toBeUndefined();
    expect(await runCli(['boom'], io, table)).toBe(1);
    expect(lines.join('')).not.toContain('secret');
  });

  it('notWired names the command and the task', async () => {
    const { io, lines } = collect();
    expect(await notWired('keygen', '5.1')([], io)).toBe(2);
    expect(lines[0]).toContain('`keygen`');
    expect(lines[0]).toContain('5.1');
  });
});

async function connectServer(world: World, deps = world.deps) {
  const { io, lines } = collect();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  const started = await startServer({ deps, transport: serverSide }, io);
  await client.connect(clientSide);
  return { client, lines, started };
}

const call = async (client: Client, url: string) => {
  const result = await client.callTool({ name: 'pay_x402', arguments: { url } });
  const text = (result['content'] as { text: string }[])[0]?.text ?? '';
  return { isError: result['isError'] === true, json: JSON.parse(text) as Record<string, unknown> };
};

describe('ttt-pay serve (startServer)', () => {
  it('builds production deps that contain the push field (wallet-push 5.9)', () => {
    const deps = buildServeDeps();
    expect(deps.push).toBeTypeOf('function');
  });

  it('serves the one tool with the settings and the Pay_Key of the store', async () => {
    const key = generatePrivateKey();
    const world = await createWorld({ mandates: [{ payerAddress: addressOf(key) }], signerAddress: addressOf(key) });
    world.fs.seed(`${STORE}/${PAY_KEY_FILE}`, printPayKeyFile(payKeyV1(key)));
    const { client, lines } = await connectServer(world);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['pay_x402']);
    const refused = await call(client, 'http://shop.example/paid');
    expect(refused).toMatchObject({ isError: true, json: { ok: false, code: 'url_invalid' } });
    expect(lines).toEqual([]);
  });

  it('ignores an invalid TTT_SHOP_ORIGIN: the pay tool loads its settings and answers as usual (Requirement 2.14)', async () => {
    const key = generatePrivateKey();
    const world = await createWorld({ mandates: [{ payerAddress: addressOf(key) }], signerAddress: addressOf(key) });
    world.fs.seed(`${STORE}/${PAY_KEY_FILE}`, printPayKeyFile(payKeyV1(key)));
    const deps = { ...world.deps, proc: { ...world.deps.proc, env: (n: string) => (n === 'TTT_SHOP_ORIGIN' ? 'not a url' : world.deps.proc.env(n)) } };
    const { client, lines } = await connectServer(world, deps);
    expect(await call(client, 'http://shop.example/paid')).toMatchObject({ isError: true, json: { ok: false, code: 'url_invalid' } });
    expect(lines).toEqual([]);
  });

  it('without a key the server still starts and every call says key_unreadable', async () => {
    const world = await createWorld({});
    const { client, lines } = await connectServer(world);
    expect(await call(client, 'https://shop.example/paid')).toMatchObject({ isError: true, json: { code: 'key_unreadable' } });
    expect(lines.join('')).toContain('ttt-pay keygen');
  });

  it('with unusable settings the server still starts and every call says why, with names only', async () => {
    const world = await createWorld({});
    const deps = { ...world.deps, proc: { ...world.deps.proc, env: (n: string) => (n === 'TTT_PAY_TOOL_TIMEOUT_SECONDS' ? 'abc' : world.deps.proc.env(n)) } };
    const { client, lines } = await connectServer(world, deps);
    expect(await call(client, 'https://shop.example/paid')).toMatchObject({ isError: true, json: { code: 'config_invalid' } });
    expect(lines.join('')).toContain('TTT_PAY_TOOL_TIMEOUT_SECONDS');
    expect(lines.join('')).not.toContain('abc');
  });
});
