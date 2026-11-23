import { describe, expect, it } from 'vitest';
import { MAX_STDOUT_BYTES, createProcessRunner } from './runner.js';

const node = process.execPath;
const runner = createProcessRunner();

describe('createProcessRunner', () => {
  it('passes stdin input and returns stdout with code 0', async () => {
    const r = await runner.run(node, ['-e', 'process.stdin.pipe(process.stdout)'], { input: 'hello', timeoutMs: 10_000 });
    expect(r).toEqual({ code: 0, stdout: 'hello', timedOut: false });
  });

  it('passes arguments verbatim without a shell', async () => {
    const r = await runner.run(node, ['-e', 'process.stdout.write(process.argv[1])', 'a b & c'], { timeoutMs: 10_000 });
    expect(r.stdout).toBe('a b & c');
  });

  it('reports a non-zero exit code', async () => {
    const r = await runner.run(node, ['-e', 'process.exit(3)'], { timeoutMs: 10_000 });
    expect(r).toEqual({ code: 3, stdout: '', timedOut: false });
  });

  it('reports a timeout without rejecting', async () => {
    const r = await runner.run(node, ['-e', 'setTimeout(()=>{},60000)'], { timeoutMs: 300 });
    expect(r.code).toBeNull();
    expect(r.timedOut).toBe(true);
  });

  it('resolves with a failure when the executable is missing', async () => {
    const r = await runner.run('definitely-not-a-real-executable-xyz', [], { timeoutMs: 1000 });
    expect(r).toEqual({ code: null, stdout: '', timedOut: false });
  });

  it('caps stdout at 64 KiB and reports failure', async () => {
    const r = await runner.run(node, ['-e', 'process.stdout.write("x".repeat(200000))'], { timeoutMs: 10_000 });
    expect(r.code).toBeNull();
    expect(r.timedOut).toBe(false);
    expect(r.stdout.length).toBeLessThanOrEqual(MAX_STDOUT_BYTES);
  });
});
