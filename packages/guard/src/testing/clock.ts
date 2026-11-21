// Test support only. Virtual clock: `sleep` registers a timer; when the event loop is idle the clock
// jumps to the earliest timer, so a 288 s watchdog and a 1 s poll pause interleave in the right order.
import type { Clock } from '../deps.js';

interface Timer {
  due: number;
  seq: number;
  resolve: () => void;
}

export interface VirtualClock extends Clock {
  /** Moves time forward by `ms` and fires every timer that falls due, in order. */
  advance(ms: number): Promise<void>;
  /** Number of timers waiting. */
  pending(): number;
  /** Every `sleep(ms)` duration requested, in call order. */
  readonly sleeps: readonly number[];
}

function abortError(): Error {
  const e = new Error('aborted');
  e.name = 'AbortError';
  return e;
}

/** `autoAdvance` (default true): when idle, jump to the next timer. Set false to drive time with `advance`. */
export function createVirtualClock(start = 1_700_000_000_000, autoAdvance = true): VirtualClock {
  let current = start;
  let seq = 0;
  let pumping = false;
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

  const pump = (): void => {
    if (!autoAdvance || pumping || timers.length === 0) return;
    pumping = true;
    setImmediate(() => {
      pumping = false;
      timers.sort((a, b) => a.due - b.due || a.seq - b.seq);
      const first = timers[0];
      if (first === undefined) return;
      if (first.due > current) current = first.due;
      fireDue();
      pump();
    });
  };

  return {
    now: () => current,
    sleeps,
    pending: () => timers.length,
    sleep(ms: number, signal?: AbortSignal): Promise<void> {
      sleeps.push(ms);
      if (signal?.aborted === true) return Promise.reject(abortError());
      return new Promise<void>((resolve, reject) => {
        const timer: Timer = { due: current + Math.max(0, ms), seq: seq++, resolve: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        } };
        const onAbort = (): void => {
          const i = timers.indexOf(timer);
          if (i >= 0) timers.splice(i, 1);
          reject(abortError());
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        timers.push(timer);
        pump();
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
      // Never move backwards: a concurrent `advance` may have gone further while this one yielded.
      if (target > current) current = target;
    },
  };
}
