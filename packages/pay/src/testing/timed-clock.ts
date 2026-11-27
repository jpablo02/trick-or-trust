// Test support only. A virtual clock with real timers: `sleep` registers a timer and time moves only with `advance`
// (the default), or when the event loop is idle if `autoAdvance` is set. Real crypto runs on the thread pool, so an
// auto-advancing clock can fire a deadline early; the payment tests drive time by hand.
import type { Clock } from '@trick-or-trust/guard';

interface Timer {
  due: number;
  seq: number;
  resolve: () => void;
}

export interface TimedClock extends Clock {
  /** Moves time forward by `ms` and fires every timer that falls due, in order. */
  advance(ms: number): Promise<void>;
  /** Number of timers waiting. */
  pending(): number;
  /** Every `sleep(ms)` duration requested, in call order. */
  readonly sleeps: readonly number[];
}

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

export function createTimedClock(start = 1_800_000_000_000): TimedClock {
  let current = start;
  let seq = 0;
  const timers: Timer[] = [];
  const sleeps: number[] = [];
  const fireDue = (): void => {
    for (;;) {
      timers.sort((a, b) => a.due - b.due || a.seq - b.seq);
      const first = timers[0];
      if (first === undefined || first.due > current) return;
      timers.shift();
      first.resolve();
    }
  };
  return {
    now: () => current,
    sleeps,
    pending: () => timers.length,
    sleep(ms: number, signal?: AbortSignal): Promise<void> {
      sleeps.push(ms);
      if (signal?.aborted === true) return Promise.reject(abortError());
      return new Promise<void>((resolve, reject) => {
        const timer: Timer = {
          due: current + Math.max(0, ms),
          seq: seq++,
          resolve: () => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          },
        };
        const onAbort = (): void => {
          const i = timers.indexOf(timer);
          if (i >= 0) timers.splice(i, 1);
          reject(abortError());
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        timers.push(timer);
        if (timer.due <= current) fireDue();
      });
    },
    async advance(ms: number): Promise<void> {
      const target = current + ms;
      for (;;) {
        timers.sort((a, b) => a.due - b.due || a.seq - b.seq);
        const first = timers[0];
        if (first === undefined || first.due > target) break;
        if (first.due > current) current = first.due;
        fireDue();
        await new Promise<void>((r) => setImmediate(r));
      }
      if (target > current) current = target;
    },
  };
}
