import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { generatePrivateKey } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { payError, payErrorMessage } from './errors.js';
import { addressOf, PAY_KEY_FILE, payKeyV1, printPayKeyFile } from './pay-key.js';
import type { PayOutput } from './pay-tool.js';
import { createPayServer, PAY_TOOL_NAME, toToolResult } from './server.js';
import { createLazySigner } from './signer.js';
import { containsSecret } from './testing/secret-scan.js';
import { createWorld, STORE, TX_HASH } from './testing/world.js';
import { UNTRUSTED_BANNER } from './response.js';

async function connect(tool: { pay(input: unknown): Promise<PayOutput> }) {
  const server = createPayServer(tool);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return { client, server };
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>): string {
  const content = result['content'] as { type: string; text: string }[];
  expect(content).toHaveLength(1);
  expect(content[0]?.type).toBe('text');
  return content[0]?.text ?? '';
}

const okResult: PayOutput = {
  ok: true,
  status: 200,
  paid: true,
  payment: { amount: '10000', network: 'eip155:84532', payTo: '0x2222222222222222222222222222222222222222', txHash: TX_HASH },
  untrusted: true,
  body: `${UNTRUSTED_BANNER}hello`,
};

describe('the Pay_Server', () => {
  it('lists exactly one tool, pay_x402, with a url of at most 2048 characters', async () => {
    const { client } = await connect({ pay: async () => okResult });
    const listed = await client.listTools();
    expect(listed.tools).toHaveLength(1);
    const tool = listed.tools[0];
    expect(tool?.name).toBe(PAY_TOOL_NAME);
    expect(tool?.inputSchema).toMatchObject({ type: 'object', required: ['url'], properties: { url: { type: 'string', maxLength: 2048 } } });
    expect(tool?.description).toContain('untrusted');
    expect(tool?.description).toContain('do not retry on your own');
  });

  it('returns the result as JSON text, without isError', async () => {
    const seen: unknown[] = [];
    const { client } = await connect({
      pay: async (input) => {
        seen.push(input);
        return okResult;
      },
    });
    const result = await client.callTool({ name: PAY_TOOL_NAME, arguments: { url: 'https://shop.example/paid' } });
    expect(result['isError']).toBeUndefined();
    expect(JSON.parse(textOf(result))).toEqual(okResult);
    expect(seen).toEqual(['https://shop.example/paid']);
  });

  it('returns a PayError with isError set and the fixed message', async () => {
    const { client } = await connect({ pay: async () => payError('owner_declined') });
    const result = await client.callTool({ name: PAY_TOOL_NAME, arguments: { url: 'https://shop.example/paid' } });
    expect(result['isError']).toBe(true);
    expect(JSON.parse(textOf(result))).toEqual({ ok: false, code: 'owner_declined', message: payErrorMessage('owner_declined') });
    expect(textOf(result)).toContain('Do not retry on your own');
  });

  it('a tool that throws becomes internal_error: no exception text reaches the client', async () => {
    const { client } = await connect({
      pay: async () => {
        throw new Error('secret path C:\\Users\\bob\\key.json');
      },
    });
    const result = await client.callTool({ name: PAY_TOOL_NAME, arguments: { url: 'https://shop.example/paid' } });
    expect(result['isError']).toBe(true);
    expect(JSON.parse(textOf(result))).toMatchObject({ ok: false, code: 'internal_error' });
    expect(textOf(result)).not.toContain('bob');
  });

  it('refuses a url over 2048 characters or of another type, never calling the tool and never echoing it', async () => {
    let calls = 0;
    const { client } = await connect({
      pay: async () => {
        calls += 1;
        return okResult;
      },
    });
    const long = `https://shop.example/${'a'.repeat(2100)}`;
    for (const args of [{ url: long }, { url: 42 }, {}, { url: null }]) {
      const outcome = await client.callTool({ name: PAY_TOOL_NAME, arguments: args }).then(
        (result) => `${result['isError'] === true ? 'error' : 'ok'}:${textOf(result)}`,
        (error: unknown) => `rejected:${error instanceof Error ? error.message : ''}`,
      );
      expect(outcome).not.toContain('aaaaaaaa');
      expect(outcome.startsWith('ok:')).toBe(false);
    }
    expect(calls).toBe(0);
  });

  it('an unknown tool is refused', async () => {
    const { client } = await connect({ pay: async () => okResult });
    const outcome = await client.callTool({ name: 'other_tool', arguments: {} }).then(
      (result) => result['isError'] === true,
      () => true,
    );
    expect(outcome).toBe(true);
  });

  it('end to end with the real tool and the real signer: a payment, a refusal, and no key in any message', async () => {
    const key = generatePrivateKey();
    const payer = addressOf(key);
    const world = await createWorld({
      mandates: [{ payerAddress: payer }],
      signerAddress: payer,
      signer: async (fs) => {
        fs.seed(`${STORE}/${PAY_KEY_FILE}`, printPayKeyFile(payKeyV1(key)));
        const lazy = await createLazySigner({ fs, storeDir: STORE });
        if (!lazy.ok) throw new Error('signer');
        return lazy.signer;
      },
    });
    const { client } = await connect(world.tool);
    const paid = await client.callTool({ name: PAY_TOOL_NAME, arguments: { url: 'https://shop.example/paid' } });
    await world.tool.settled();
    expect(paid['isError']).toBeUndefined();
    expect(JSON.parse(textOf(paid))).toMatchObject({ ok: true, paid: true, status: 200, untrusted: true });
    const refused = await client.callTool({ name: PAY_TOOL_NAME, arguments: { url: 'http://shop.example/paid' } });
    expect(refused['isError']).toBe(true);
    expect(JSON.parse(textOf(refused))).toMatchObject({ ok: false, code: 'url_invalid' });
    expect(containsSecret(`${textOf(paid)}\n${textOf(refused)}`, key)).toBe(false);
  });

  it('toToolResult marks only errors', () => {
    expect(toToolResult(okResult)).not.toHaveProperty('isError');
    expect(toToolResult(payError('timeout'))).toMatchObject({ isError: true });
  });
});
