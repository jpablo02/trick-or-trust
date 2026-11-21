import { useCallback, useEffect, useRef, useState } from 'react';
import { errors } from './messages.js';

export type FlowOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export interface FlowContext {
  /** Aborted when the Owner cancels. */
  readonly signal: AbortSignal;
  /** Shows a progress message while the flow runs. */
  readonly progress: (message: string) => void;
}

export type FlowStatus =
  | { readonly state: 'idle' }
  | { readonly state: 'running'; readonly progress?: string }
  | { readonly state: 'done' }
  | { readonly state: 'failed'; readonly reason: string };

export interface UseFlow {
  status: FlowStatus;
  /** True while running: the starting button is disabled (Requirement 14.9). */
  running: boolean;
  start: () => void;
  /** Re-enables the starting button at once and shows the cancel message (14.11). */
  cancel: () => void;
}

/**
 * Runs one flow at a time. The hook holds no form data, so whatever the Owner typed stays
 * in the caller's state when a flow fails or is cancelled (Requirement 14.11).
 */
export function useFlow(run: (ctx: FlowContext) => Promise<FlowOutcome>): UseFlow {
  const [status, setStatus] = useState<FlowStatus>({ state: 'idle' });
  const runRef = useRef(run);
  runRef.current = run;
  const current = useRef<{ id: number; abort: AbortController } | undefined>(undefined);
  const counter = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      current.current?.abort.abort();
    };
  }, []);

  const start = useCallback(() => {
    if (current.current !== undefined) return;
    const id = ++counter.current;
    const abort = new AbortController();
    current.current = { id, abort };
    const live = (): boolean => current.current?.id === id && mounted.current;
    setStatus({ state: 'running' });

    const finish = (next: FlowStatus): void => {
      if (!live()) return;
      current.current = undefined;
      setStatus(next);
    };

    let pending: Promise<FlowOutcome>;
    try {
      pending = runRef.current({
        signal: abort.signal,
        progress: (message) => {
          if (live()) setStatus({ state: 'running', progress: message });
        },
      });
    } catch {
      finish({ state: 'failed', reason: errors.network.generic });
      return;
    }
    pending.then(
      (out) => finish(out.ok ? { state: 'done' } : { state: 'failed', reason: out.reason }),
      () => finish({ state: 'failed', reason: errors.network.generic }),
    );
  }, []);

  const cancel = useCallback(() => {
    const cur = current.current;
    if (cur === undefined) return;
    current.current = undefined;
    cur.abort.abort();
    if (mounted.current) setStatus({ state: 'failed', reason: errors.unlock.notApproved });
  }, []);

  return { status, running: status.state === 'running', start, cancel };
}
