export type GrantPurpose = 'proof' | 'binding' | 'challenge' | 'mandate' | 'revoke' | 'revocation-list';
/**
 * The steps a grant allows, in order. One purpose, the pair that approves a challenge and issues its
 * mandate, or the pair that revokes and signs the revocation list.
 */
export type GrantSteps =
  | readonly [GrantPurpose]
  | readonly ['challenge', 'mandate']
  | readonly ['mandate', 'revocation-list']
  | readonly ['revoke', 'revocation-list']
  | readonly ['binding', 'mandate']
  | readonly ['binding', 'mandate', 'revocation-list'];
export interface Grant {
  readonly id: string;
  readonly steps: GrantSteps;
  readonly issuedAt: number;
}

export type TakeResult =
  | { ok: true; key?: CryptoKey }
  | { ok: false; reason: 'wrong_step' | 'consumed' | 'expired' | 'unknown' };

/** A grant is valid for 60 s from issuedAt, covering all its steps. */
export const GRANT_TTL_MS = 60_000;

interface Entry {
  readonly grant: Grant;
  cursor: number;
  key: CryptoKey | undefined;
}

export class GrantLedger {
  private readonly entries = new Map<string, Entry>();
  /** Ids of grants that are gone, with the reason later takes report. Holds no keys. */
  private readonly retired = new Map<string, 'consumed' | 'expired'>();

  mint(steps: GrantSteps, now: number, key?: CryptoKey): Grant {
    const grant: Grant = Object.freeze({
      id: globalThis.crypto.randomUUID(),
      steps: Object.freeze([...steps]) as unknown as GrantSteps,
      issuedAt: now,
    });
    this.entries.set(grant.id, { grant, cursor: 0, key });
    return grant;
  }

  take(grant: Grant, step: GrantPurpose, now: number): TakeResult {
    const entry = this.entries.get(grant.id);
    if (entry === undefined || entry.grant !== grant) {
      const reason = entry === undefined ? this.retired.get(grant.id) : undefined;
      return { ok: false, reason: reason ?? 'unknown' };
    }
    if (now - entry.grant.issuedAt >= GRANT_TTL_MS || now < entry.grant.issuedAt) {
      this.retire(entry, 'expired');
      return { ok: false, reason: 'expired' };
    }
    if (entry.grant.steps[entry.cursor] !== step) {
      this.retire(entry, 'consumed');
      return { ok: false, reason: 'wrong_step' };
    }
    const key = entry.key;
    entry.cursor += 1;
    if (entry.cursor >= entry.grant.steps.length) this.retire(entry, 'consumed');
    return key === undefined ? { ok: true } : { ok: true, key };
  }

  release(grant: Grant): void {
    const entry = this.entries.get(grant.id);
    if (entry !== undefined && entry.grant === grant) this.retire(entry, 'consumed');
  }

  private retire(entry: Entry, reason: 'consumed' | 'expired'): void {
    entry.key = undefined;
    this.entries.delete(entry.grant.id);
    this.retired.set(entry.grant.id, reason);
  }
}
