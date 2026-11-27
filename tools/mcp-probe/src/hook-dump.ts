// Probe hook command: appends what a Kiro/Crew hook receives to a JSONL file.
// Never prints, never throws, always exits 0 (so it can never block a tool call).
import { appendFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const MAX_STDIN_CHARS = 64 * 1024;
const LABEL_PATTERN = /^[A-Za-z0-9-]+$/;

export interface DumpHookInput {
  label: string | undefined;
  stdinText: string;
  event: string | undefined;
  tempDir: string;
  now: () => number;
}

/** Appends one line to `<tempDir>/ttt-probe/hook-<label>.jsonl`. Returns true if a line was written. */
export function dumpHook(input: DumpHookInput): boolean {
  try {
    const { label, stdinText, event, tempDir, now } = input;
    if (typeof label !== "string" || !LABEL_PATTERN.test(label)) return false;
    const dir = join(tempDir, "ttt-probe");
    mkdirSync(dir, { recursive: true });
    const text = typeof stdinText === "string" ? stdinText : "";
    const line = JSON.stringify({
      at: new Date(now()).toISOString(),
      event: event ?? null,
      stdin: text.slice(0, MAX_STDIN_CHARS),
    });
    appendFileSync(join(dir, `hook-${label}.jsonl`), `${line}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}

async function readStdin(): Promise<string> {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
    return Buffer.concat(chunks).toString("utf8");
  } catch {
    return "";
  }
}

async function main(): Promise<void> {
  const stdinText = await readStdin();
  dumpHook({
    label: process.argv[2],
    stdinText,
    event: process.env["KIROCREW_HOOK_EVENT"],
    tempDir: tmpdir(),
    now: Date.now,
  });
  process.exit(0);
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  void main();
}
