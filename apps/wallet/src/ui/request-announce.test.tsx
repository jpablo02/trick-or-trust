import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../app-context.js';
import { makeUiRig } from '../testing/ui-rig.js';
import { clearIncomingChallenges, listIncomingChallenges } from './challenge-inbox.js';
import { registerPushedRequest, REQUEST_MESSAGE, useRequestAnnouncements } from './request-announce.js';

const RELAY = 'https://relay.example';
const ID = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
const LINK = `https://wallet.example/#/approve?relay=${encodeURIComponent(RELAY)}&id=${ID}`;
const NONCE = 'n-announced';

const NOW = Date.parse('2026-12-03T12:00:00.000Z');

function challengeJson(expiresAt = NOW + 600_000): Record<string, unknown> {
  return { challenge: { nonce: NONCE, audience: 'Clinic', purpose: 'Visit the clinic', expiresAt } };
}

/** A fake Relay. It answers the challenge with `body` and status 200, or with the given status. */
function relayFetch(body: unknown = challengeJson(), status = 200): { fetch: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fn = async (input: string | URL | Request): Promise<Response> => {
    calls.push(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetch: fn as unknown as typeof fetch, calls };
}

function setup(fetchFn: typeof fetch) {
  const rig = makeUiRig(false, 'announce');
  rig.services.fetch = fetchFn;
  rig.services.clock = () => NOW;
  return rig;
}

beforeEach(() => {
  clearIncomingChallenges();
});

afterEach(() => {
  cleanup();
  clearIncomingChallenges();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('registerPushedRequest', () => {
  it('fetches the challenge from the Relay, records it as pending and lists it once', async () => {
    const relay = relayFetch();
    const rig = setup(relay.fetch);

    expect(await registerPushedRequest(LINK, rig.services)).toBe('listed');

    expect(relay.calls).toEqual([`${RELAY}/v1/challenges/${ID}`]);
    const listed = listIncomingChallenges();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.challenge.nonce).toBe(NONCE);
    expect(listed[0]?.relay).toEqual({ origin: RELAY, id: ID });
    expect((await rig.store.getChallenge(NONCE))?.state).toBe('pending');
  });

  it('registers one request when the same link arrives twice', async () => {
    const rig = setup(relayFetch().fetch);

    await registerPushedRequest(LINK, rig.services);
    await registerPushedRequest(LINK, rig.services);

    expect(listIncomingChallenges()).toHaveLength(1);
  });

  it('skips a link that is not an approval link, without asking the Relay', async () => {
    const relay = relayFetch();
    const rig = setup(relay.fetch);

    expect(await registerPushedRequest('https://wallet.example/#/home', rig.services)).toBe('skipped');
    expect(await registerPushedRequest(undefined, rig.services)).toBe('skipped');
    expect(relay.calls).toHaveLength(0);
    expect(listIncomingChallenges()).toHaveLength(0);
  });

  it('skips a request the Relay does not have', async () => {
    const rig = setup(relayFetch({ error: 'not_found' }, 404).fetch);

    expect(await registerPushedRequest(LINK, rig.services)).toBe('skipped');
    expect(listIncomingChallenges()).toHaveLength(0);
  });

  it('skips an expired request, and lists nothing', async () => {
    const rig = setup(relayFetch(challengeJson(NOW - 1)).fetch);

    expect(await registerPushedRequest(LINK, rig.services)).toBe('skipped');
    expect(listIncomingChallenges()).toHaveLength(0);
  });

  it('skips a request that is already decided in the store', async () => {
    const rig = setup(relayFetch().fetch);
    await rig.store.putChallenge({
      nonce: NONCE,
      audience: 'Clinic',
      purpose: 'Visit the clinic',
      expiresAt: NOW + 600_000,
      state: 'approved',
    });

    expect(await registerPushedRequest(LINK, rig.services)).toBe('skipped');
    expect(listIncomingChallenges()).toHaveLength(0);
  });
});

describe('useRequestAnnouncements', () => {
  /** A stand-in for navigator.serviceWorker: an event target that the test can post messages to. */
  function fakeContainer(): EventTarget {
    const target = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { value: target, configurable: true });
    return target;
  }

  function Probe({ services }: { services: AppServices }): null {
    useRequestAnnouncements(services);
    return null;
  }

  it('registers one request for each message the service worker posts, and lists it once', async () => {
    const container = fakeContainer();
    const relay = relayFetch();
    const rig = setup(relay.fetch);
    render(<Probe services={rig.services} />);

    const message = new MessageEvent('message', { data: { type: REQUEST_MESSAGE, url: LINK } });
    container.dispatchEvent(message);
    container.dispatchEvent(new MessageEvent('message', { data: { type: REQUEST_MESSAGE, url: LINK } }));

    await vi.waitFor(() => expect(listIncomingChallenges()).toHaveLength(1));
    expect(listIncomingChallenges()[0]?.challenge.nonce).toBe(NONCE);
  });

  it('ignores messages of another type or without a URL', async () => {
    const container = fakeContainer();
    const relay = relayFetch();
    const rig = setup(relay.fetch);
    render(<Probe services={rig.services} />);

    container.dispatchEvent(new MessageEvent('message', { data: { type: 'something-else', url: LINK } }));
    container.dispatchEvent(new MessageEvent('message', { data: { type: REQUEST_MESSAGE } }));
    container.dispatchEvent(new MessageEvent('message', { data: 'text' }));

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(relay.calls).toHaveLength(0);
    expect(listIncomingChallenges()).toHaveLength(0);
  });

  it('stops listening when the screen goes away', async () => {
    const container = fakeContainer();
    const relay = relayFetch();
    const rig = setup(relay.fetch);
    const { unmount } = render(<Probe services={rig.services} />);
    unmount();

    container.dispatchEvent(new MessageEvent('message', { data: { type: REQUEST_MESSAGE, url: LINK } }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(relay.calls).toHaveLength(0);
  });

  it('does nothing where the browser has no service worker', () => {
    const rig = setup(relayFetch().fetch);
    expect(() => render(<Probe services={rig.services} />)).not.toThrow();
  });
});
