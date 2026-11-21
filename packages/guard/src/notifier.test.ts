import { describe, expect, it } from 'vitest';
import { NetworkError, type Network } from './deps.js';
import { buildApprovalText, NOTIFY_TIMEOUT_MS, sendApproval } from './notifier.js';
import { createScriptedNetwork } from './testing/network.js';
import { createVirtualClock } from './testing/clock.js';

const botToken = '123456:SECRET-token_abc';
const chatId = '987654321';
const text = buildApprovalText('Bash: ls', 'https://relay.example/a#abc');

describe('buildApprovalText', () => {
  it('carries purpose and link on two lines', () => {
    expect(text).toBe(
      'Trick or treat? Your agent wants to: Bash: ls\nApprove or decline in your Wallet: https://relay.example/a#abc',
    );
  });

  it('removes control characters and truncates at 256 with an ellipsis', () => {
    const out = buildApprovalText(`a\u0007b${'x'.repeat(400)}`, 'L');
    const purpose = out.split('\n')[0]!.replace('Trick or treat? Your agent wants to: ', '');
    expect(purpose).toHaveLength(256);
    expect(purpose.endsWith('…')).toBe(true);
    expect(purpose.startsWith('ab')).toBe(true);
  });
});

describe('sendApproval', () => {
  it('posts the exact JSON to the Telegram endpoint with a 5 s timeout', async () => {
    const net = createScriptedNetwork(createVirtualClock());
    net.script('https://api.telegram.org/bot', { status: 200, body: '{"ok":true}' }, 'POST');
    expect(await sendApproval(net, { botToken, chatId, text })).toBe('sent');
    const req = net.requests[0]!;
    expect(req.method).toBe('POST');
    expect(req.url).toBe(`https://api.telegram.org/bot${botToken}/sendMessage`);
    expect(req.timeoutMs).toBe(NOTIFY_TIMEOUT_MS);
    expect(NOTIFY_TIMEOUT_MS).toBe(5000);
    const body = JSON.parse(req.body!) as Record<string, unknown>;
    expect(body).toEqual({ chat_id: chatId, text, disable_web_page_preview: true });
    expect('parse_mode' in body).toBe(false);
  });

  it.each([400, 401, 429, 500])('maps HTTP %i to notify_failed', async (status) => {
    const net = createScriptedNetwork(createVirtualClock());
    net.script('https://api.telegram.org/bot', { status, body: `${botToken} ${chatId}` });
    const result = await sendApproval(net, { botToken, chatId, text });
    expect(result).toEqual({ code: 'notify_failed', detail: `http_${status}` });
  });

  it.each(['timeout', 'connect', 'aborted'] as const)('maps transport %s to notify_failed', async (kind) => {
    const net = createScriptedNetwork(createVirtualClock());
    net.script('https://api.telegram.org/bot', { drop: kind });
    expect(await sendApproval(net, { botToken, chatId, text })).toEqual({ code: 'notify_failed', detail: kind });
  });

  it('drops a raw exception that contains the token and chat id', async () => {
    const net: Network = {
      request: () =>
        Promise.reject(new Error(`fetch failed https://api.telegram.org/bot${botToken}/sendMessage chat ${chatId}`)),
    };
    const result = await sendApproval(net, { botToken, chatId, text });
    expect(result).toEqual({ code: 'notify_failed', detail: 'unexpected' });
    expect(JSON.stringify(result)).not.toContain(botToken);
    expect(JSON.stringify(result)).not.toContain(chatId);
  });

  it('never rejects, even for a non-Error rejection', async () => {
    const net: Network = { request: () => Promise.reject(botToken) };
    const result = await sendApproval(net, { botToken, chatId, text });
    expect(result).toEqual({ code: 'notify_failed', detail: 'unexpected' });
  });

  it('recognizes NetworkError by class', () => {
    expect(new NetworkError('timeout').kind).toBe('timeout');
  });
});
