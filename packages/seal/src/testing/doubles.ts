// Test doubles for the Seal's injected dependencies. Test support only: never imported by production code.
import { InMemoryNonceStore } from '../nonce-store.js';
import type { Clock, Instant, NonceStore } from '../types.js';

/** Controllable clock. Pass `fake.clock` wherever a `Clock` is expected. */
export class FakeClock {
  private current: Instant;

  constructor(start: Instant = 0) {
    this.current = start;
  }

  /** The injectable `Clock` function, bound to this instance. */
  readonly clock: Clock = () => this.current;

  now(): Instant {
    return this.current;
  }

  set(instant: Instant): void {
    this.current = instant;
  }

  advance(ms: number): void {
    this.current += ms;
  }
}

/** NonceStore whose `consume` always rejects (simulates an unavailable store). */
export class ThrowingNonceStore implements NonceStore {
  calls = 0;

  consume(_nonce: string): Promise<'consumed' | 'already_used'> {
    this.calls += 1;
    return Promise.reject(new Error('nonce store unavailable'));
  }
}

/**
 * NonceStore that records every `consume` call and delegates to an inner store
 * (an `InMemoryNonceStore` by default). Use it to assert that a failed check
 * left the store untouched, or that a success consumed the nonce exactly once.
 */
export class SpyNonceStore implements NonceStore {
  /** Every nonce passed to `consume`, in call order. */
  readonly calls: string[] = [];
  /** Nonces for which the inner store answered 'consumed', in order. */
  readonly consumed: string[] = [];

  constructor(private readonly inner: NonceStore = new InMemoryNonceStore()) {}

  async consume(nonce: string): Promise<'consumed' | 'already_used'> {
    this.calls.push(nonce);
    const outcome = await this.inner.consume(nonce);
    if (outcome === 'consumed') this.consumed.push(nonce);
    return outcome;
  }

  /** True if `consume` was never called. */
  get untouched(): boolean {
    return this.calls.length === 0;
  }
}
