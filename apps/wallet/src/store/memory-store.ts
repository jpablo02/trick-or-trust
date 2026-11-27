import { digestCode } from './digest.js';
import type {
  ActivityEntry,
  ChallengeOutcome,
  ChallengeRecord,
  IssuanceRecord,
  KeyStore,
  OwnerKeyRecord,
  PasskeyRecord,
  StoredBinding,
  StoredMandate,
  StoredPerson,
} from './types.js';

/** In-memory KeyStore for unit tests of the flows. Each method mutates state synchronously, so every operation is atomic. */
export class MemoryKeyStore implements KeyStore {
  private owner: OwnerKeyRecord | undefined;
  private passkey: PasskeyRecord | undefined;
  private persons = new Map<string, StoredPerson>();
  private bindings = new Map<string, StoredBinding>();
  private mandates = new Map<string, StoredMandate>();
  private revocations: string | undefined;
  private signedList: string | undefined;
  private publishedVersion: number | undefined;
  private challenges = new Map<string, ChallengeRecord>();
  private activity: ActivityEntry[] = [];
  private hosts: string[] = [];
  private issuance = new Map<string, IssuanceRecord>();

  async getOwner(): Promise<OwnerKeyRecord | undefined> {
    return this.owner;
  }

  async getPasskey(): Promise<PasskeyRecord | undefined> {
    return this.passkey;
  }

  async createOwnerIfAbsent(rec: OwnerKeyRecord, passkey: PasskeyRecord): Promise<'created' | 'exists'> {
    if (this.owner) return 'exists';
    this.owner = rec;
    this.passkey = passkey;
    return 'created';
  }

  async listPersons(): Promise<StoredPerson[]> {
    return [...this.persons.values()];
  }

  async getPerson(issuer: string): Promise<StoredPerson | undefined> {
    return [...this.persons.values()].find((p) => p.issuer === issuer);
  }

  async replacePerson(issuer: string, person: StoredPerson): Promise<void> {
    for (const [id, p] of this.persons) if (p.issuer === issuer) this.persons.delete(id);
    this.persons.set(person.id, person);
  }

  async deletePerson(id: string): Promise<void> {
    this.persons.delete(id);
  }

  async listBindings(): Promise<StoredBinding[]> {
    return [...this.bindings.values()];
  }

  async putBinding(binding: StoredBinding): Promise<void> {
    this.bindings.set(binding.id, binding);
  }

  async deleteBinding(id: string): Promise<void> {
    this.bindings.delete(id);
  }

  async listMandates(): Promise<StoredMandate[]> {
    return [...this.mandates.values()];
  }

  async putMandate(mandate: StoredMandate): Promise<void> {
    this.mandates.set(mandate.id, mandate);
  }

  async deleteMandate(id: string): Promise<void> {
    this.mandates.delete(id);
  }

  async getRevocationListText(): Promise<string | undefined> {
    return this.revocations;
  }

  async setRevocationListText(text: string): Promise<void> {
    this.revocations = text;
  }

  async getSignedList(): Promise<string | undefined> {
    return this.signedList;
  }

  async setSignedList(text: string): Promise<void> {
    this.signedList = text;
  }

  async getPublishedVersion(): Promise<number | undefined> {
    return this.publishedVersion;
  }

  async setPublishedVersion(version: number): Promise<void> {
    this.publishedVersion = version;
  }

  async getChallenge(nonce: string): Promise<ChallengeRecord | undefined> {
    return this.challenges.get(nonce);
  }

  async putChallenge(record: ChallengeRecord): Promise<void> {
    this.challenges.set(record.nonce, record);
  }

  async recordChallengeOutcome(
    nonce: string,
    outcome: ChallengeOutcome,
    decidedAt: number,
    entry: ActivityEntry,
  ): Promise<'recorded' | 'not_pending'> {
    const current = this.challenges.get(nonce);
    if (!current || current.state !== 'pending') return 'not_pending';
    this.challenges.set(nonce, { ...current, state: outcome, decidedAt });
    this.activity.push(entry);
    return 'recorded';
  }

  async listActivity(): Promise<ActivityEntry[]> {
    return [...this.activity];
  }

  async getHosts(): Promise<string[]> {
    return [...this.hosts];
  }

  async setHosts(hosts: string[]): Promise<void> {
    this.hosts = [...hosts];
  }

  async markCodeSpent(code: string, spentAt: number): Promise<'marked' | 'spent'> {
    const digest = await digestCode(code);
    if (this.issuance.has(digest)) return 'spent';
    this.issuance.set(digest, { code: digest, spentAt });
    return 'marked';
  }

  async isCodeSpent(code: string): Promise<boolean> {
    return this.issuance.has(await digestCode(code));
  }

  async listIssuance(): Promise<IssuanceRecord[]> {
    return [...this.issuance.values()];
  }

  async deleteAll(): Promise<void> {
    this.owner = undefined;
    this.passkey = undefined;
    this.persons.clear();
    this.bindings.clear();
    this.mandates.clear();
    this.revocations = undefined;
    this.signedList = undefined;
    this.publishedVersion = undefined;
    this.challenges.clear();
    this.activity = [];
    this.hosts = [];
    this.issuance.clear();
  }
}
