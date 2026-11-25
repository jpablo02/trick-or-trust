// Agent_CLI `bind` messages (Requirement 16). English, at most 120 characters excluding interpolations.
// The step is called "binding".

export const bindMessages = {
  ownerInvalid: 'Error: the --owner value is not a valid did:jwk identifier.',
  ownerIsFingerprint:
    'This looks like a fingerprint. --owner needs your full DID: in the Wallet, open Identity and press Copy.',
  relayInvalid: 'Error: the Relay origin is not valid (use https://host or http://localhost).',
  keyMissing: 'Error: no agent key found. Run "ttt-agent init" first.',
  keyUnreadable: 'Error: the agent key file cannot be read or is not valid.',
  keyUndecryptable:
    'Error: the agent key exists but cannot be decrypted (other Windows user or damaged). Do not run "ttt-agent init".',
  offerFailed: 'Error: the binding offer could not be posted to the Relay.',
  scanIntro: 'Scan this QR code with the Trick or Trust Wallet to sign the binding:',
  scanFallback: 'Cannot scan? Copy the one line below and paste it into the Wallet.',
  agentFingerprint: (fp: string): string => `Agent fingerprint: ${fp}`,
  waiting: 'Waiting for the Owner to sign the binding (up to 5 minutes)...',
  timedOut: 'Error: pairing timed out. No binding was stored.',
  rejected: (reason: string): string => `Error: the binding credential was rejected (${reason}). Nothing was stored.`,
  subjectMismatch: 'Error: the binding credential is not for this agent key. Nothing was stored.',
  ownerMismatch: 'Error: the binding Owner is not the pinned Owner. Nothing was stored.',
  pinnedFingerprint: (fp: string): string => `Pinned Owner fingerprint:   ${fp}`,
  receivedFingerprint: (fp: string): string => `Received Owner fingerprint: ${fp}`,
  ownerFingerprint: (fp: string): string => `Owner fingerprint: ${fp}`,
  needOwnerFlag:
    'Error: no terminal to confirm the Owner. Run the binding again with --owner <did:jwk>. Nothing was stored.',
  confirmPrompt: 'Does this fingerprint match the one in your Wallet? Type y to confirm: ',
  notConfirmed: 'Error: the binding was not confirmed. Nothing was stored.',
  storeFailed: 'Error: the binding credential could not be saved.',
  success: (expiry: string): string => `Binding stored. The agent is bound to its Owner until ${expiry}.`,
} as const;
