// Test support only. Measures how long an async step takes, with an injected time source
// (a virtual clock's `now`, or `performance.now` for a real measurement used in the README note).
export interface Timed<T> {
  readonly value: T;
  readonly elapsedMs: number;
}

export async function measureElapsed<T>(step: () => Promise<T>, now: () => number = () => performance.now()): Promise<Timed<T>> {
  const start = now();
  const value = await step();
  return { value, elapsedMs: now() - start };
}
