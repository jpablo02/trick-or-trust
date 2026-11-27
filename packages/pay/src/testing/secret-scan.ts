// Test support only: finds a private key in any common encoding in captured output (Property 20).
// Keys passed here are generated at run time by the test and are never printed.
import { vi } from 'vitest';

/** Every common text form of a `0x` hex private key. The hex forms are compared in lower case. */
export function encodingsOf(privateKey: string): { hex: string[]; exact: string[] } {
  const bare = privateKey.replace(/^0x/, '');
  const raw = Buffer.from(bare, 'hex');
  const text = Buffer.from(privateKey, 'utf8');
  const bareText = Buffer.from(bare, 'utf8');
  const forms = [raw, text, bareText].flatMap((buffer) => {
    const base64 = buffer.toString('base64');
    const base64url = buffer.toString('base64url');
    return [base64, base64.replace(/=+$/, ''), base64url];
  });
  const exact = [...new Set(forms)];
  const escaped = JSON.stringify(privateKey).slice(1, -1);
  const doubleEscaped = JSON.stringify(JSON.stringify(privateKey)).slice(1, -1);
  return {
    hex: [...new Set([privateKey.toLowerCase(), bare.toLowerCase(), escaped.toLowerCase(), doubleEscaped.toLowerCase()])],
    exact,
  };
}

export function containsSecret(haystack: string, privateKey: string): boolean {
  const { hex, exact } = encodingsOf(privateKey);
  const lower = haystack.toLowerCase();
  return hex.some((form) => lower.includes(form)) || exact.some((form) => haystack.includes(form));
}

/** Runs `run` while console and the process streams are captured; returns everything that was written. */
export async function captureOutput(run: () => Promise<void>): Promise<string> {
  const written: string[] = [];
  const record =
    () =>
    (...args: unknown[]): boolean => {
      written.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a) ?? String(a))).join(' '));
      return true;
    };
  const spies = [
    vi.spyOn(console, 'log').mockImplementation(record()),
    vi.spyOn(console, 'info').mockImplementation(record()),
    vi.spyOn(console, 'warn').mockImplementation(record()),
    vi.spyOn(console, 'error').mockImplementation(record()),
    vi.spyOn(console, 'debug').mockImplementation(record()),
    vi.spyOn(process.stdout, 'write').mockImplementation(record() as never),
    vi.spyOn(process.stderr, 'write').mockImplementation(record() as never),
  ];
  try {
    await run();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return written.join('\n');
}
