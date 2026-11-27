import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as fc from 'fast-check';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jwkToDid } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import { buildApprovalLink } from '@trick-or-trust/guard/wire';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { runSetup } from '../../flows/setup.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import { createWebAuthnDouble, deterministicPrf, type WebAuthnDouble } from '../../testing/webauthn-double.js';
import { createUnlockGate } from '../../unlock/gate.js';
import { GrantLedger } from '../../unlock/grant-ledger.js';
import { canApprove, canDeny, needsAcknowledgement } from '../approval-gate.js';
import { clearIncomingChallenges } from '../challenge-inbox.js';
import { guardApproval, guardUi, labels } from '../messages.js';
import { Approve, secondsLeft } from './Approve.js';
import { GuardApproval } from './GuardApproval.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

// Pure checks and light screen checks run 100 times. The screen-level property that signs and posts
// (Property 19) runs 30 times: each run mounts the screen, fetches, unlocks and signs with the passkey
// double, so 100 runs would take minutes under jsdom.
const RUNS = 100;
const RUNS_FLOW = 30;
const ID = 'A'.repeat(43);
const RELAY = 'https://relay.test';
const T0 = 1_000_000;

/** Under jsdom, TextEncoder bytes fail the global instanceof check. Re-wrapping keeps the check strict. */
function realmSafe(inner: WebAuthnDouble): WebAuthnDouble {
  const wrap = (b: Uint8Array): Uint8Array => new Uint8Array(b);
  const originalGet = inner.get.bind(inner);
  inner.get = async (opts) => {
    const r = await originalGet(opts);
    return { ...r, credentialId: wrap(r.credentialId), clientDataJSON: wrap(r.clientDataJSON), authenticatorData: wrap(r.authenticatorData) };
  };
  return inner;
}

async function newAgentDid(): Promise<string> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

/** What the stubbed Relay answers to the next POST: an HTTP status or a network failure. */
type PostAnswer = number | 'throw';

interface Rig {
  services: AppServices;
  audience: string;
  /** Moves the Wallet clock forward. */
  advance: (ms: number) => void;
  reset: () => void;
  /** Challenge served by the stubbed GET. */
  served: { nonce: string; purpose: string; ttlMs: number };
  answer: { value: PostAnswer };
  /** Runs inside the POST before it answers. */
  onPost: { fn?: () => void };
  posts: RequestInit[];
}

async function makeRig(): Promise<Rig> {
  const store = new MemoryKeyStore();
  const double = realmSafe(
    createWebAuthnDouble({
      origin: window.location.origin,
      rpId: window.location.hostname,
      prfOutput: deterministicPrf('guard-approval-property'),
    }),
  );
  let offset = 0;
  const clock = (): number => T0 + offset;
  const ledger = new GrantLedger();
  const gate = createUnlockGate({ port: double, store, ledger, clock, origin: window.location.origin });
  const audience = await newAgentDid();
  const served = { nonce: 'n-0', purpose: 'Book a visit', ttlMs: 90_000 };
  const answer: { value: PostAnswer } = { value: 202 };
  const onPost: { fn?: () => void } = {};
  const posts: RequestInit[] = [];
  const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(init);
      onPost.fn?.();
      if (answer.value === 'throw') throw new Error('down');
      return new Response(null, { status: answer.value });
    }
    return new Response(
      JSON.stringify({
        challenge: { nonce: served.nonce, audience, purpose: served.purpose, expiresAt: clock() + served.ttlMs },
      }),
      { status: 200 },
    );
  });
  const services: AppServices = {
    store,
    ledger,
    gate,
    port: double,
    clock,
    fetch: fetchFn as unknown as typeof fetch,
    config: loadWalletConfig({}),
    refreshHosts: async () => {},
  };
  const setup = await runSetup({ port: double, store, clock, origin: window.location.origin, rpId: window.location.hostname });
  expect(setup).toMatchObject({ ok: true });
  return {
    services,
    audience,
    advance: (ms) => (offset += ms),
    reset: () => {
      offset = 0;
      delete onPost.fn;
      answer.value = 202;
      posts.length = 0;
    },
    served,
    answer,
    onPost,
    posts,
  };
}

// Independent oracles (written differently from the implementation under test).
const hasCf = (s: string): boolean => /\p{Cf}/u.test(s);
const hasEscapeText = (s: string): boolean => /<U\+[0-9A-F]{4,6}>/.test(s);
const isFlagged = (s: string): boolean => s.includes(' \u2026 ') || hasCf(s) || hasEscapeText(s);

const arbPiece = fc.array(fc.constantFrom('a', 'B', '1', ' ', '\u00e9', '\u2603', '<', '>', ':', '\u2026', 'U', '+'), { maxLength: 30 }).map((a) => a.join(''));
const arbPlain = arbPiece.filter((s) => s.length >= 1 && !isFlagged(s));
const INJECTIONS = [' \u2026 ', '\u200B', '\u202E', '\uFEFF', '\u2066', '<U+202E>', '<U+0041>'] as const;
const arbFlagged = fc
  .tuple(arbPiece, fc.constantFrom(...INJECTIONS), arbPiece)
  .map(([a, inj, b]) => `${a}${inj}${b}`)
  .filter((s) => isFlagged(s));
const arbAnyPurpose = fc.oneof(arbPlain, arbFlagged);

const approveBtn = (): HTMLButtonElement => screen.getByRole('button', { name: labels.approve }) as HTMLButtonElement;
const denyBtn = (): HTMLButtonElement => screen.getByRole('button', { name: labels.deny }) as HTMLButtonElement;
const ackBox = (): HTMLInputElement => screen.getByRole('checkbox', { name: guardApproval.ackLabel }) as HTMLInputElement;

function shown(rig: Rig, nonce: string, purpose: string, expiresAt: number): ReactElement {
  return (
    <AppProvider services={rig.services}>
      <GuardApproval
        key={nonce}
        challenge={{ nonce, audience: rig.audience, purpose, expiresAt }}
        relay={{ origin: RELAY, id: ID }}
      />
    </AppProvider>
  );
}

beforeEach(() => {
  window.location.hash = '';
});
afterEach(() => {
  cleanup();
  clearIncomingChallenges();
  window.location.hash = '';
});

describe('Feature: wallet-approval-flow-ux, Property 12: Approve is gated on the acknowledgement for a flagged purpose', () => {
  // Feature: wallet-approval-flow-ux, Property 12: Approve is gated on the acknowledgement for a flagged purpose
  // **Validates: Requirements 7.10, 7.11, 7.13, 7.15, 15.9**
  it('Approve is disabled exactly when the box is unticked, and Deny is always enabled', async () => {
    const rig = await makeRig();
    let n = 0;
    await fc.assert(
      fc.asyncProperty(arbFlagged, fc.integer({ min: 0, max: 5 }), async (purpose, toggles) => {
        cleanup();
        render(shown(rig, `p12-${n++}`, purpose, T0 + 90_000));
        await screen.findByRole('button', { name: labels.approve });
        expect(ackBox().checked).toBe(false);
        expect(approveBtn().hasAttribute('disabled')).toBe(true);
        expect(denyBtn().disabled).toBe(false);
        for (let i = 0; i < toggles; i++) {
          fireEvent.click(ackBox());
          const ticked = ackBox().checked;
          expect(ticked).toBe((i + 1) % 2 === 1);
          expect(approveBtn().hasAttribute('disabled')).toBe(!ticked);
          expect(denyBtn().disabled).toBe(false);
        }
      }),
      { numRuns: RUNS },
    );
  }, 120_000);

  // Feature: wallet-approval-flow-ux, Property 12: Approve is gated on the acknowledgement for a flagged purpose
  // **Validates: Requirements 7.10, 7.13, 7.15**
  it('canApprove is true iff audience known, not expired, not decided, not busy and the box is ticked', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (shortened, hiddenFound, acknowledged, audienceKnown, expired, decided, busy) => {
          const g = { inspection: { shortened, hiddenFound, redactedFound: false }, acknowledged, audienceKnown, expired, decided, busy };
          const flagged = shortened || hiddenFound;
          expect(needsAcknowledgement(g.inspection)).toBe(flagged);
          expect(canApprove(g)).toBe(audienceKnown && !expired && !decided && !busy && (!flagged || acknowledged));
          expect(canDeny(g)).toBe(!expired && !decided && !busy);
        },
      ),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: wallet-approval-flow-ux, Property 13: A plain purpose has no checkbox', () => {
  // Feature: wallet-approval-flow-ux, Property 13: A plain purpose has no checkbox
  // **Validates: Requirements 7.12**
  it('shows no checkbox and Approve is enabled without it', async () => {
    const rig = await makeRig();
    let n = 0;
    await fc.assert(
      fc.asyncProperty(arbPlain, async (purpose) => {
        cleanup();
        render(shown(rig, `p13-${n++}`, purpose, T0 + 90_000));
        await screen.findByRole('button', { name: labels.approve });
        expect(screen.queryByRole('checkbox')).toBeNull();
        expect(approveBtn().disabled).toBe(false);
        expect(denyBtn().disabled).toBe(false);
      }),
      { numRuns: RUNS },
    );
  }, 120_000);
});

describe('Feature: wallet-approval-flow-ux, Property 14: Each Challenge starts unticked', () => {
  // Feature: wallet-approval-flow-ux, Property 14: Each Challenge starts unticked
  // **Validates: Requirements 7.14**
  it('the box is unticked whenever a different Challenge is shown', async () => {
    const rig = await makeRig();
    let n = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ purpose: arbAnyPurpose, tick: fc.boolean() }), { minLength: 2, maxLength: 5 }),
        async (steps) => {
          cleanup();
          const tag = n++;
          const first = steps[0]!;
          const view = render(shown(rig, `p14-${tag}-0`, first.purpose, T0 + 90_000));
          for (let i = 0; i < steps.length; i++) {
            const step = steps[i]!;
            if (i > 0) view.rerender(shown(rig, `p14-${tag}-${i}`, step.purpose, T0 + 90_000));
            // Approve renders only after the async audience fingerprint resolves; Deny renders at once.
            await screen.findByRole('button', { name: labels.approve });
            // A different Challenge always starts unticked, whatever the box held before.
            const boxes = screen.queryAllByRole('checkbox') as HTMLInputElement[];
            for (const b of boxes) expect(b.checked).toBe(false);
            if (isFlagged(step.purpose)) {
              expect(boxes).toHaveLength(1);
              expect(approveBtn().hasAttribute('disabled')).toBe(true);
              if (step.tick) {
                fireEvent.click(ackBox());
                expect(ackBox().checked).toBe(true);
              }
            }
          }
        },
      ),
      { numRuns: RUNS },
    );
  }, 120_000);
});

describe('Feature: wallet-approval-flow-ux, Property 15: Warnings match the inspection, and no hidden character is rendered', () => {
  // Feature: wallet-approval-flow-ux, Property 15: Warnings match the inspection, and no hidden character is rendered
  // **Validates: Requirements 6.9, 6.10, 7.5, 7.6, 7.7**
  it('warnings appear iff the oracle says so and the Purpose text has no Cf character', async () => {
    const rig = await makeRig();
    let n = 0;
    await fc.assert(
      fc.asyncProperty(arbAnyPurpose, async (purpose) => {
        cleanup();
        render(shown(rig, `p15-${n++}`, purpose, T0 + 90_000));
        const text = (await screen.findByTestId('approve-purpose')).textContent ?? '';
        expect(hasCf(text)).toBe(false);
        expect(screen.queryByTestId('approve-warn-long') !== null).toBe(purpose.includes(' \u2026 '));
        expect(screen.queryByTestId('approve-warn-hidden') !== null).toBe(hasCf(purpose) || hasEscapeText(purpose));
        if (screen.queryByTestId('approve-warn-long')) {
          expect(screen.getByTestId('approve-warn-long').textContent).toBe(guardApproval.warnLong);
        }
        if (screen.queryByTestId('approve-warn-hidden')) {
          expect(screen.getByTestId('approve-warn-hidden').textContent).toBe(guardApproval.warnHidden);
        }
        // Nothing else in the page carries a hidden character either.
        expect(hasCf(document.body.textContent ?? '')).toBe(false);
      }),
      { numRuns: RUNS },
    );
  }, 120_000);
});

describe('Feature: wallet-approval-flow-ux, Property 16: An expired Challenge is never decidable', () => {
  // Feature: wallet-approval-flow-ux, Property 16: An expired Challenge is never decidable
  // **Validates: Requirements 4.6, 4.11, 4.12, 16.10**
  it('shows the expiry message and neither Approve nor Deny when now >= expiresAt', async () => {
    const rig = await makeRig();
    let n = 0;
    await fc.assert(
      fc.asyncProperty(arbAnyPurpose, fc.integer({ min: 0, max: 900_000 }), async (purpose, lateness) => {
        cleanup();
        render(shown(rig, `p16-${n++}`, purpose, T0 - lateness));
        expect((await screen.findByTestId('approve-final')).textContent).toBe(guardUi.expired);
        expect(screen.queryByRole('button', { name: labels.approve })).toBeNull();
        expect(screen.queryByRole('button', { name: labels.deny })).toBeNull();
        expect(screen.queryByRole('checkbox')).toBeNull();
      }),
      { numRuns: RUNS },
    );
  }, 120_000);

  // Feature: wallet-approval-flow-ux, Property 16: An expired Challenge is never decidable
  // **Validates: Requirements 4.6, 16.10**
  it('secondsLeft is never negative and never increases as now increases', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        (expiresAt, now, delta) => {
          const a = secondsLeft(expiresAt, now);
          const b = secondsLeft(expiresAt, now + delta);
          expect(a).toBeGreaterThanOrEqual(0);
          expect(b).toBeGreaterThanOrEqual(0);
          expect(b).toBeLessThanOrEqual(a);
          if (now >= expiresAt) expect(a).toBe(0);
        },
      ),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: wallet-approval-flow-ux, Property 19: Retry is gated by failure kind and expiry', () => {
  // Feature: wallet-approval-flow-ux, Property 19: Retry is gated by failure kind and expiry
  // **Validates: Requirements 1.9, 2.4, 16.15, 16.21**
  it('Retry is shown iff the post fails with a 5xx or network error before expiry; 404 shows not found', async () => {
    const rig = await makeRig();
    const arbAnswer: fc.Arbitrary<PostAnswer> = fc.oneof(
      { arbitrary: fc.constant<PostAnswer>('throw'), weight: 2 },
      { arbitrary: fc.integer({ min: 500, max: 599 }), weight: 4 },
      { arbitrary: fc.constantFrom(404, 400, 401, 403, 409, 413, 429), weight: 4 },
      { arbitrary: fc.integer({ min: 200, max: 499 }).filter((s) => s !== 202), weight: 2 },
    );
    let n = 0;
    await fc.assert(
      fc.asyncProperty(arbAnswer, fc.boolean(), async (answer, expireDuringPost) => {
        cleanup();
        clearIncomingChallenges();
        rig.reset();
        rig.served.nonce = `p19-${n++}`;
        rig.served.purpose = 'Book a visit';
        rig.served.ttlMs = 30_000;
        rig.answer.value = answer;
        if (expireDuringPost) rig.onPost.fn = () => rig.advance(31_000);
        window.location.hash = new URL(buildApprovalLink('https://wallet.test/', { relay: RELAY, id: ID })).hash;
        render(
          <AppProvider services={rig.services}>
            <Approve />
          </AppProvider>,
        );
        const approve = await screen.findByRole('button', { name: labels.approve });
        await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(approve);

        const transient = answer === 'throw' || (answer >= 500 && answer <= 599);
        const retryable = transient && !expireDuringPost;
        if (retryable) {
          await screen.findByTestId('relay-delivery');
          expect(screen.queryByRole('button', { name: labels.retry })).not.toBeNull();
          expect(screen.queryByTestId('approve-final')).toBeNull();
        } else {
          const final = await screen.findByTestId('approve-final');
          expect(screen.queryByRole('button', { name: labels.retry })).toBeNull();
          expect(rig.posts).toHaveLength(1);
          if (answer === 404) expect(final.textContent).toBe(guardUi.notFound);
          else if (transient) expect(final.textContent).toBe(guardUi.expired);
          else expect(final.textContent).toBe(guardUi.approvalNotDelivered);
        }
      }),
      { numRuns: RUNS_FLOW },
    );
  }, 300_000);
});
