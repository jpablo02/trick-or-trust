import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../app-context.js';
import { makeUiRig } from '../testing/ui-rig.js';
import { clearIncomingChallenges, listIncomingChallenges } from './challenge-inbox.js';
import { ACK_MESSAGE, REQUEST_MESSAGE, useRequestAnnouncements } from './request-announce.js';

// The Wallet acknowledges a request to the service worker once it has listed it. Without that acknowledgement the
// worker shows the system notification after 2 seconds, so an acknowledgement that is sent too early or never is a
// missed alert.

const RELAY = 'https://relay.example';
const ID = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
const LINK = `https://wallet.example/#/approve?relay=${encodeURIComponent(RELAY)}&id=${ID}`;
const NOW = Date.parse('2026-12-03T12:00:00.000Z');

function relayFetch(status = 200): typeof fetch {
  const body = { challenge: { nonce: 'n-ack', audience: 'Clinic', purpose: 'Visit', expiresAt: NOW + 600_000 } };
  return (async () =>
    new Response(JSON.stringify(status === 200 ? body : { error: 'x' }), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;
}

function setup(fetchFn: typeof fetch) {
  const rig = makeUiRig(false, 'request-ack');
  rig.services.fetch = fetchFn;
  rig.services.clock = () => NOW;
  return rig;
}

/** A message event as the browser delivers it from a worker: `source` names the worker that sent it. */
function messageEvent(data: unknown, source: unknown): Event {
  const event = new Event('message');
  Object.defineProperty(event, 'data', { value: data });
  Object.defineProperty(event, 'source', { value: source });
  return event;
}

/** A stand-in for navigator.serviceWorker, and a worker that records what it is sent. */
function installContainer(): EventTarget {
  const target = new EventTarget();
  Object.defineProperty(navigator, 'serviceWorker', { value: target, configurable: true });
  return target;
}

function Probe({ services }: { services: AppServices }): null {
  useRequestAnnouncements(services);
  return null;
}

beforeEach(() => {
  clearIncomingChallenges();
});

afterEach(() => {
  cleanup();
  clearIncomingChallenges();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('useRequestAnnouncements: the acknowledgement to the worker', () => {
  it('acknowledges the request with its id once it is listed', async () => {
    const container = installContainer();
    const rig = setup(relayFetch());
    render(<Probe services={rig.services} />);
    const worker = { postMessage: vi.fn() };

    container.dispatchEvent(messageEvent({ type: REQUEST_MESSAGE, url: LINK, id: 'req-1' }, worker));

    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledTimes(1));
    expect(worker.postMessage).toHaveBeenCalledWith({ type: ACK_MESSAGE, id: 'req-1' });
  });

  it('acknowledges only after the request is listed, so the list already shows it when the worker hears back', async () => {
    const container = installContainer();
    const rig = setup(relayFetch());
    render(<Probe services={rig.services} />);
    let listedAtAck = -1;
    const worker = {
      postMessage: vi.fn(() => {
        listedAtAck = listIncomingChallenges().length;
      }),
    };

    container.dispatchEvent(messageEvent({ type: REQUEST_MESSAGE, url: LINK, id: 'req-2' }, worker));

    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledTimes(1));
    expect(listedAtAck).toBe(1);
  });

  it('does not acknowledge a request that was not listed, so the worker still shows the notification', async () => {
    const container = installContainer();
    const rig = setup(relayFetch(404));
    render(<Probe services={rig.services} />);
    const worker = { postMessage: vi.fn() };

    container.dispatchEvent(messageEvent({ type: REQUEST_MESSAGE, url: LINK, id: 'req-3' }, worker));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(listIncomingChallenges()).toHaveLength(0);
  });

  it('sends no acknowledgement for a message without an id', async () => {
    const container = installContainer();
    const rig = setup(relayFetch());
    render(<Probe services={rig.services} />);
    const worker = { postMessage: vi.fn() };

    container.dispatchEvent(messageEvent({ type: REQUEST_MESSAGE, url: LINK }, worker));
    await vi.waitFor(() => expect(listIncomingChallenges()).toHaveLength(1));

    expect(worker.postMessage).not.toHaveBeenCalled();
  });

  it('falls back to the controlling worker when the message has no source', async () => {
    const container = installContainer();
    const controller = { postMessage: vi.fn() };
    Object.defineProperty(container, 'controller', { value: controller, configurable: true });
    const rig = setup(relayFetch());
    render(<Probe services={rig.services} />);

    container.dispatchEvent(messageEvent({ type: REQUEST_MESSAGE, url: LINK, id: 'req-4' }, null));

    await vi.waitFor(() => expect(controller.postMessage).toHaveBeenCalledWith({ type: ACK_MESSAGE, id: 'req-4' }));
  });

  it('does not throw when there is no way to answer, and the request is still listed', async () => {
    const container = installContainer();
    const rig = setup(relayFetch());
    render(<Probe services={rig.services} />);

    container.dispatchEvent(messageEvent({ type: REQUEST_MESSAGE, url: LINK, id: 'req-5' }, null));

    await vi.waitFor(() => expect(listIncomingChallenges()).toHaveLength(1));
  });
});
