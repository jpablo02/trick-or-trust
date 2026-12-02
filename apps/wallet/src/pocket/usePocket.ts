import { useEffect, useState } from 'react';
import { readPocket, POCKET_POLL_MS, type OutgoingTransfer, type PocketSnapshot } from './chain.js';

/**
 * Fired on `window` when the Owner approves a request. The pocket reads once after it, so the balance and the
 * spend follow the approval without waiting for the next poll.
 */
export const REQUEST_APPROVED_EVENT = 'wallet:request-approved';

export function notifyRequestApproved(): void {
  window.dispatchEvent(new Event(REQUEST_APPROVED_EVENT));
}

/**
 * What the screens show. A field is undefined until a read has succeeded for this payer. A failed read leaves the
 * fields as they were, so the screen keeps the last good value.
 */
export interface PocketView {
  readonly balance?: number;
  readonly spentToday?: number;
  readonly transfers?: readonly OutgoingTransfer[];
}

const NOTHING: PocketView = {};

interface Held {
  readonly payer: string;
  readonly snapshot: PocketSnapshot;
}

/**
 * Reads the pocket of `payer` while the calling screen is mounted:
 * - once when the screen opens;
 * - again when the screen becomes visible, but only if 60 seconds have passed since the last read;
 * - every 60 seconds while the screen is visible (never more often);
 * - once after each approved request.
 * A failed read keeps the last good value. Nothing is read without a payer, and nothing is shown for a payer
 * whose read has not succeeded yet.
 */
export function usePocket(
  services: { readonly fetch: typeof fetch; readonly clock: () => number },
  payer: string | undefined,
): PocketView {
  const [held, setHeld] = useState<Held | undefined>(undefined);
  const { fetch: fetchFn, clock } = services;

  useEffect(() => {
    if (payer === undefined) return undefined;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastReadAt: number | undefined;
    let inFlight = false;
    let queued = false;

    const cancelTimer = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };

    const arm = (): void => {
      cancelTimer();
      if (!live || document.visibilityState !== 'visible') return;
      const wait = lastReadAt === undefined ? 0 : Math.max(0, lastReadAt + POCKET_POLL_MS - clock());
      timer = setTimeout(() => {
        timer = undefined;
        void read();
      }, wait);
    };

    const read = async (): Promise<void> => {
      if (!live) return;
      if (inFlight) {
        queued = true;
        return;
      }
      inFlight = true;
      lastReadAt = clock();
      cancelTimer();
      try {
        const result = await readPocket({ fetch: fetchFn }, payer, clock());
        if (live && result.ok) setHeld({ payer, snapshot: result.value });
      } finally {
        inFlight = false;
      }
      if (!live) return;
      if (queued) {
        queued = false;
        await read();
        return;
      }
      arm();
    };

    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') arm();
      else cancelTimer();
    };
    const onApproved = (): void => {
      void read();
    };

    void read();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener(REQUEST_APPROVED_EVENT, onApproved);
    return () => {
      live = false;
      cancelTimer();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener(REQUEST_APPROVED_EVENT, onApproved);
    };
  }, [payer, fetchFn, clock]);

  if (payer === undefined || held === undefined || held.payer !== payer) return NOTHING;
  return {
    balance: held.snapshot.balance,
    spentToday: held.snapshot.spentToday,
    transfers: held.snapshot.transfers,
  };
}
