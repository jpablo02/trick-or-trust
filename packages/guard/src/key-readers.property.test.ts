// Property 3: every key reader reads a protected key, and tells a missing key from an undecryptable one.
// **Validates: Requirements 2.4, 2.5, 2.6, 2.9**
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { bindMessages } from './agent-cli/bind-messages.js';
import { runBind } from './agent-cli/bind.js';
import { runInit, type AgentCliDeps } from './agent-cli/init.js';
import { INIT_MESSAGES, STATUS_MESSAGES, fill } from './agent-cli/init-messages.js';
import { runProtect } from './agent-cli/protect.js';
import { runStatus } from './agent-cli/status.js';
import { loadBinding } from './binding.js';
import { printKeyFileV2 } from './core/key-file.js';
import { AGENT_KEY_FILE, joinPath, readAgentIdentity } from './keystore.js';
import {
  attackerKey,
  agentKey,
  createFakeDpapi,
  createFakeProcess,
  createFakeRunner,
  createFakeTty,
  createTestWorld,
  ownerKey,
  type TestKey,
} from './testing/index.js';

const STORE = 'C:\\s';
const RELAY = 'https://relay.example';
const INIT_INSTRUCTION = 'Run "ttt-agent init"';

type Mode = 'ok' | 'missing' | 'failing' | 'otherKey';
type Reader = 'keystore' | 'bind' | 'status' | 'binding' | 'init' | 'protect';

/** Every non-test file that reads the key file, as found by the caller audit. A new reader must be added here and below. */
const AUDITED_FILES = [
  'agent-cli/bind.ts',
  'agent-cli/init.ts',
  'agent-cli/status.ts',
  'binding.ts',
  'keystore.ts',
] as const;

let keys: TestKey[];
beforeAll(async () => {
  keys = await Promise.all([agentKey(), attackerKey(), ownerKey()]);
});

async function v2Text(dpapi: ReturnType<typeof createFakeDpapi>, did: TestKey, protectedKey: TestKey): Promise<string> {
  const blob = await dpapi.protect(Buffer.from(JSON.stringify(protectedKey.privateJwk), 'utf8').toString('base64'));
  if (!blob.ok) throw new Error('fake protect failed');
  return printKeyFileV2({ v: 2, protection: 'dpapi', did: did.did, publicJwk: did.publicJwk, blob: blob.value });
}

async function setup(mode: Mode, key: TestKey, other: TestKey) {
  const world = createTestWorld({ fs: { platform: 'win32' } });
  const dpapi = createFakeDpapi();
  if (mode !== 'missing') {
    // `otherKey`: the file names `key` but the blob holds a different key.
    world.fs.seedFile(`${STORE}\\${AGENT_KEY_FILE}`, await v2Text(dpapi, key, mode === 'otherKey' ? other : key), 0o600);
  }
  if (mode === 'failing') dpapi.failWith('dpapi_failed');
  const tty = createFakeTty();
  const cli: AgentCliDeps = {
    fs: world.fs,
    tty,
    runner: createFakeRunner(() => ({ code: 0, stdout: '', timedOut: false })),
    clock: world.clock,
    proc: createFakeProcess({ env: { SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\tester', TTT_AGENT_STORE: STORE } }),
  };
  return { world, dpapi, tty, cli };
}

/** What each reader must show for a mode. `reads` means the key was read and the command went on. */
async function observe(reader: Reader, mode: Mode, key: TestKey, other: TestKey) {
  const { world, dpapi, tty, cli } = await setup(mode, key, other);
  const reads = mode === 'ok';
  switch (reader) {
    case 'keystore': {
      const r = await readAgentIdentity(world.fs, STORE, dpapi);
      if (reads) expect(r).toEqual({ ok: true, value: { agentDid: key.did, publicJwk: key.publicJwk } });
      else expect(r).toEqual({ ok: false, reason: mode === 'missing' ? 'missing' : 'undecryptable' });
      expect(JSON.stringify(r)).not.toContain(key.privateJwk.d);
      return;
    }
    case 'bind': {
      world.net.script(`${RELAY}/v1/bindings`, { status: 500, body: '{}' }, 'POST');
      const code = await runBind({ ...world.deps, tty }, { relayOrigin: RELAY, storeDir: STORE, dpapi });
      const errors = tty.errors.join('');
      expect(code).toBe(1);
      if (reads) {
        expect(errors).toContain(bindMessages.offerFailed); // the key was read and bind went on to post the offer
        expect(world.net.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
      } else {
        expect(errors).toContain(mode === 'missing' ? bindMessages.keyMissing : bindMessages.keyUndecryptable);
        expect(errors.includes(INIT_INSTRUCTION)).toBe(mode === 'missing');
        expect(world.net.requests).toHaveLength(0);
      }
      return;
    }
    case 'status': {
      // The doctor reads the key through this same `runStatus`.
      const code = await runStatus(cli, { dpapi, store: STORE });
      const errors = tty.errors.join('');
      if (reads) {
        expect(code).toBe(0);
        expect(tty.written.join('')).toContain(key.did);
      } else {
        expect(code).toBe(1);
        const path = joinPath(world.fs, STORE, AGENT_KEY_FILE);
        expect(errors).toContain(fill(mode === 'missing' ? STATUS_MESSAGES.noKey : STATUS_MESSAGES.keyUndecryptable, { path }));
        expect(errors.includes(INIT_INSTRUCTION)).toBe(mode === 'missing');
      }
      return;
    }
    case 'binding': {
      const r = await loadBinding({ clock: world.clock, fs: world.fs, agentStore: STORE, dpapi });
      // Past the key read, the missing binding file is the next failure.
      expect(r).toEqual({ ok: false, code: reads ? 'binding_missing' : 'key_store_unreadable' });
      return;
    }
    case 'init': {
      // `init` never decrypts: an existing v2 file is reported as it is and left untouched.
      if (mode === 'missing') return;
      const before = world.fs.read(`${STORE}\\${AGENT_KEY_FILE}`);
      expect(await runInit(cli, { dpapi, store: STORE })).toBe(0);
      expect(tty.written.join('')).toContain(fill(INIT_MESSAGES.existing, { did: key.did }));
      expect(world.fs.read(`${STORE}\\${AGENT_KEY_FILE}`)).toBe(before);
      return;
    }
    case 'protect': {
      // `protect` does not decrypt a v2 file either; a missing file is reported without suggesting anything else.
      const code = await runProtect(cli, { dpapi, store: STORE });
      if (mode === 'missing') {
        expect(code).toBe(1);
        expect(tty.errors.join('')).toContain(STORE);
      } else {
        expect(code).toBe(0);
        expect(tty.written.join('')).toContain(key.did);
      }
    }
  }
}

const READERS: readonly Reader[] = ['keystore', 'bind', 'status', 'binding', 'init', 'protect'];

describe('Property 3: key readers', () => {
  it.each(READERS)('%s: reads a protected key, and tells missing from undecryptable', async (reader) => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Mode>('ok', 'missing', 'failing', 'otherKey'),
        fc.nat(2),
        fc.nat(2),
        async (mode, a, b) => {
          const key = keys[a] as TestKey;
          const other = keys[(a + 1 + (b % 2)) % 3] as TestKey;
          await observe(reader, mode, key, other);
        },
      ),
      { numRuns: 12 },
    );
  }, 60_000);

  it('the audited reader list matches every non-test source file that reads the key file', () => {
    const root = join(__dirname);
    const found: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== 'testing') walk(path);
        } else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && /\b(readAgentIdentity|readKeyFile)\s*\(/.test(readFileSync(path, 'utf8'))) {
          found.push(path.slice(root.length + 1).replaceAll('\\', '/'));
        }
      }
    };
    walk(root);
    expect(found.sort()).toEqual([...AUDITED_FILES].sort());
  });
});
