export type ParsedArgs = { readonly online: boolean } | { readonly usage: true };

const ONLINE_FLAG = '--online';

/**
 * Accepts no arguments or exactly `--online`. Anything else is a usage result.
 * The rejected argument is never returned, so it cannot be echoed.
 */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  if (argv.length === 0) return { online: false };
  if (argv.length === 1 && argv[0] === ONLINE_FLAG) return { online: true };
  return { usage: true };
}
