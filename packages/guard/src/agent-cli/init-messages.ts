// Messages for the Agent_CLI `init` and `status` commands. Templates are English, at most 120
// characters excluding `{name}` interpolations. They never contain key material.

export const INIT_MESSAGES = {
  created: 'Your agent has a fresh key. Agent_Did: {did}',
  existing: 'Your agent already has a key, left untouched. Agent_Did: {did}',
  gitRefused: 'Refused: {path} is inside a Git work tree, so no key was written. Pick a store outside the repo.',
  invalidKey: 'The key file {path} is not a valid agent key. It was not changed, so fix or remove it first.',
  writeFailed: 'Could not write the agent key ({cause}). No key file was left behind.',
  checkFailed: 'Could not check the key store ({cause}). Nothing was written.',
  dpapiFailed: 'Could not encrypt the agent key ({code}). No key file was written.',
  protectHint: 'Your key file is not encrypted yet. Run "ttt-agent protect" to encrypt it for this Windows user.',
  win32Warning:
    'Warning: Windows cannot limit these files to your user here, so keep the key store folder private.',
} as const;

export const STATUS_MESSAGES = {
  agentDid: 'Agent_Did: {did}',
  expires: 'Binding expires: {date}',
  valid: 'Binding status: valid',
  notValid: 'Binding status: not valid ({reason})',
  noBinding: 'No binding exists yet. Run "ttt-agent bind" to ask your owner for one.',
  noKey: 'No agent key found in {path}. Run "ttt-agent init" first.',
  keyUnreadable: 'The agent key in {path} could not be read, so the binding was not checked.',
  keyUndecryptable:
    'The agent key in {path} exists but cannot be decrypted. Do not run "ttt-agent init": it would replace the key.',
  bindingUnreadable: 'The binding file in {path} could not be read. Status: not valid.',
  protection: 'protection: {level}',
  remedyAcl: 'Fix: the key store is not limited to your user and SYSTEM. Run "ttt-agent protect".',
  remedyKeyFile: 'Fix: the key file is not encrypted. Run "ttt-agent protect".',
  remedyWorkspace: 'Fix: the key store is inside an agent workspace. Move it and set TTT_AGENT_STORE.',
} as const;

/** Replaces `{name}` placeholders. Unknown names are left as they are. */
export function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
}
