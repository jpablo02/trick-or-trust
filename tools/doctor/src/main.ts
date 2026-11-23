/**
 * Edge: runs the Doctor when imported by bin/doctor.mjs. The only file (with real-ports.ts)
 * that touches process.exit. Logic lives in run.ts.
 */
import { fileURLToPath } from 'node:url';
import { createAgentStatusPort } from './agent-status.js';
import { createRealPorts } from './real-ports.js';
import { MESSAGES } from './safe.js';
import { run } from './run.js';

// dist/main.js -> dist -> tools/doctor -> tools -> checkout root (never the cwd)
const root = fileURLToPath(new URL('../../../', import.meta.url));

async function main(): Promise<void> {
  try {
    const code = await run({
      argv: process.argv.slice(2),
      root,
      ports: createRealPorts(createAgentStatusPort()),
      out: (line) => void process.stdout.write(`${line}\n`),
      err: (line) => void process.stderr.write(`${line}\n`),
    });
    process.exit(code);
  } catch {
    process.stderr.write(`${MESSAGES.unexpected}\n`);
    process.exit(1);
  }
}

await main();
