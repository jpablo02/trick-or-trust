import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Development hooks in the repo's own .kiro/hooks folder. They are not the Trick or Trust Guard.
const here = path.dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = path.resolve(here, '..', '..', '..', '.kiro', 'hooks');

type ShellHook = {
  name: string;
  trigger: string;
  matcher: string;
  action: { type: string; command: string };
  timeout: number;
  enabled: boolean;
};

/** Loads a hook file and checks its shape: an enabled PreToolUse command hook on shell tools. */
const loadCommand = (file: string): string => {
  const doc = JSON.parse(readFileSync(path.join(HOOKS_DIR, file), 'utf8')) as { version: string; hooks: ShellHook[] };
  expect(doc.version).toBe('v1');
  expect(doc.hooks).toHaveLength(1);
  const hook = doc.hooks[0] as ShellHook;
  expect(hook.trigger).toBe('PreToolUse');
  expect(hook.matcher).toBe('shell');
  expect(hook.action.type).toBe('command');
  expect(hook.enabled).toBe(true);
  return hook.action.command;
};

/** Runs a hook command as Kiro does: the event JSON on stdin, and the exit code is the decision (2 blocks). */
const exitCode = (command: string, stdin: string): number | null =>
  spawnSync(command, { input: stdin, shell: true, encoding: 'utf8', timeout: 20_000 }).status;

const shellEvent = (toolInput: unknown): string =>
  JSON.stringify({
    hook_event_name: 'PreToolUse',
    cwd: HOOKS_DIR,
    session_id: 'test',
    tool_name: 'execute_pwsh',
    tool_input: toolInput,
  });

describe('development hooks in .kiro/hooks', () => {
  it('blocks force pushes and npx, which is not allowed here; allows plain git push and pnpm; fails closed', () => {
    const forcePush = loadCommand('block-force-push.json');
    const npxHook = loadCommand('block-npx.json'); // the npx hook; npx is not allowed here

    const pushCases: Array<[string, number]> = [
      ['git push --force origin main', 2],
      ['git push --force-with-lease origin main', 2],
      ['git push -f origin main', 2],
      ['git push', 0],
      ['git push origin feat-f', 0],
    ];
    for (const [command, expected] of pushCases) {
      expect({ command, status: exitCode(forcePush, shellEvent({ command })) }).toEqual({ command, status: expected });
    }

    const npxCases: Array<[string, number]> = [
      ['npx something', 2], // npx is not allowed in this repo
      ['pnpm exec something', 0],
      ['pnpm dlx something', 0],
    ];
    for (const [command, expected] of npxCases) {
      expect({ command, status: exitCode(npxHook, shellEvent({ command })) }).toEqual({ command, status: expected });
    }

    // The command text is read from any string in tool_input, so the argument name does not matter.
    expect(exitCode(forcePush, shellEvent({ cmd: 'git push --force' }))).toBe(2);
    // Fail closed: unreadable input and a shell event with no command text both block.
    expect(exitCode(forcePush, 'not json')).toBe(2);
    expect(exitCode(npxHook, shellEvent({}))).toBe(2);
  }, 60_000); // each case starts a Node process; the full suite runs in parallel
});
