import { act, cleanup, renderHook } from '@testing-library/react';
import { PAYMENT_ASSET } from '@trick-or-trust/seal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POCKET_POLL_MS } from './chain.js';
import { notifyRequestApproved, usePocket } from './usePocket.js';

const PAYER = '0x1111111111111111111111111111111111111111';
const OTHER_PAYER = '0x4444444444444444444444444444444444444444';
const T0 = Date.parse('2026-12-03T12:00:00.000Z');

interface Explorer {
  /** Balance in base units per payer (lower case). */
  balances: Record<string, string>;
  /** HTTP status of the balance endpoint. */
  balanceStatus: number;
}

/** A fake explorer that counts the balance reads (one balance read is one pocket read). */
function makeExplorer(): { state: Explorer; fetch: typeof fetch; reads: () => number } {
  const state: Explorer = { balances: {}, balanceStatus: 200 };
  const mock = vi.fn(async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    if (url.pathname.endsWith('/token-balances')) {
      if (state.balanceStatus !== 200) return new Response('down', { status: state.balanceStatus });
      const payer = url.pathname.split('/')[4]?.toLowerCase() ?? '';
      const value = state.balances[payer] ?? '0';
      return new Response(JSON.stringify([{ token: { address_hash: PAYMENT_ASSET }, value }]), { status: 200 });
    }
    return new Response(JSON.stringify({ items: [], next_page_params: null }), { status: 200 });
  });
  const reads = (): number => mock.mock.calls.filter((call) => String(call[0]).includes('/token-balances')).length;
  return { state, fetch: mock as unknown as typeof fetch, reads };
}

function setVisibility(value: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
  document.dispatchEvent(new Event('visibilitychange'));
}

/** Lets pending promises and zero-delay timers run. */
const flush = (): Promise<void> => act(async () => {
  await vi.advanceTimersByTimeAsync(0);
});

/** Moves the fake clock forward, running every timer on the way. */
const advance = (ms: number): Promise<void> => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
});

function render(explorer: { fetch: typeof fetch }, initialPayer: string | undefined) {
  const services = { fetch: explorer.fetch, clock: () => Date.now() };
  return renderHook(({ payer }: { payer: string | undefined }) => usePocket(services, payer), {
    initialProps: { payer: initialPayer },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  setVisibility('visible');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setVisibility('visible');
});

describe('usePocket: reads', () => {
  it('reads once when the screen opens, then shows the balance', async () => {
    const ex = makeExplorer();
    ex.state.balances[PAYER.toLowerCase()] = '19848000';
    const { result } = render(ex, PAYER);

    expect(result.current.balance).toBeUndefined();
    await flush();

    expect(result.current.balance).toBe(19_848_000);
    expect(result.current.spentToday).toBe(0);
    expect(ex.reads()).toBe(1);
  });

  it('reads nothing without a payer', async () => {
    const ex = makeExplorer();
    const { result } = render(ex, undefined);
    await advance(5 * POCKET_POLL_MS);

    expect(result.current.balance).toBeUndefined();
    expect(ex.reads()).toBe(0);
  });
});

describe('usePocket: polling limit', () => {
  it('reads at most once every 60 seconds while the screen is visible', async () => {
    const ex = makeExplorer();
    render(ex, PAYER);
    await flush();
    expect(ex.reads()).toBe(1);

    await advance(POCKET_POLL_MS - 1);
    expect(ex.reads()).toBe(1);

    await advance(1);
    expect(ex.reads()).toBe(2);

    await advance(POCKET_POLL_MS);
    expect(ex.reads()).toBe(3);
  });

  it('does not read while the screen is hidden', async () => {
    const ex = makeExplorer();
    render(ex, PAYER);
    await flush();
    setVisibility('hidden');

    await advance(10 * POCKET_POLL_MS);
    expect(ex.reads()).toBe(1);
  });

  it('reads again on return to the screen after a hidden spell, if 60 seconds have passed', async () => {
    const ex = makeExplorer();
    render(ex, PAYER);
    await flush();
    setVisibility('hidden');
    await advance(5 * POCKET_POLL_MS);

    setVisibility('visible');
    await flush();
    expect(ex.reads()).toBe(2);
  });

  it('does not read again on a quick return: the 60 seconds still apply', async () => {
    const ex = makeExplorer();
    render(ex, PAYER);
    await flush();
    await advance(10_000);
    setVisibility('hidden');
    setVisibility('visible');
    await flush();
    expect(ex.reads()).toBe(1);

    await advance(POCKET_POLL_MS - 10_000);
    expect(ex.reads()).toBe(2);
  });

  it('reads once after an approved request, and keeps the 60-second spacing after it', async () => {
    const ex = makeExplorer();
    render(ex, PAYER);
    await flush();
    await advance(20_000);

    act(() => notifyRequestApproved());
    await flush();
    expect(ex.reads()).toBe(2);

    await advance(POCKET_POLL_MS - 1);
    expect(ex.reads()).toBe(2);
    await advance(1);
    expect(ex.reads()).toBe(3);
  });

  it('stops polling when the screen unmounts', async () => {
    const ex = makeExplorer();
    const { unmount } = render(ex, PAYER);
    await flush();
    unmount();

    await advance(5 * POCKET_POLL_MS);
    expect(ex.reads()).toBe(1);
  });
});

describe('usePocket: failed reads', () => {
  it('keeps the last good balance when a later read fails', async () => {
    const ex = makeExplorer();
    ex.state.balances[PAYER.toLowerCase()] = '5000000';
    const { result } = render(ex, PAYER);
    await flush();
    expect(result.current.balance).toBe(5_000_000);

    ex.state.balanceStatus = 500;
    await advance(POCKET_POLL_MS);
    expect(ex.reads()).toBe(2);
    expect(result.current.balance).toBe(5_000_000);
    expect(result.current.spentToday).toBe(0);
  });

  it('shows nothing (the "—" of the screen) when no read has succeeded yet', async () => {
    const ex = makeExplorer();
    ex.state.balanceStatus = 503;
    const { result } = render(ex, PAYER);
    await flush();

    expect(result.current.balance).toBeUndefined();
    expect(result.current.transfers).toBeUndefined();
  });

  it('takes the next good read again after a failure', async () => {
    const ex = makeExplorer();
    ex.state.balances[PAYER.toLowerCase()] = '1000000';
    ex.state.balanceStatus = 500;
    const { result } = render(ex, PAYER);
    await flush();
    expect(result.current.balance).toBeUndefined();

    ex.state.balanceStatus = 200;
    ex.state.balances[PAYER.toLowerCase()] = '2000000';
    await advance(POCKET_POLL_MS);
    expect(result.current.balance).toBe(2_000_000);
  });
});

describe('usePocket: payer changes', () => {
  it('shows nothing for a new payer until its own read succeeds', async () => {
    const ex = makeExplorer();
    ex.state.balances[PAYER.toLowerCase()] = '1000000';
    ex.state.balances[OTHER_PAYER.toLowerCase()] = '9000000';
    const { result, rerender } = render(ex, PAYER);
    await flush();
    expect(result.current.balance).toBe(1_000_000);

    rerender({ payer: OTHER_PAYER });
    expect(result.current.balance).toBeUndefined();
    await flush();
    expect(result.current.balance).toBe(9_000_000);
  });
});
