// `ttt-pay mandate <receive|import>`: picks the subcommand.
import type { CommandHandler } from './dispatch.js';
import { MANDATE_MESSAGES } from './mandate-intake.js';
import { mandateImportCommand } from './mandate-import.js';
import { mandateReceiveCommand } from './mandate-receive.js';

export const mandateCommand: CommandHandler = async (args, io) => {
  const [sub, ...rest] = args;
  if (sub === 'receive') return mandateReceiveCommand(rest, io);
  if (sub === 'import') return mandateImportCommand(rest, io);
  io.stderr(MANDATE_MESSAGES.usage);
  return 2;
};
