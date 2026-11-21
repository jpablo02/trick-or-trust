import { jwkToDid } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { AGENT_KEY_FILE } from '../keystore.js';
import {
  createFakeProcess,
  createFakeTty,
  createMemoryFs,
  createVirtualClock,
} from '../testing/index.js';
import { runInit, type AgentCliDeps } from './init.js';

const STORE = '/home/tester/.trick-or-trust/agent';
const KEY_PATH = `${STORE}/${AGENT_KEY_FILE}`;

function world() {
  let tick = 1_000;
  // Every filesystem write gets a new timestamp, so an unexpected rewrite changes mtimeMs.
  const fs = createMemoryFs({ now: () => (tick += 1) });
  const tty = createFakeTty();
  const deps: AgentCliDeps = {
    fs,
    tty,
    clock: createVirtualClock(1_700_000_000_000, false),
    proc: createFakeProcess({ env: {} }),
  };
  return { fs, tty, deps };
}

const didIn = (text: string): string => /did:jwk:[A-Za-z0-9_-]+/.exec(text)?.[0] ?? '';

const invalidContent = fc.oneof(
  fc.string({ maxLength: 200 }).filter((s) => {
    try {
      const parsed = JSON.parse(s) as { v?: unknown; privateJwk?: unknown };
      return !(parsed?.v === 1 && typeof parsed.privateJwk === 'object');
    } catch {
      return true;
    }
  }),
  fc.constantFrom(
    '',
    '{}',
    '[]',
    'null',
    '{"v":2}',
    '{"v":1}',
    '{"v":1,"privateJwk":{}}',
    '{"v":1,"privateJwk":{"kty":"EC","crv":"P-256"}}',
  ),
);

describe('init key creation (property)', () => {
  // Feature: guard, Property 40
  // **Validates: Requirements 15.5, 15.6, 15.10**
  it('is idempotent: same DID, same bytes and mtime, DID matches stored public key', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 5 }), async (runs) => {
        const { fs, tty, deps } = world();
        expect(await runInit(deps)).toBe(0);
        const bytes = fs.read(KEY_PATH);
        const stat = await fs.stat(KEY_PATH);
        const writes = fs.calls['writeFileAtomic'];
        const firstDid = didIn(tty.written[0] ?? '');
        expect(firstDid).not.toBe('');

        const stored = JSON.parse(bytes as string) as { privateJwk: { d: string } & Record<string, string> };
        const { d: _d, ...pub } = stored.privateJwk;
        const derived = jwkToDid(pub);
        expect(derived.ok && derived.value).toBe(firstDid);

        for (let i = 1; i < runs; i++) {
          expect(await runInit(deps)).toBe(0);
          expect(didIn(tty.written[i] ?? '')).toBe(firstDid);
          expect(fs.read(KEY_PATH)).toBe(bytes);
          expect(await fs.stat(KEY_PATH)).toEqual(stat);
          expect(fs.calls['writeFileAtomic']).toBe(writes);
        }
      }),
      { numRuns: 100 },
    );
  }, 60_000);

  // Feature: guard, Property 40
  // **Validates: Requirements 15.5, 15.6, 15.10**
  it('leaves any invalid existing key file unchanged and exits non-zero', async () => {
    await fc.assert(
      fc.asyncProperty(invalidContent, async (content) => {
        const { fs, deps } = world();
        fs.seedFile(KEY_PATH, content, 0o600);
        const stat = await fs.stat(KEY_PATH);
        expect(await runInit(deps)).toBe(1);
        expect(fs.read(KEY_PATH)).toBe(content);
        expect(await fs.stat(KEY_PATH)).toEqual(stat);
        expect(fs.calls['writeFileAtomic'] ?? 0).toBe(0);
      }),
      { numRuns: 100 },
    );
  });
});
