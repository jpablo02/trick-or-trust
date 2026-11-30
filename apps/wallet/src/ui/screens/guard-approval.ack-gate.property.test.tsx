import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jwkToDid } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import { REDACTED_MARKER, SHORTENED_MARKER } from '@trick-or-trust/guard/wire';
import { AppProvider, type AppServices } from '../../app-context.js';
import { loadWalletConfig } from '../../config.js';
import { MemoryKeyStore } from '../../store/memory-store.js';
import { createWebAuthnDouble, deterministicPrf } from '../../testing/webauthn-double.js';
import { createUnlockGate } from '../../unlock/gate.js';
import { GrantLedger } from '../../unlock/grant-ledger.js';
import { canApprove } from '../approval-gate.js';
import { clearIncomingChallenges } from '../challenge-inbox.js';
import { guardApproval, labels } from '../messages.js';
import { GuardApproval } from './GuardApproval.js';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
}));

const T0 = 1_000_000;
const ID = 'A'.repeat(43);

async function newAgentDid(): Promise<string> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

function makeServices(): AppServices {
  const store = new MemoryKeyStore();
  const port = createWebAuthnDouble({
    origin: window.location.origin,
    rpId: window.location.hostname,
    prfOutput: deterministicPrf('guard-approval-ack-gate'),
  });
  const clock = (): number => T0;
  const ledger = new GrantLedger();
  const gate = createUnlockGate({ port, store, ledger, clock, origin: window.location.origin });
  return {
    store,
    ledger,
    gate,
    port,
    clock,
    fetch: (async () => new Response(null, { status: 202 })) as unknown as typeof fetch,
    config: loadWalletConfig({}),
    refreshHosts: async () => {},
  };
}

/** Builds a plain-text purpose that carries exactly the requested inspection flags. */
function purposeFor(f: { shortened: boolean; hiddenFound: boolean; redactedFound: boolean }): string {
  return `run tool${f.shortened ? SHORTENED_MARKER : ''}${f.hiddenFound ? '\u200B' : ''}${f.redactedFound ? REDACTED_MARKER : ''} end`;
}

beforeEach(() => {
  window.location.hash = '';
});
afterEach(() => {
  cleanup();
  clearIncomingChallenges();
  window.location.hash = '';
});

describe('Feature: wallet-video-design, Property 3: The acknowledgement gate is preserved under the restyle', () => {
  // Feature: wallet-video-design, Property 3: The acknowledgement gate is preserved under the restyle
  // **Validates: Requirements 6.9**
  it('Approve is disabled exactly as the existing gate rule says, for any flags and acknowledged state', async () => {
    const services = makeServices();
    const audience = await newAgentDid();
    let n = 0;
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean(), async (shortened, hiddenFound, redactedFound, acknowledged) => {
        cleanup();
        const inspection = { shortened, hiddenFound, redactedFound };
        render(
          <AppProvider services={services}>
            <GuardApproval
              key={`p3-${n}`}
              challenge={{ nonce: `p3-${n++}`, audience, purpose: purposeFor(inspection), expiresAt: T0 + 90_000 }}
              relay={{ origin: 'https://relay.test', id: ID }}
            />
          </AppProvider>,
        );
        const approve = (await screen.findByRole('button', { name: labels.approve })) as HTMLButtonElement;
        const flagged = shortened || hiddenFound || redactedFound;
        const box = screen.queryByRole('checkbox', { name: guardApproval.ackLabel }) as HTMLInputElement | null;
        expect(box !== null).toBe(flagged);
        if (box !== null) {
          expect(box.checked).toBe(false);
          if (acknowledged) fireEvent.click(box);
          expect(box.checked).toBe(acknowledged);
        }
        const expected = !canApprove({ inspection, acknowledged, audienceKnown: true, expired: false, decided: false, busy: false });
        expect(approve.disabled).toBe(expected);
        // The rule itself: a flagged request is blocked until the box is ticked.
        expect(approve.disabled).toBe(flagged && !acknowledged);
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
