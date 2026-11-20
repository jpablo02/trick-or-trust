import type { NonceStore } from './types.js';

/**
 * In-memory NonceStore. `consume` checks and records the nonce in one
 * synchronous step, so it is atomic on a single-threaded event loop.
 * Production stores must provide an atomic equivalent.
 */
export class InMemoryNonceStore implements NonceStore {
  private readonly used = new Set<string>();

  consume(nonce: string): Promise<'consumed' | 'already_used'> {
    if (this.used.has(nonce)) return Promise.resolve('already_used');
    this.used.add(nonce);
    return Promise.resolve('consumed');
  }
}
