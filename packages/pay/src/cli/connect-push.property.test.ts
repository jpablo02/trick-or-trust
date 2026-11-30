// Feature: wallet-push, Property 8: No secret leaves in output
// Validates: Requirements 3.7, 8.1 (agent side: connect never prints the Push_Secret, the push pairing code,
// the VAPID private key or a Push_Subscription, whatever the push offer does).
import { generateVapidKeys } from '@trick-or-trust/guard';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { makePushCredentials, runPushConnect, type PushCredentials, type PushOfferBehaviour } from '../testing/connect-push-world.js';

let creds: PushCredentials;
beforeAll(async () => {
  creds = await makePushCredentials();
});

const b64url = (length: number) => fc.stringMatching(new RegExp(`^[A-Za-z0-9_-]{${length}}$`));

const subscription = fc.record({
  endpoint: fc.stringMatching(/^[A-Za-z0-9_-]{24,60}$/).map((t) => `https://push.example/${t}`),
  keys: fc.record({ p256dh: b64url(87), auth: b64url(22) }),
});

type Scenario =
  | { readonly kind: 'success'; readonly sub: { endpoint: string; keys: { p256dh: string; auth: string } } }
  | { readonly kind: 'other'; readonly behaviour: PushOfferBehaviour };

const scenarios: fc.Arbitrary<Scenario> = fc.oneof(
  subscription.map<Scenario>((sub) => ({ kind: 'success', sub })),
  fc.constantFrom<Scenario>(
    { kind: 'other', behaviour: { kind: 'refuse' } },
    { kind: 'other', behaviour: { kind: 'never' } },
    { kind: 'other', behaviour: { kind: 'box', plaintext: 'none' } },
    { kind: 'other', behaviour: { kind: 'raw', credential: 'garbage!' } },
    { kind: 'other', behaviour: { kind: 'wrong-secret', plaintext: 'none' } },
  ),
  subscription.map<Scenario>((sub) => ({
    kind: 'other',
    behaviour: { kind: 'box', plaintext: JSON.stringify({ ...sub, endpoint: sub.endpoint.replace('https:', 'http:') }) },
  })),
);

describe('Feature: wallet-push, Property 8: No secret leaves in output', () => {
  it('prints no Push_Secret, push pairing code, VAPID private key or subscription', async () => {
    await fc.assert(
      fc.asyncProperty(scenarios, async (s) => {
        const vapid = generateVapidKeys();
        const push: PushOfferBehaviour = s.kind === 'success' ? { kind: 'box', plaintext: JSON.stringify(s.sub) } : s.behaviour;
        const r = await runPushConnect(creds, { push, vapid });
        expect(r.code).toBe(0);

        // The Connect_Payload line is the one place the Push_Secret travels (to the QR code). It is removed before checking.
        const payloadLine = r.stdout.split('\n').find((l) => l.startsWith('trickortrust://connect?')) as string;
        const output = `${r.stdout.replace(payloadLine, '')}\n${r.stderr}`;
        const secrets: string[] = [vapid.privateKey];
        const pushCode = r.posts[2]?.pairingCode;
        if (pushCode !== undefined) secrets.push(pushCode);
        const secret = r.payload?.pushSecret;
        if (secret !== undefined) {
          const raw = Buffer.from(secret, 'base64url');
          secrets.push(secret, raw.toString('hex'), raw.toString('base64'), encodeURIComponent(raw.toString('base64')));
        }
        if (s.kind === 'success') secrets.push(s.sub.endpoint, s.sub.keys.p256dh, s.sub.keys.auth);
        if (s.kind === 'other' && s.behaviour.kind === 'box' && s.behaviour.plaintext !== 'none') {
          const parsed = JSON.parse(s.behaviour.plaintext) as { endpoint: string; keys: { p256dh: string; auth: string } };
          secrets.push(parsed.endpoint, parsed.keys.p256dh, parsed.keys.auth);
        }
        for (const value of secrets) expect(output.includes(value), `output leaks ${value.slice(0, 6)}...`).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});
