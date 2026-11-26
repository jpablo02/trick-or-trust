import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";

/** Outside the repo on purpose: keys must never be committed. */
export const ENV_DIR = join(homedir(), ".trick-or-trust");
export const ENV_FILE = join(ENV_DIR, "x402-spike.env");

/** Minimal KEY=VALUE parser for the spike env file. */
export function loadEnvFile(path: string = ENV_FILE): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

export function requireVar(env: Record<string, string>, name: string): string {
  const v = env[name];
  if (!v) throw new Error(`Missing ${name} in ${ENV_FILE}`);
  return v;
}
