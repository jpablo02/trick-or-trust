import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CREW_MATCHERS } from '@trick-or-trust/guard/hooks-check';
import { HOME, ROOT, makeCtx, type Setup } from '../testing/checks.js';
import { payChecks } from './pay.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SHIPPED_PATH = path.resolve(here, '..', '..', '..', '..', 'packages', 'guard', 'hooks', 'crew-hooks.json');
const shippedText = readFileSync(SHIPPED_PATH, 'utf8');
const rendered = shippedText.replaceAll('{{GUARD_ROOT}}', 'C:/repo');

const store = path.win32.join(HOME, '.trick-or-trust', 'agent');
const keyFile = path.win32.join(store, 'pay-key.json');
const mandatesFile = path.win32.join(store, 'mandates.json');
const ledgerFile = path.win32.join(store, 'payment-spend.json');
const hooksFile = path.win32.join(HOME, '.kiro/crew/hooks.json');
const shippedFile = path.win32.join(ROOT, 'packages/guard/hooks/crew-hooks.json');
const workspaceMcp = path.win32.join(ROOT, '.kiro/settings/mcp.json');
const userMcp = path.win32.join(HOME, '.kiro/settings/mcp.json');

const ADDRESS = `0x${'a'.repeat(40)}`;
const PRIVATE = `0x${'b'.repeat(64)}`;
const v1 = JSON.stringify({ v: 1, address: ADDRESS, privateKey: PRIVATE });
const v2 = JSON.stringify({ v: 2, protection: 'dpapi', address: ADDRESS, blob: 'QUJDRA==' });
const payEntry = { command: 'node', args: ['C:/repo/packages/pay/dist/bin/ttt-pay.js', 'serve'] };
const mcp = (servers: Record<string, unknown>): string => JSON.stringify({ mcpServers: servers });

function check(id: string) {
  const c = payChecks.find((x) => x.id === id);
  if (!c) throw new Error(id);
  return c;
}
async function run(id: string, files: NonNullable<Setup['files']>, extra: Partial<Setup> = {}) {
  const added: string[] = [];
  const { ctx, ports } = makeCtx({ files, ...extra });
  const spy = { ...ctx, secrets: { add: (v: string) => void added.push(v), windows: () => new Set<string>() } };
  const out = await check(id).run(spy);
  return { out, added, ports };
}
const goodHooks = { [hooksFile]: rendered, [shippedFile]: shippedText };

describe('pay checks list', () => {
  it('has the seven ids, hooks checks required and pay data checks warnings', () => {
    expect(payChecks.map((c) => c.id)).toEqual([
      'pay.key', 'pay.key.protection', 'pay.mandates', 'pay.ledger', 'pay.registered', 'pay.hooks.match', 'pay.hooks.intact',
    ]);
    for (const c of payChecks) {
      expect(c.online).toBe(false);
      expect(c.severity).toBe(c.id.startsWith('pay.hooks') ? 'required' : 'warning');
    }
  });
});

describe('pay.key and pay.key.protection', () => {
  it('missing key warns with the keygen fix', async () => {
    const { out } = await run('pay.key', {});
    expect(out.status).toBe('warn');
    expect(out.fix).toContain('ttt-pay keygen');
  });
  it('a malformed key warns', async () => {
    for (const text of ['{', '{"v":1}', JSON.stringify({ v: 1, address: 'x', privateKey: PRIVATE }), JSON.stringify({ v: 3 })]) {
      expect((await run('pay.key', { [keyFile]: text })).out.status).toBe('warn');
    }
    expect((await run('pay.key', { [keyFile]: { kind: 'error' } })).out.status).toBe('warn');
  });
  it('a valid V1 and V2 file is ok and registers its secret members', async () => {
    const a = await run('pay.key', { [keyFile]: v1 });
    expect(a.out.status).toBe('ok');
    expect(a.added).toEqual([PRIVATE]);
    const b = await run('pay.key', { [keyFile]: v2 });
    expect(b.out.status).toBe('ok');
    expect(b.added).toEqual(['QUJDRA==']);
  });
  it('never prints the address, the key or the blob', async () => {
    for (const text of [v1, v2]) {
      for (const id of ['pay.key', 'pay.key.protection']) {
        const { out } = await run(id, { [keyFile]: text });
        const shown = JSON.stringify(out);
        for (const s of [ADDRESS, PRIVATE, 'QUJDRA==', HOME]) expect(shown).not.toContain(s);
      }
    }
  });
  it('dpapi is ok; a plain file is weak on win32 and fine elsewhere', async () => {
    expect((await run('pay.key.protection', { [keyFile]: v2 })).out).toMatchObject({ status: 'ok', detail: 'Pay_Key protection: dpapi' });
    expect((await run('pay.key.protection', { [keyFile]: v1 })).out.status).toBe('warn');
  });
  it('skips the protection level when there is no usable key', async () => {
    expect((await run('pay.key.protection', {})).out.status).toBe('skip');
  });
  it('honours TTT_AGENT_STORE and warns for a relative one', async () => {
    const dir = 'D:\\agent-store';
    const ok = await run('pay.key', { [`${dir}\\pay-key.json`]: v1 }, { env: { TTT_AGENT_STORE: dir } });
    expect(ok.out.status).toBe('ok');
    const rel = await run('pay.key', { [keyFile]: v1 }, { env: { TTT_AGENT_STORE: 'relative\\dir' } });
    expect(rel.out.status).toBe('warn');
    expect(rel.out.fix).toContain('TTT_AGENT_STORE');
  });
});

describe('pay.mandates', () => {
  const store1 = (n: number): string =>
    JSON.stringify({ v: 1, mandates: Array.from({ length: n }, (_, i) => ({ credential: `abc.def${i}~x` })) });
  it('a missing store is an empty store', async () => {
    expect((await run('pay.mandates', {})).out).toMatchObject({ status: 'ok', detail: 'Mandate_Store has no mandates yet' });
  });
  it('reports the count without the credentials', async () => {
    const r = await run('pay.mandates', { [mandatesFile]: store1(3) });
    expect(r.out).toMatchObject({ status: 'ok', detail: 'Mandate_Store has 3 mandates' });
    expect(JSON.stringify(r.out)).not.toContain('abc.def');
    expect((await run('pay.mandates', { [mandatesFile]: store1(1) })).out.detail).toBe('Mandate_Store has 1 mandate');
  });
  it.each([
    ['not json', '{'],
    ['wrong version', JSON.stringify({ v: 2, mandates: [] })],
    ['extra key', JSON.stringify({ v: 1, mandates: [], x: 1 })],
    ['bad credential', JSON.stringify({ v: 1, mandates: [{ credential: 'a b' }] })],
    ['too many', store1(17)],
  ])('%s warns', async (_n, text) => {
    expect((await run('pay.mandates', { [mandatesFile]: text })).out.status).toBe('warn');
  });
  it('an unreadable or too large file warns', async () => {
    expect((await run('pay.mandates', { [mandatesFile]: { kind: 'too_large' } })).out.status).toBe('warn');
    expect((await run('pay.mandates', { [mandatesFile]: { kind: 'not_utf8' } })).out.status).toBe('warn');
  });
});

describe('pay.ledger', () => {
  const entry = { at: 1, amount: 50000, mandateId: null };
  it('missing is ok, valid reports the count, invalid warns', async () => {
    expect((await run('pay.ledger', {})).out.status).toBe('ok');
    const r = await run('pay.ledger', { [ledgerFile]: JSON.stringify({ v: 1, entries: [entry, { ...entry, mandateId: 'm1' }] }) });
    expect(r.out).toMatchObject({ status: 'ok', detail: 'Spend ledger has 2 entries' });
    for (const text of [
      '{',
      JSON.stringify({ v: 1, entries: [{ ...entry, amount: 0 }] }),
      JSON.stringify({ v: 1, entries: [{ ...entry, amount: 1.5 }] }),
      JSON.stringify({ v: 2, entries: [] }),
    ]) {
      expect((await run('pay.ledger', { [ledgerFile]: text })).out.status).toBe('warn');
    }
  });
});

describe('pay.registered', () => {
  it('warns when neither settings file has ttt-pay', async () => {
    const r = await run('pay.registered', { [workspaceMcp]: mcp({ other: payEntry }), [userMcp]: '{' });
    expect(r.out.status).toBe('warn');
    expect(r.out.fix).toContain('mcp.json');
  });
  it('is ok from the workspace file, the user file, or both', async () => {
    const w = await run('pay.registered', { [workspaceMcp]: mcp({ 'ttt-pay': payEntry }) });
    expect(w.out.status).toBe('ok');
    expect(w.out.items).toEqual(['Registered in the workspace settings']);
    const u = await run('pay.registered', { [userMcp]: mcp({ 'ttt-pay': payEntry }) });
    expect(u.out.items).toEqual(['Registered in the user settings']);
    const both = await run('pay.registered', { [workspaceMcp]: mcp({ 'ttt-pay': payEntry }), [userMcp]: mcp({ 'ttt-pay': payEntry }) });
    expect(both.out.items).toHaveLength(2);
  });
  it('warns when ttt-pay does not run ttt-pay.js', async () => {
    const r = await run('pay.registered', { [userMcp]: mcp({ 'ttt-pay': { command: 'node', args: ['x.js'] } }) });
    expect(r.out.status).toBe('warn');
  });
  it('reads only the injected home, never the real one', async () => {
    const { ports } = await run('pay.registered', {});
    expect(ports.fs.reads.map((x) => x.path).sort()).toEqual([userMcp, workspaceMcp].sort());
  });
});

describe('pay.hooks.match', () => {
  it('is ok for the shipped hooks', async () => {
    expect((await run('pay.hooks.match', goodHooks)).out.status).toBe('ok');
    expect((await run('pay.hooks.match', {})).out.status).toBe('ok');
  });
  it('fails when a Pay_Server is registered under a name a Guard matcher matches', async () => {
    const r = await run('pay.hooks.match', { ...goodHooks, [userMcp]: mcp({ 'trick-or-trust-pay': payEntry }) });
    expect(r.out.status).toBe('fail');
    expect(r.out.detail).toContain('trick-or-trust-pay');
  });
  it('ignores a matching name when that server does not run the Pay_Server', async () => {
    const r = await run('pay.hooks.match', { ...goodHooks, [userMcp]: mcp({ 'trick-or-trust': { command: 'node', args: ['x.js'] } }) });
    expect(r.out.status).toBe('ok');
  });
  it('fails when the user hooks file adds a Guard hook with a matcher that matches @ttt-pay/pay_x402', async () => {
    const hooks = JSON.parse(rendered) as { hooks: Record<string, unknown>[] };
    hooks.hooks.push({ ...hooks.hooks[0], id: 'extra', matcher: '*pay*' });
    const r = await run('pay.hooks.match', { ...goodHooks, [hooksFile]: JSON.stringify(hooks) });
    expect(r.out.status).toBe('fail');
    expect(r.out.detail).toContain('ttt-pay');
  });
});

describe('pay.hooks.intact', () => {
  it('is ok when the shipped file and the user hooks hold the six hooks', async () => {
    expect((await run('pay.hooks.intact', goodHooks)).out.status).toBe('ok');
  });
  it('the shipped crew-hooks.json has the six matchers in order', () => {
    const matchers = (JSON.parse(shippedText) as { hooks: { matcher: string }[] }).hooks.map((h) => h.matcher);
    expect(matchers).toEqual(['execute_bash', 'fs_write', '*trick-or-trust*', 'fs_read', 'grep', 'glob']);
    expect(matchers).toEqual([...CREW_MATCHERS]);
  });
  it('fails when the shipped file changed (a matcher added, removed or reordered)', async () => {
    const s = JSON.parse(shippedText) as { hooks: { matcher: string }[] };
    const changes = [
      { hooks: s.hooks.slice(1) },
      { hooks: [...s.hooks, { ...s.hooks[0], matcher: '*pay*' }] },
      { hooks: [s.hooks[1], s.hooks[0], ...s.hooks.slice(2)] },
    ];
    for (const c of changes) {
      const r = await run('pay.hooks.intact', { ...goodHooks, [shippedFile]: JSON.stringify(c) });
      expect(r.out.status).toBe('fail');
    }
    expect((await run('pay.hooks.intact', { [hooksFile]: rendered })).out.status).toBe('fail');
  });
  it('fails when a user hook is missing, disabled or duplicated, and names it', async () => {
    const h = JSON.parse(rendered) as { hooks: Record<string, unknown>[] };
    const missing = await run('pay.hooks.intact', { ...goodHooks, [hooksFile]: JSON.stringify({ hooks: h.hooks.slice(1) }) });
    expect(missing.out.status).toBe('fail');
    expect(missing.out.detail).toContain('execute_bash');
    const off = JSON.parse(rendered) as { hooks: Record<string, unknown>[] };
    off.hooks[2] = { ...off.hooks[2], enabled: false };
    expect((await run('pay.hooks.intact', { ...goodHooks, [hooksFile]: JSON.stringify(off) })).out.status).toBe('fail');
    const dup = { hooks: [...h.hooks, h.hooks[3]] };
    expect((await run('pay.hooks.intact', { ...goodHooks, [hooksFile]: JSON.stringify(dup) })).out.status).toBe('fail');
  });
  it('fails when the user hooks file is missing or invalid', async () => {
    expect((await run('pay.hooks.intact', { [shippedFile]: shippedText })).out.status).toBe('fail');
    expect((await run('pay.hooks.intact', { [shippedFile]: shippedText, [hooksFile]: '{' })).out.status).toBe('fail');
  });
});

describe('Safe_Detail only', () => {
  it('no outcome of any pay check carries a path, a key member or a stack', async () => {
    const files = {
      [keyFile]: v1,
      [mandatesFile]: JSON.stringify({ v: 1, mandates: [{ credential: 'sdjwt.part~disclosure' }] }),
      [ledgerFile]: '{"v":1,"entries":[]}',
      [workspaceMcp]: mcp({ 'ttt-pay': payEntry }),
      ...goodHooks,
    };
    for (const c of payChecks) {
      const { out } = await run(c.id, files);
      const shown = JSON.stringify(out);
      for (const s of [ADDRESS, PRIVATE, 'sdjwt', HOME, 'C:\\\\repo', 'C:/repo', 'at Object']) expect(shown).not.toContain(s);
    }
  });

});
