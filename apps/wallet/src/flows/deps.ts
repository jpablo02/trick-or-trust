import type { KeyStore } from '../store/types.js';
import type { UnlockGate } from '../unlock/gate.js';
import type { GrantLedger } from '../unlock/grant-ledger.js';

/** Dependencies shared by every flow that signs with the Owner key. `clock` returns epoch milliseconds. */
export interface SigningDeps {
  gate: UnlockGate;
  ledger: GrantLedger;
  store: KeyStore;
  clock: () => number;
}
