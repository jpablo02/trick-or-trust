// Messages for `ttt-agent protect`. English, fixed text, at most 120 characters excluding `{name}`
// interpolations. They never contain keys, blobs, SIDs, store paths or raw tool output.

export const PROTECT_MESSAGES = {
  notApplicable: 'DPAPI and ACLs do not apply on this platform, so nothing was changed.',
  aclWarning: 'Warning: could not limit the key store to your user and SYSTEM. Run "ttt-agent protect" again.',
  dpapiFailed: 'Could not encrypt the agent key ({code}). The key file was not changed.',
  verifyFailed: 'The encrypted key did not pass its check. The original key file was kept.',
  writeFailed: 'Could not write the encrypted key ({cause}). The original key file was kept.',
  protected: 'Your agent key is now encrypted for this Windows user. Agent_Did: {did}',
  alreadyProtected: 'Your agent key is already encrypted. Agent_Did: {did}',
  workspaceWarning:
    'Warning: the key store is inside an agent workspace. Set TTT_AGENT_STORE to a folder outside it.',
  workspaceSkipped: 'Note: USERPROFILE is not set, so the Crew workspace check was skipped.',
} as const;
