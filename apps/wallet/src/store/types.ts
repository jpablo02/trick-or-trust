import type { Did, MandateLimits, PublicJwk } from '@trick-or-trust/seal';

/** How the owner key is protected. 'prf' wraps the key with a WebAuthn PRF output; 'policy' stores a non-extractable CryptoKey. */
export type UnlockMode = 'prf' | 'policy';

export interface PasskeyRecord {
  credentialId: Uint8Array;
  rpId: string;
  mode: UnlockMode;
  prfSupported: boolean;
  /** 32 random bytes, the PRF eval input. */
  prfSalt?: Uint8Array;
  /** 32 random bytes, HKDF salt, PRF_Mode only. */
  hkdfSalt?: Uint8Array;
}

export type OwnerKeyRecord =
  | { mode: 'prf'; wrapped: Uint8Array; iv: Uint8Array; publicJwk: PublicJwk; did: Did; createdAt: number }
  | { mode: 'policy'; privateKey: CryptoKey; publicJwk: PublicJwk; did: Did; createdAt: number };

export interface StoredPerson {
  id: string;
  issuer: string;
  name: string;
  expiresAt: number;
  token: string;
}

export interface StoredBinding {
  id: string;
  agentDid: Did;
  expiresAt: number;
  credential: string;
  createdAt: number;
}

export interface StoredMandate {
  id: string;
  agentDid: Did;
  limits: MandateLimits;
  expiresAt: number;
  credential: string;
  createdAt: number;
}

export type ChallengeState = 'pending' | 'approved' | 'denied' | 'expired';
export type ChallengeOutcome = Exclude<ChallengeState, 'pending'>;

export interface ChallengeRecord {
  nonce: string;
  audience: string;
  purpose: string;
  expiresAt: number;
  state: ChallengeState;
  decidedAt?: number;
}

export interface ActivityEntry {
  at: number;
  kind: ChallengeOutcome;
  audience: string;
  purpose: string;
}

/**
 * A spent pre-authorized code. `code` holds the SHA-256 hex digest of the code,
 * never the code itself.
 */
export interface IssuanceRecord {
  code: string;
  spentAt: number;
}

export interface KeyStore {
  // Owner and passkey
  getOwner(): Promise<OwnerKeyRecord | undefined>;
  getPasskey(): Promise<PasskeyRecord | undefined>;
  /** Writes the owner key and the passkey record in one transaction. Returns 'exists' without writing when an owner is present. */
  createOwnerIfAbsent(rec: OwnerKeyRecord, passkey: PasskeyRecord): Promise<'created' | 'exists'>;

  // Person credentials (one per issuer)
  listPersons(): Promise<StoredPerson[]>;
  getPerson(issuer: string): Promise<StoredPerson | undefined>;
  /** Removes any credential of that issuer and stores the new one, in one transaction. */
  replacePerson(issuer: string, person: StoredPerson): Promise<void>;
  deletePerson(id: string): Promise<void>;

  // Bindings and mandates
  listBindings(): Promise<StoredBinding[]>;
  putBinding(binding: StoredBinding): Promise<void>;
  deleteBinding(id: string): Promise<void>;
  listMandates(): Promise<StoredMandate[]>;
  putMandate(mandate: StoredMandate): Promise<void>;
  deleteMandate(id: string): Promise<void>;

  // Revocation list (stored as the signed list text)
  getRevocationListText(): Promise<string | undefined>;
  setRevocationListText(text: string): Promise<void>;
  /** The owner-signed list text (a JWS), as last signed. */
  getSignedList(): Promise<string | undefined>;
  setSignedList(text: string): Promise<void>;
  /** The highest list version that was signed and persisted (written before the PUT). */
  getPublishedVersion(): Promise<number | undefined>;
  setPublishedVersion(version: number): Promise<void>;

  // Challenges and activity log
  getChallenge(nonce: string): Promise<ChallengeRecord | undefined>;
  putChallenge(record: ChallengeRecord): Promise<void>;
  /**
   * Moves a pending challenge to its outcome and appends the activity entry in one transaction.
   * Returns 'not_pending' without writing when the challenge is missing or already decided.
   */
  recordChallengeOutcome(
    nonce: string,
    outcome: ChallengeOutcome,
    decidedAt: number,
    entry: ActivityEntry,
  ): Promise<'recorded' | 'not_pending'>;
  listActivity(): Promise<ActivityEntry[]>;

  // Counterparty hosts (origins)
  getHosts(): Promise<string[]>;
  setHosts(hosts: string[]): Promise<void>;

  // Spent pre-authorized codes, stored as a digest
  /** Returns 'spent' without writing when the code was already spent. */
  markCodeSpent(code: string, spentAt: number): Promise<'marked' | 'spent'>;
  isCodeSpent(code: string): Promise<boolean>;
  listIssuance(): Promise<IssuanceRecord[]>;

  /** Clears every store in one transaction. */
  deleteAll(): Promise<void>;
}
