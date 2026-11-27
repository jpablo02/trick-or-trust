import { start } from './index.js';

/**
 * Entry of the `start` script: the only file that reads `process.env`.
 * On a bad setting it prints the variable name only and exits with code 1.
 */
try {
  const running = await start(process.env);
  console.log(`Library listening on port ${running.port}`);
  const shutdown = (): void => {
    void running.close();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
} catch (error) {
  console.error(`Cannot start: ${error instanceof Error ? error.message : 'unknown'}`);
  process.exit(1);
}
