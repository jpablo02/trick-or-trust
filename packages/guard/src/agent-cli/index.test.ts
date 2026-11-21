import { describe, expect, it } from 'vitest';
import { AGENT_KEY_FILE } from '../keystore.js';
import { createFakeTty, createTestWorld } from '../testing/index.js';
import { runAgentCli, parseBindFlags, type AgentCliRunDeps } from './index.js';
import { CLI_MESSAGES, HELP_TEXT, INIT_MESSAGES, STATUS_MESSAGES, bindMessages } from './messages.js';

const STORE = '/tmp/ttt-store';
const BANNED = /demon|devil|satan|possess|\bpact\b|summon|\bspell|witchcraft|ritual|curse/i;

function setup(env: Record<string, string> = {}) {
  const world = createTestWorld({ proc: { env: { TTT_AGENT_STORE: STORE, ...env } } });
  const tty = createFakeTty();
  const deps: AgentCliRunDeps = { ...world.deps, tty };
  return { world, tty, deps };
}

describe('runAgentCli', () => {
  it('prints help for --help and no arguments, and calls the step "binding"', async () => {
    for (const argv of [[], ['--help'], ['-h']]) {
      const { tty, deps } = setup();
      expect(await runAgentCli(deps, argv)).toBe(0);
      const text = tty.written.join('');
      expect(text).toBe(HELP_TEXT);
      expect(text).toMatch(/binding/i);
      expect(text).not.toMatch(/pair(ing)? ritual/i);
    }
  });

  it('rejects an unknown command with exit 1 and nothing on stdout', async () => {
    const { tty, deps } = setup();
    expect(await runAgentCli(deps, ['dance'])).toBe(1);
    expect(tty.written).toEqual([]);
    expect(tty.errors.join('')).toContain('unknown command "dance"');
  });

  it('dispatches init then status using TTT_AGENT_STORE', async () => {
    const { world, tty, deps } = setup();
    expect(await runAgentCli(deps, ['init'])).toBe(0);
    expect(world.fs.read(`${STORE}/${AGENT_KEY_FILE}`)).toBeDefined();
    expect(await runAgentCli(deps, ['status'])).toBe(0);
    const out = tty.written.join('');
    expect(out).toContain('Agent_Did: did:jwk:');
    expect(out).toContain('No binding exists yet');
  });

  it('status without a key exits 1', async () => {
    const { deps } = setup();
    expect(await runAgentCli(deps, ['status'])).toBe(1);
  });

  it('rejects extra arguments for init and status', async () => {
    const { deps } = setup();
    expect(await runAgentCli(deps, ['init', 'x'])).toBe(1);
    expect(await runAgentCli(deps, ['status', 'x'])).toBe(1);
  });

  it('bind without a relay flag or TTT_RELAY_ORIGIN fails before any network call', async () => {
    const { world, tty, deps } = setup();
    expect(await runAgentCli(deps, ['bind'])).toBe(1);
    expect(tty.errors.join('')).toContain(CLI_MESSAGES.relayMissing);
    expect(world.net.requests).toEqual([]);
  });

  it('bind uses TTT_RELAY_ORIGIN as the default and validates --owner before the network', async () => {
    const { world, tty, deps } = setup({ TTT_RELAY_ORIGIN: 'https://relay.example' });
    expect(await runAgentCli(deps, ['init'])).toBe(0);
    expect(await runAgentCli(deps, ['bind', '--owner', 'not-a-did'])).toBe(1);
    expect(tty.errors.join('')).toContain(bindMessages.ownerInvalid);
    expect(world.net.requests).toEqual([]);
  });

  it('bind rejects an invalid relay origin from the flag', async () => {
    const { tty, deps } = setup({ TTT_RELAY_ORIGIN: 'https://relay.example' });
    expect(await runAgentCli(deps, ['bind', '--relay=ftp://x'])).toBe(1);
    expect(tty.errors.join('')).toContain(bindMessages.relayInvalid);
  });

  it('bind rejects unknown options', async () => {
    const { deps } = setup({ TTT_RELAY_ORIGIN: 'https://relay.example' });
    expect(await runAgentCli(deps, ['bind', '--store', 'x'])).toBe(1);
  });
});

describe('parseBindFlags', () => {
  it('accepts spaced and equals forms', () => {
    expect(parseBindFlags(['--relay', 'https://r', '--owner=did:jwk:x'])).toEqual({
      ok: true,
      flags: { relay: 'https://r', owner: 'did:jwk:x' },
    });
  });
  it('rejects a flag with a missing value and stray arguments', () => {
    expect(parseBindFlags(['--relay']).ok).toBe(false);
    expect(parseBindFlags(['--owner=']).ok).toBe(false);
    expect(parseBindFlags(['foo']).ok).toBe(false);
  });
});

describe('message catalog', () => {
  it('has English templates of at most 120 characters with no banned words', () => {
    const sample = (v: unknown): string[] =>
      typeof v === 'function' ? [(v as (s: string) => string)('')] : [String(v)];
    const all = [CLI_MESSAGES, INIT_MESSAGES, STATUS_MESSAGES, bindMessages].flatMap((c) =>
      Object.values(c).flatMap(sample),
    );
    for (const text of all) {
      expect(text.replace(/\{\w+\}/g, '').length).toBeLessThanOrEqual(120);
      expect(text).not.toMatch(BANNED);
    }
    for (const line of HELP_TEXT.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(120);
      expect(line).not.toMatch(BANNED);
    }
  });
});
