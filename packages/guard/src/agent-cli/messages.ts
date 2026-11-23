// Single message catalog for the Agent_CLI (Requirement 19). English, at most 120 characters per
// message excluding interpolations, and no banned words. The step is called "binding".
export { INIT_MESSAGES, STATUS_MESSAGES, fill } from './init-messages.js';
export { bindMessages } from './bind-messages.js';

export const CLI_MESSAGES = {
  unknownCommand: 'Error: unknown command "{command}". Run "ttt-agent --help" to see the commands.',
  unknownOption: 'Error: unknown or incomplete option "{option}". Run "ttt-agent --help" for usage.',
  relayMissing: 'Error: no Relay origin. Pass --relay <origin> or set TTT_RELAY_ORIGIN.',
  unexpectedArgument: 'Error: unexpected argument "{argument}". Run "ttt-agent --help" for usage.',
} as const;

export const HELP_LINES: readonly string[] = [
  'ttt-agent: give your agent a key and bind it to its Owner.',
  '',
  'Usage:',
  '  ttt-agent init                                  Create the agent key (once).',
  '  ttt-agent bind [--relay <origin>] [--owner <did:jwk>]',
  '                                                  Start the binding: show a QR code for the Wallet.',
  '  ttt-agent protect                               Encrypt the agent key for this Windows user.',
  '  ttt-agent status                                Show the agent identity, key protection and binding.',
  '  ttt-agent --help                                Show this help.',
  '',
  'Binding links this agent key to its Owner. The Owner signs it in the Wallet.',
  '',
  'Environment:',
  '  TTT_AGENT_STORE     Folder with the agent key and binding (default ~/.trick-or-trust/agent).',
  '  TTT_RELAY_ORIGIN    Relay origin used by "bind" when --relay is not given.',
];

export const HELP_TEXT = `${HELP_LINES.join('\n')}\n`;
