// Feature: guard, Property 39: A binding is stored only when it is verified and the owner is pinned or confirmed
// Also covers 20.13 and 20.14: every non-`y` answer, EOF and non-interactive runs store nothing.
// **Validates: Requirements 16.5, 16.6, 16.7, 16.8, 16.9, 16.10, 16.11, 16.12, 16.13, 16.14, 20.13, 20.14**
import { issueBinding } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { beforeAll, describe, it } from 'vitest';
import { AGENT_KEY_FILE, BINDING_FILE } from '../keystore.js';
import { agentKey, attackerKey, createFakeTty, createTestWorld, ownerKey, type NetStep } from '../testing/index.js';
import { runBind } from './bind.js';

const STORE = '/home/tester/.trick-or-trust/agent';
const RELAY = 'https://relay.example';
const OFFER_ID = 'o'.repeat(43);
const DAY = 86_400_000;

type Issuer = 'owner' | 'other';
type CredKind = 'valid' | 'wrongSubject' | 'expired' | 'garbage';
type PinKind = 'none' | 'owner' | 'other' | 'malformed';
type Answer = 'y' | 'Y' | 'n' | 'N' | 'yes' | '' | 'x' | 'eof' | 'timeout';

interface Scenario {
  issuer: Issuer;
  cred: CredKind;
  pin: PinKind;
  interactive: boolean;
  answer: Answer;
}

const arbScenario: fc.Arbitrary<Scenario> = fc.record({
  issuer: fc.constantFrom<Issuer>('owner', 'other'),
  cred: fc.constantFrom<CredKind>('valid', 'valid', 'wrongSubject', 'expired', 'garbage'),
  pin: fc.constantFrom<PinKind>('none', 'none', 'owner', 'other', 'malformed'),
  interactive: fc.boolean(),
  answer: fc.constantFrom<Answer>('y', 'Y', 'n', 'N', 'yes', '', 'x', 'eof', 'timeout'),
});

let owner: Awaited<ReturnType<typeof ownerKey>>;
let agent: Awaited<ReturnType<typeof agentKey>>;
let other: Awaited<ReturnType<typeof attackerKey>>;

beforeAll(async () => {
  owner = await ownerKey();
  agent = await agentKey();
  other = await attackerKey();
});

async function makeCredential(now: number, s: Scenario): Promise<string> {
  if (s.cred === 'garbage') return 'not-a-credential';
  const issuer = s.issuer === 'owner' ? owner : other;
  const subject = s.cred === 'wrongSubject' ? (s.issuer === 'owner' ? other.did : owner.did) : agent.did;
  // An expired credential is issued 40 days ago and ended 10 days ago.
  const issuedAt = s.cred === 'expired' ? now - 40 * DAY : now;
  const expiresAt = s.cred === 'expired' ? now - 10 * DAY : now + 30 * DAY;
  const r = await issueBinding({ ownerKey: issuer.signer, agentDid: subject, expiresAt }, { clock: () => issuedAt });
  if (!r.ok) throw new Error(`issue failed: ${r.reason}`);
  return r.value.credential;
}

function expectedStored(s: Scenario): boolean {
  if (s.pin === 'malformed') return false;
  if (s.cred !== 'valid') return false;
  const issuerPin: PinKind = s.issuer;
  if (s.pin !== 'none') return s.pin === issuerPin;
  return s.interactive && (s.answer === 'y' || s.answer === 'Y');
}

describe('Property 39: a binding is stored only when verified and the owner is pinned or confirmed', () => {
  it('stores and exits 0 if and only if the oracle says so; nothing else is ever stored', async () => {
    await fc.assert(
      fc.asyncProperty(arbScenario, async (s) => {
        const world = createTestWorld();
        world.fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);
        const credential = await makeCredential(world.clock.now(), s);
        const poll: NetStep[] = [{ status: 204 }, { status: 200, body: JSON.stringify({ credential }) }];
        world.net.script(`${RELAY}/v1/bindings/`, poll, 'GET');
        world.net.script(`${RELAY}/v1/bindings`, { status: 201, body: JSON.stringify({ id: OFFER_ID }) }, 'POST');
        const lines = s.answer === 'timeout' ? [] : s.answer === 'eof' ? [undefined] : [s.answer];
        const tty = createFakeTty({ interactive: s.interactive, lines });
        const pin =
          s.pin === 'none' ? undefined : s.pin === 'owner' ? owner.did : s.pin === 'other' ? other.did : 'did:web:example.com';

        const code = await runBind({ ...world.deps, tty }, { relayOrigin: RELAY, storeDir: STORE, owner: pin });

        const stored = world.fs.read(`${STORE}/${BINDING_FILE}`);
        const expected = expectedStored(s);
        if (expected) {
          if (code !== 0 || stored === undefined) return false;
          return (JSON.parse(stored) as { credential: string }).credential === credential;
        }
        if (code === 0 || stored !== undefined) return false;
        if (s.pin === 'malformed') {
          // A malformed --owner posts no offer and renders no QR code.
          return world.net.requests.length === 0 && tty.written.length === 0;
        }
        return true;
      }),
      { numRuns: 200 },
    );
  }, 30_000);
});
