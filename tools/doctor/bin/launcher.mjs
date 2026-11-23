// Launcher logic for the Doctor. No check logic lives here.

export const BUILD_FIRST_LINE = 'Run "pnpm build" first.';

/**
 * Loads the built Doctor entry point (dist/main.js runs and exits by itself).
 * When the build output is missing or cannot be resolved, prints the fixed
 * line to stderr and returns exit code 1. Returns 0 when the import succeeds.
 *
 * @param {{ distUrl: string, writeErr: (text: string) => void }} options
 * @returns {Promise<number>}
 */
export async function launch({ distUrl, writeErr }) {
  try {
    await import(distUrl);
    return 0;
  } catch (error) {
    if (error && error.code === 'ERR_MODULE_NOT_FOUND') {
      writeErr(`${BUILD_FIRST_LINE}\n`);
      return 1;
    }
    throw error;
  }
}
