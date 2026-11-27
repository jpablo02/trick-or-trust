import { openDB, type IDBPDatabase } from 'idb';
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

export const DB_NAME = 'ttt-wallet';
export const DB_VERSION = 1;

/** Key of the single record in the singleton stores (owner, passkey, revocations, hosts). */
const SINGLETON = 'current';

const STORE_NAMES = [
  'owner',
  'passkey',
  'credentials',
  'bindings',
  'mandates',
  'revocations',
  'challenges',
  'activity',
  'hosts',
  'issuance',
] as const;

type Db = IDBPDatabase<unknown>;

function upgrade(db: Db): void {
  db.createObjectStore('owner');
  db.createObjectStore('passkey');
  const credentials = db.createObjectStore('credentials', { keyPath: 'id' });
  credentials.createIndex('issuer', 'issuer');
  db.createObjectStore('bindings', { keyPath: 'id' });
  db.createObjectStore('mandates', { keyPath: 'id' });
  db.createObjectStore('revocations');
  db.createObjectStore('challenges', { keyPath: 'nonce' });
  db.createObjectStore('activity', { autoIncrement: true });
  db.createObjectStore('hosts');
  db.createObjectStore('issuance', { keyPath: 'code' });
}

/**
 * IndexedDB-backed KeyStore. Every multi-record operation runs in one transaction.
 * Read failures reject; they are never turned into empty results.
 */
export class IdbKeyStore implements KeyStore {
  private constructor(private readonly db: Db) {}

  static async open(name: string = DB_NAME): Promise<IdbKeyStore> {
    const db = await openDB(name, DB_VERSION, { upgrade });
    return new IdbKeyStore(db);
  }

  close(): void {
    this.db.close();
  }

  async getOwner(): Promise<OwnerKeyRecord | undefined> {
    return (await this.db.get('owner', SINGLETON)) as OwnerKeyRecord | undefined;
  }

  async getPasskey(): Promise<PasskeyRecord | undefined> {
    return (await this.db.get('passkey', SINGLETON)) as PasskeyRecord | undefined;
  }

  async createOwnerIfAbsent(rec: OwnerKeyRecord, passkey: PasskeyRecord): Promise<'created' | 'exists'> {
    const tx = this.db.transaction(['owner', 'passkey'], 'readwrite');
    const track = settle(tx);
    try {
      if ((await tx.objectStore('owner').count(SINGLETON)) > 0) {
        await tx.done;
        return 'exists';
      }
      await Promise.all([
        track(tx.objectStore('owner').put(rec, SINGLETON)),
        track(tx.objectStore('passkey').put(passkey, SINGLETON)),
      ]);
      await tx.done;
      return 'created';
    } catch (e) {
      abortQuietly(tx);
      throw e;
    }
  }

  async listPersons(): Promise<StoredPerson[]> {
    return (await this.db.getAll('credentials')) as StoredPerson[];
  }

  async getPerson(issuer: string): Promise<StoredPerson | undefined> {
    return (await this.db.getFromIndex('credentials', 'issuer', issuer)) as StoredPerson | undefined;
  }

  async replacePerson(issuer: string, person: StoredPerson): Promise<void> {
    const tx = this.db.transaction('credentials', 'readwrite');
    const track = settle(tx);
    try {
      const store = tx.objectStore('credentials');
      const keys = await store.index('issuer').getAllKeys(issuer);
      await Promise.all(keys.map((k) => track(store.delete(k))));
      await track(store.put(person));
      await tx.done;
    } catch (e) {
      abortQuietly(tx);
      throw e;
    }
  }

  async deletePerson(id: string): Promise<void> {
    await this.db.delete('credentials', id);
  }

  async listBindings(): Promise<StoredBinding[]> {
    return (await this.db.getAll('bindings')) as StoredBinding[];
  }

  async putBinding(binding: StoredBinding): Promise<void> {
    await this.db.put('bindings', binding);
  }

  async deleteBinding(id: string): Promise<void> {
    await this.db.delete('bindings', id);
  }

  async listMandates(): Promise<StoredMandate[]> {
    return (await this.db.getAll('mandates')) as StoredMandate[];
  }

  async putMandate(mandate: StoredMandate): Promise<void> {
    await this.db.put('mandates', mandate);
  }

  async deleteMandate(id: string): Promise<void> {
    await this.db.delete('mandates', id);
  }

  async getRevocationListText(): Promise<string | undefined> {
    return (await this.db.get('revocations', SINGLETON)) as string | undefined;
  }

  async setRevocationListText(text: string): Promise<void> {
    await this.db.put('revocations', text, SINGLETON);
  }

  async getSignedList(): Promise<string | undefined> {
    return (await this.db.get('revocations', 'signed')) as string | undefined;
  }

  async setSignedList(text: string): Promise<void> {
    await this.db.put('revocations', text, 'signed');
  }

  async getPublishedVersion(): Promise<number | undefined> {
    return (await this.db.get('revocations', 'published')) as number | undefined;
  }

  async setPublishedVersion(version: number): Promise<void> {
    await this.db.put('revocations', version, 'published');
  }

  async getChallenge(nonce: string): Promise<ChallengeRecord | undefined> {
    return (await this.db.get('challenges', nonce)) as ChallengeRecord | undefined;
  }

  async putChallenge(record: ChallengeRecord): Promise<void> {
    await this.db.put('challenges', record);
  }

  async recordChallengeOutcome(
    nonce: string,
    outcome: ChallengeOutcome,
    decidedAt: number,
    entry: ActivityEntry,
  ): Promise<'recorded' | 'not_pending'> {
    const tx = this.db.transaction(['challenges', 'activity'], 'readwrite');
    const track = settle(tx);
    try {
      const challenges = tx.objectStore('challenges');
      const current = (await challenges.get(nonce)) as ChallengeRecord | undefined;
      if (!current || current.state !== 'pending') {
        await tx.done;
        return 'not_pending';
      }
      await Promise.all([
        track(challenges.put({ ...current, state: outcome, decidedAt })),
        track(tx.objectStore('activity').add(entry)),
      ]);
      await tx.done;
      return 'recorded';
    } catch (e) {
      abortQuietly(tx);
      throw e;
    }
  }

  async listActivity(): Promise<ActivityEntry[]> {
    return (await this.db.getAll('activity')) as ActivityEntry[];
  }

  async getHosts(): Promise<string[]> {
    return ((await this.db.get('hosts', SINGLETON)) as string[] | undefined) ?? [];
  }

  async setHosts(hosts: string[]): Promise<void> {
    await this.db.put('hosts', [...hosts], SINGLETON);
  }

  async markCodeSpent(code: string, spentAt: number): Promise<'marked' | 'spent'> {
    // Hash before opening the transaction: awaiting non-IDB work would let it auto-commit.
    const digest = await digestCode(code);
    const tx = this.db.transaction('issuance', 'readwrite');
    const track = settle(tx);
    try {
      const store = tx.objectStore('issuance');
      if ((await store.count(digest)) > 0) {
        await tx.done;
        return 'spent';
      }
      await track(store.add({ code: digest, spentAt } satisfies IssuanceRecord));
      await tx.done;
      return 'marked';
    } catch (e) {
      abortQuietly(tx);
      throw e;
    }
  }

  async isCodeSpent(code: string): Promise<boolean> {
    const digest = await digestCode(code);
    return (await this.db.count('issuance', digest)) > 0;
  }

  async listIssuance(): Promise<IssuanceRecord[]> {
    return (await this.db.getAll('issuance')) as IssuanceRecord[];
  }

  async deleteAll(): Promise<void> {
    const tx = this.db.transaction([...STORE_NAMES], 'readwrite');
    const track = settle(tx);
    try {
      await Promise.all(STORE_NAMES.map((n) => track(tx.objectStore(n).clear())));
      await tx.done;
    } catch (e) {
      abortQuietly(tx);
      throw e;
    }
  }
}

/**
 * Marks the transaction's done promise and every tracked request as handled, so an
 * abort cannot raise unhandled rejections. Callers still await them to see the error.
 */
function settle(tx: { done: Promise<void> }): <T>(p: Promise<T>) => Promise<T> {
  tx.done.catch(() => undefined);
  return (p) => {
    p.catch(() => undefined);
    return p;
  };
}

function abortQuietly(tx: { abort(): void }): void {
  try {
    tx.abort();
  } catch {
    // The transaction already finished or aborted.
  }
}
