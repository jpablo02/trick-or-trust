import { describe, expect, it } from 'vitest';
import {
  DEFAULT_POLICY,
  MAX_POLICY_BYTES,
  loadPolicy,
  parsePolicy,
  serializePolicy,
  type PolicyFs,
} from './index.js';

function memFs(files: Record<string, string>, opts: { failRead?: boolean } = {}): PolicyFs {
  return {
    exists: async (p) => p in files,
    stat: async (p) => (p in files ? { size: Buffer.byteLength(files[p]!), mtimeMs: 0, mode: 0o600 } : undefined),
    readFile: async (p) => {
      if (opts.failRead || !(p in files)) throw new Error('boom');
      return files[p]!;
    },
  };
}

const noEnv = () => undefined;
const custom = { ...DEFAULT_POLICY, readOnlyTools: ['onlyThis'] };

describe('DEFAULT_POLICY', () => {
  it('has exactly the documented read-only tools', () => {
    expect(DEFAULT_POLICY.readOnlyTools).toEqual([
      'readFile', 'readCode', 'grepSearch', 'fileSearch', 'listDirectory',
      'getDiagnostics', 'fs_read', 'grep', 'glob',
    ]);
  });
  it('is valid and round-trips', () => {
    const r = parsePolicy(serializePolicy(DEFAULT_POLICY));
    expect(r.ok).toBe(true);
    if (r.ok) expect(serializePolicy(r.value)).toBe(serializePolicy(DEFAULT_POLICY));
  });
});

describe('parsePolicy', () => {
  it('rejects malformed JSON', () => {
    const r = parsePolicy('{nope');
    expect(r).toMatchObject({ ok: false, error: { code: 'policy_invalid', category: 'malformed_json' } });
  });
  it('rejects wrong version, unknown keys and bad lists', () => {
    for (const bad of [
      { ...DEFAULT_POLICY, version: 2 },
      { ...DEFAULT_POLICY, extra: 1 },
      { ...DEFAULT_POLICY, readOnlyTools: 'readFile' },
      { ...DEFAULT_POLICY, shellTools: [''] },
      [],
      null,
    ]) {
      expect(parsePolicy(JSON.stringify(bad))).toMatchObject({ ok: false, error: { category: 'schema' } });
    }
  });
  it('rejects a tool name in two lists with different classes', () => {
    const bad = { ...DEFAULT_POLICY, sensitiveTools: ['readFile'] };
    expect(parsePolicy(JSON.stringify(bad))).toMatchObject({
      ok: false,
      error: { category: 'conflicting_classes' },
    });
  });
  it('allows repeating a name within one list', () => {
    const r = parsePolicy(JSON.stringify({ ...DEFAULT_POLICY, readOnlyTools: ['a', 'a'] }));
    expect(r.ok && r.value.readOnlyTools).toEqual(['a']);
  });
});

describe('serializePolicy', () => {
  it('is canonical: fixed key order and sorted arrays', () => {
    const shuffled = { ...DEFAULT_POLICY, readOnlyTools: ['b', 'a'] };
    const text = serializePolicy(shuffled);
    expect(Object.keys(JSON.parse(text))[0]).toBe('version');
    expect(JSON.parse(text).readOnlyTools).toEqual(['a', 'b']);
  });
});

describe('loadPolicy', () => {
  it('uses the default when no path is given', async () => {
    const r = await loadPolicy({ env: noEnv, fs: memFs({}) });
    expect(r).toEqual({ ok: true, value: DEFAULT_POLICY });
  });
  it('uses the default when the file is missing', async () => {
    const r = await loadPolicy({ policyArg: '/p.json', env: noEnv, fs: memFs({}) });
    expect(r).toEqual({ ok: true, value: DEFAULT_POLICY });
  });
  it('reads the path from the environment variable', async () => {
    const fs = memFs({ '/env.json': serializePolicy(custom) });
    const r = await loadPolicy({ env: (n) => (n === 'TTT_GUARD_POLICY' ? '/env.json' : undefined), fs });
    expect(r.ok && r.value.readOnlyTools).toEqual(['onlyThis']);
  });
  it('--policy beats the environment variable', async () => {
    const fs = memFs({ '/arg.json': serializePolicy(custom), '/env.json': serializePolicy(DEFAULT_POLICY) });
    const r = await loadPolicy({ policyArg: '/arg.json', env: () => '/env.json', fs });
    expect(r.ok && r.value.readOnlyTools).toEqual(['onlyThis']);
  });
  it('accepts a file of exactly 1 MB and rejects one byte more', async () => {
    const base = serializePolicy(custom);
    const pad = (n: number) => base + ' '.repeat(n - Buffer.byteLength(base));
    const ok = await loadPolicy({ policyArg: '/p', env: noEnv, fs: memFs({ '/p': pad(MAX_POLICY_BYTES) }) });
    expect(ok.ok).toBe(true);
    const big = await loadPolicy({ policyArg: '/p', env: noEnv, fs: memFs({ '/p': pad(MAX_POLICY_BYTES + 1) }) });
    expect(big).toMatchObject({ ok: false, error: { code: 'policy_invalid', category: 'too_large' } });
  });
  it('denies when the file is unreadable', async () => {
    const r = await loadPolicy({ policyArg: '/p', env: noEnv, fs: memFs({ '/p': '{}' }, { failRead: true }) });
    expect(r).toMatchObject({ ok: false, error: { category: 'unreadable' } });
  });
  it('denies malformed and invalid files', async () => {
    const a = await loadPolicy({ policyArg: '/p', env: noEnv, fs: memFs({ '/p': 'x' }) });
    const b = await loadPolicy({ policyArg: '/p', env: noEnv, fs: memFs({ '/p': '{}' }) });
    expect(a).toMatchObject({ ok: false, error: { code: 'policy_invalid' } });
    expect(b).toMatchObject({ ok: false, error: { code: 'policy_invalid' } });
  });
});
