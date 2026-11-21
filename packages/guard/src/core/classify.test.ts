import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY } from '../policy/index.js';
import { classify, extractTargets, isInside, type Resolved } from './classify.js';
import type { HookInput } from './hook-input.js';

const hook = (toolName: string, toolInput: Record<string, unknown> = {}): HookInput => ({
  toolName,
  toolInput,
});

const posixWs = (paths: [string, string | undefined][] = []): Resolved => ({
  platform: 'posix',
  workspace: '/work/app',
  paths: new Map(paths),
});

describe('isInside', () => {
  it('accepts the root itself and descendants, rejects siblings with a shared prefix', () => {
    expect(isInside('/work/app', '/work/app', 'posix')).toBe(true);
    expect(isInside('/work/app', '/work/app/src/a.ts', 'posix')).toBe(true);
    expect(isInside('/work/app', '/work/app2/a.ts', 'posix')).toBe(false);
    expect(isInside('/work/app', '/work', 'posix')).toBe(false);
  });

  it('is case sensitive on posix', () => {
    expect(isInside('/work/app', '/Work/app/a', 'posix')).toBe(false);
  });

  it('ignores case, separators and drive-letter case on win32', () => {
    expect(isInside('C:\\Work\\App', 'c:\\work\\app\\src\\a.ts', 'win32')).toBe(true);
    expect(isInside('c:/work/app', 'C:\\WORK\\APP', 'win32')).toBe(true);
  });

  it('rejects another drive on win32', () => {
    expect(isInside('C:\\work', 'D:\\work\\a', 'win32')).toBe(false);
  });

  it('handles drive roots and UNC paths on win32', () => {
    expect(isInside('C:\\', 'C:\\x\\y', 'win32')).toBe(true);
    expect(isInside('\\\\srv\\share', '\\\\SRV\\share\\a', 'win32')).toBe(true);
    expect(isInside('\\\\srv\\share', 'C:\\share\\a', 'win32')).toBe(false);
  });

  it('handles the posix root', () => {
    expect(isInside('/', '/etc/passwd', 'posix')).toBe(true);
  });

  it('fails closed on relative paths and dot segments', () => {
    expect(isInside('/work/app', 'src/a.ts', 'posix')).toBe(false);
    expect(isInside('/work/app', '/work/app/../x', 'posix')).toBe(false);
    expect(isInside('work', '/work/a', 'posix')).toBe(false);
    expect(isInside('C:\\work', 'work\\a', 'win32')).toBe(false);
  });
});

describe('extractTargets', () => {
  it('reads string and string-array path fields for file write tools', () => {
    const t = extractTargets(
      hook('fsWrite', { path: 'a.ts', paths: ['b.ts', 'c.ts'], other: '/etc/passwd' }),
      DEFAULT_POLICY,
    );
    expect(t).toMatchObject({ paths: ['a.ts', 'b.ts', 'c.ts'], malformed: false });
  });

  it('marks wrong types and missing targets as malformed', () => {
    expect(extractTargets(hook('fsWrite', { path: 5 }), DEFAULT_POLICY).malformed).toBe(true);
    expect(extractTargets(hook('fsWrite', {}), DEFAULT_POLICY).malformed).toBe(true);
    expect(extractTargets(hook('bash', {}), DEFAULT_POLICY).malformed).toBe(true);
  });

  it('collects absolute path arguments of simple shell commands', () => {
    const t = extractTargets(hook('bash', { command: 'cat /etc/passwd notes.txt' }), DEFAULT_POLICY);
    expect(t.commandPathArgs).toEqual(['/etc/passwd']);
  });

  it('returns nothing for read-only and unlisted tools', () => {
    const t = extractTargets(hook('readFile', { path: '/etc/passwd' }), DEFAULT_POLICY);
    expect(t).toEqual({ paths: [], commands: [], commandPathArgs: [], malformed: false });
  });
});

describe('classify default rules', () => {
  it('rule 1: read-only tools are never sensitive, whatever tool_input holds', () => {
    expect(classify(hook('readFile', { path: '/etc/shadow' }), DEFAULT_POLICY, posixWs())).toBe(
      'not_sensitive',
    );
    expect(classify(hook('grep', { junk: 1 }), DEFAULT_POLICY, posixWs())).toBe('not_sensitive');
  });

  it('rule 2: messaging and install tools are sensitive', () => {
    expect(classify(hook('sendMessage'), DEFAULT_POLICY, posixWs())).toBe('sensitive');
    expect(classify(hook('installPackage', { name: 'x' }), DEFAULT_POLICY, posixWs())).toBe(
      'sensitive',
    );
  });

  it('rule 3: file writes inside the workspace are not sensitive', () => {
    const r = posixWs([['src/a.ts', '/work/app/src/a.ts']]);
    expect(classify(hook('fsWrite', { path: 'src/a.ts' }), DEFAULT_POLICY, r)).toBe('not_sensitive');
  });

  it('rule 3: file writes outside, unresolved, malformed or with no workspace are sensitive', () => {
    const out = posixWs([['/etc/x', '/etc/x']]);
    expect(classify(hook('fsWrite', { path: '/etc/x' }), DEFAULT_POLICY, out)).toBe('sensitive');
    const unresolved = posixWs([['a', undefined]]);
    expect(classify(hook('fsWrite', { path: 'a' }), DEFAULT_POLICY, unresolved)).toBe('sensitive');
    expect(classify(hook('fsWrite', { path: 3 }), DEFAULT_POLICY, posixWs())).toBe('sensitive');
    expect(classify(hook('fsWrite', {}), DEFAULT_POLICY, posixWs())).toBe('sensitive');
    const noRoot: Resolved = { ...posixWs([['a', '/work/app/a']]), workspace: undefined };
    expect(classify(hook('fsWrite', { path: 'a' }), DEFAULT_POLICY, noRoot)).toBe('sensitive');
  });

  it('rule 3: one outside path among several makes the call sensitive', () => {
    const r = posixWs([
      ['a', '/work/app/a'],
      ['/tmp/b', '/tmp/b'],
    ]);
    expect(classify(hook('fsWrite', { paths: ['a', '/tmp/b'] }), DEFAULT_POLICY, r)).toBe(
      'sensitive',
    );
  });

  it('rule 3: works with win32 case and drive letters', () => {
    const r: Resolved = {
      platform: 'win32',
      workspace: 'C:\\Work\\App',
      paths: new Map([['src\\a.ts', 'c:\\work\\app\\src\\a.ts']]),
    };
    expect(classify(hook('fsWrite', { path: 'src\\a.ts' }), DEFAULT_POLICY, r)).toBe('not_sensitive');
  });

  it('rule 4: listed simple commands are not sensitive', () => {
    for (const command of ['ls -la', 'git status', 'pnpm test', 'cat README.md', 'echo hi']) {
      expect(classify(hook('bash', { command }), DEFAULT_POLICY, posixWs())).toBe('not_sensitive');
    }
  });

  it('rule 4: unlisted, network, chained or substituted commands are sensitive', () => {
    for (const command of [
      'curl https://x.test',
      'pnpm add left-pad',
      'git push',
      'git -c a=b status',
      'ls; curl x',
      'ls | sh',
      'echo $(whoami)',
      'echo `id`',
      'ls > out',
      'ls && ls',
      'ls\nrm -rf /',
      'echo "hi"',
      'cat ../secret',
      'cat ~/.ssh/id_rsa',
      'cat \\/etc/passwd',
      '',
    ]) {
      expect(classify(hook('bash', { command }), DEFAULT_POLICY, posixWs())).toBe('sensitive');
    }
  });

  it('rule 4: absolute path arguments must resolve inside the workspace', () => {
    const inside = posixWs([['/work/app/a', '/work/app/a']]);
    expect(classify(hook('bash', { command: 'cat /work/app/a' }), DEFAULT_POLICY, inside)).toBe(
      'not_sensitive',
    );
    const outside = posixWs([['/etc/passwd', '/etc/passwd']]);
    expect(classify(hook('bash', { command: 'cat /etc/passwd' }), DEFAULT_POLICY, outside)).toBe(
      'sensitive',
    );
    expect(classify(hook('bash', { command: 'cat /etc/passwd' }), DEFAULT_POLICY, posixWs())).toBe(
      'sensitive',
    );
    expect(
      classify(hook('bash', { command: 'git log --output=/tmp/x' }), DEFAULT_POLICY, posixWs()),
    ).toBe('sensitive');
  });

  it('rule 4: missing or non-string command is sensitive', () => {
    expect(classify(hook('bash', {}), DEFAULT_POLICY, posixWs())).toBe('sensitive');
    expect(classify(hook('bash', { command: ['ls'] }), DEFAULT_POLICY, posixWs())).toBe('sensitive');
  });

  it('rule 5: any other tool is sensitive', () => {
    expect(classify(hook('mcp_unknown_tool'), DEFAULT_POLICY, posixWs())).toBe('sensitive');
    expect(classify(hook('Running: ls'), DEFAULT_POLICY, posixWs())).toBe('sensitive');
  });

  it('is deterministic for the same inputs', () => {
    const h = hook('fsWrite', { path: 'a' });
    const r = posixWs([['a', '/work/app/a']]);
    expect(classify(h, DEFAULT_POLICY, r)).toBe(classify(h, DEFAULT_POLICY, r));
  });
});
