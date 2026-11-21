import type { Clock } from './deps.js';
import {
  StoreFullError,
  type AccessGrant,
  type BrowserSession,
  type IssuanceStore,
  type NonceEntry,
  type OAuthState,
  type PreAuthCode,
} from './store.js';

export interface InMemoryStoreLimits {
  /** Maximum live sessions, states, codes and grants combined. */
  maxEntries: number;
  /** Maximum live nonces. Nonces count against this limit only. */
  maxNonces: number;
}

/**
 * Map-based IssuanceStore. Node is single-threaded and every consume does its
 * check and delete in one synchronous block, which makes it atomic.
 */
export class InMemoryStore implements IssuanceStore {
  private readonly sessions = new Map<string, BrowserSession>();
  private readonly states = new Map<string, OAuthState>();
  private readonly codes = new Map<string, PreAuthCode>();
  private readonly grants = new Map<string, AccessGrant>();
  private readonly nonces = new Map<string, NonceEntry>();

  constructor(
    private readonly clock: Clock,
    private readonly limits: InMemoryStoreLimits,
  ) {}

  private expired(expiresAt: number): boolean {
    return this.clock() >= expiresAt;
  }

  private sweepMap<V extends { expiresAt: number }>(m: Map<string, V>): void {
    for (const [k, v] of m) {
      if (this.expired(v.expiresAt)) m.delete(k);
    }
  }

  private sweep(): void {
    this.sweepMap(this.sessions);
    this.sweepMap(this.states);
    this.sweepMap(this.codes);
    this.sweepMap(this.grants);
    this.sweepMap(this.nonces);
  }

  private entryCount(): number {
    return this.sessions.size + this.states.size + this.codes.size + this.grants.size;
  }

  /** Throws when adding `adding` entries would exceed the maximum. Must run before any mutation. */
  private assertRoom(adding: number): void {
    if (this.entryCount() + adding > this.limits.maxEntries) throw new StoreFullError();
  }

  async putSession(s: BrowserSession): Promise<void> {
    this.sweep();
    this.assertRoom(this.sessions.has(s.sid) ? 0 : 1);
    this.sessions.set(s.sid, { ...s });
  }

  async getSession(sid: string): Promise<BrowserSession | undefined> {
    const s = this.sessions.get(sid);
    if (!s || this.expired(s.expiresAt)) return undefined;
    return { ...s };
  }

  async putOAuthState(s: OAuthState): Promise<void> {
    this.sweep();
    this.assertRoom(this.states.has(s.state) ? 0 : 1);
    this.states.set(s.state, { ...s });
  }

  async consumeOAuthState(state: string, sid: string): Promise<boolean> {
    const s = this.states.get(state);
    if (!s || this.expired(s.expiresAt) || s.sid !== sid) return false;
    this.states.delete(state);
    return true;
  }

  async putPreAuthCode(c: PreAuthCode): Promise<void> {
    this.sweep();
    // Previous unredeemed codes of the same session are replaced by the new one.
    const previous: string[] = [];
    for (const [k, v] of this.codes) {
      if (v.sid === c.sid && k !== c.code) previous.push(k);
    }
    const replacing = this.codes.has(c.code) ? 1 : 0;
    this.assertRoom(1 - previous.length - replacing);
    for (const k of previous) this.codes.delete(k);
    this.codes.set(c.code, { ...c });
    const session = this.sessions.get(c.sid);
    if (session) this.sessions.set(c.sid, { ...session, currentCode: c.code });
  }

  async consumePreAuthCode(code: string): Promise<PreAuthCode | undefined> {
    const c = this.codes.get(code);
    if (!c || this.expired(c.expiresAt)) return undefined;
    this.codes.delete(code);
    return { ...c };
  }

  async putAccessGrant(g: AccessGrant): Promise<void> {
    this.sweep();
    this.assertRoom(this.grants.has(g.token) ? 0 : 1);
    this.grants.set(g.token, { ...g });
  }

  async getAccessGrant(token: string): Promise<AccessGrant | undefined> {
    const g = this.grants.get(token);
    if (!g || this.expired(g.expiresAt)) return undefined;
    return { ...g };
  }

  async consumeAccessGrant(token: string): Promise<boolean> {
    const g = this.grants.get(token);
    if (!g || this.expired(g.expiresAt)) return false;
    this.grants.delete(token);
    return true;
  }

  async putNonce(n: NonceEntry): Promise<void> {
    this.sweep();
    if (!this.nonces.has(n.nonce) && this.nonces.size >= this.limits.maxNonces) {
      throw new StoreFullError();
    }
    this.nonces.set(n.nonce, { ...n });
  }

  async consumeNonce(nonce: string): Promise<boolean> {
    const n = this.nonces.get(nonce);
    if (!n || this.expired(n.expiresAt)) return false;
    this.nonces.delete(nonce);
    return true;
  }
}
