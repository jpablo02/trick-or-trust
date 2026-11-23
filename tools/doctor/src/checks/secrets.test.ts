import { describe, expect, it } from 'vitest';
import { makeCtx } from '../testing/checks.js';
import { fakeGithubSecretAssignment, fakePrivateJwkText, fakeTelegramToken } from '../testing/secrets.js';
import { secretsScan } from './secrets.js';

describe('secrets.scan', () => {
  it('no git gives WARN with the fixed message (6.7)', async () => {
    const r = await secretsScan.run(makeCtx({ git: {} }).ctx);
    expect(r.status).toBe('warn');
    expect(r.detail).toBe('git is not available or this is not a git work tree');
    expect(r.fix).toBeDefined();
  });

  it('a clean tree is OK', async () => {
    const { ctx } = makeCtx({
      files: { 'C:\\repo/a.txt': 'hello' },
      git: { files: ['a.txt'] },
    });
    const r = await secretsScan.run(ctx);
    expect(r.status).toBe('ok');
    expect(r.items).toBeUndefined();
  });

  it('findings (including .env.example) print path and kind only (6.4, 6.5)', async () => {
    const token = fakeTelegramToken(5);
    const assignment = fakeGithubSecretAssignment(5);
    const jwk = fakePrivateJwkText(5);
    const { ctx } = makeCtx({
      files: {
        'C:\\repo/apps/relay/.env.example': `TTT_TELEGRAM_BOT_TOKEN=${token}`,
        'C:\\repo/notes.md': assignment,
        'C:\\repo/keys.txt': jwk,
        'C:\\repo/clean.txt': 'nothing here',
      },
      git: { files: ['apps/relay/.env.example', 'notes.md', 'keys.txt', 'clean.txt'] },
    });
    const r = await secretsScan.run(ctx);
    expect(r.status).toBe('warn');
    expect(r.items).toEqual([
      'apps/relay/.env.example: telegram-bot-token',
      'notes.md: github-client-secret',
      'keys.txt: p256-private-jwk',
    ]);
    const printed = [r.detail, r.fix, ...(r.items ?? [])].join('\n');
    for (const secret of [token, assignment.split('=')[1] ?? '', jwk]) {
      expect(printed).not.toContain(secret);
    }
  });

  it('test files are not scanned (6.8) and oversize or non-text files are skipped (6.6)', async () => {
    const token = fakeTelegramToken(6);
    const { ctx, ports } = makeCtx({
      files: {
        'C:\\repo/a.test.ts': token,
        'C:\\repo/a.property.test.ts': token,
        'C:\\repo/big.txt': { kind: 'too_large' },
        'C:\\repo/bin.dat': { kind: 'not_utf8' },
      },
      git: { files: ['a.test.ts', 'a.property.test.ts', 'big.txt', 'bin.dat'] },
    });
    const r = await secretsScan.run(ctx);
    expect(r.status).toBe('ok');
    expect(ports.fs.reads.map((x) => x.path)).not.toContain('C:\\repo/a.test.ts');
  });
});
