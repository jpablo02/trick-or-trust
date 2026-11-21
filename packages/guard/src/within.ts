import type { Clock } from './deps.js';

export type Within<T> = { readonly done: true; readonly value: T } | { readonly done: false };

/**
 * Runs `run` and gives up after `ms` on the Clock. A rejection of `run` propagates.
 * The timer is cancelled when `run` finishes first, so no timer is left pending.
 */
export async function within<T>(clock: Clock, ms: number, run: () => Promise<T>): Promise<Within<T>> {
  const abort = new AbortController();
  const timer = clock.sleep(ms, abort.signal).then(
    (): Within<T> => ({ done: false }),
    (): Promise<never> => new Promise<never>(() => {}), // cancelled: never settles
  );
  const work = run().then((value): Within<T> => ({ done: true, value }));
  try {
    return await Promise.race([work, timer]);
  } finally {
    abort.abort();
  }
}
