import { describe, expect, it } from 'vitest';
import { denyReason } from './core/deny.js';
import type { Process } from './deps.js';
import { installFatalHandlers } from './fatal.js';

class Exited extends Error {
  constructor(readonly code: number) {
    super('exit');
  }
}

function spyProc(opts: { stderrThrows?: boolean } = {}) {
  const calls: string[] = [];
  const handlers: ((e: unknown) => void)[] = [];
  const stderr: string[] = [];
  const exits: number[] = [];
  const proc: Process = {
    env: () => undefined,
    argv: () => [],
    onFatal: (h) => {
      calls.push('onFatal');
      handlers.push(h);
    },
    exit: (code) => {
      exits.push(code);
      throw new Exited(code);
    },
    stderr: (t) => {
      stderr.push(t);
      if (opts.stderrThrows) throw new Error('stderr closed');
    },
    stdout: () => {
      throw new Error('stdout must not be used');
    },
  };
  return { proc, calls, handlers, stderr, exits };
}

function fire(handler: (e: unknown) => void, value: unknown): void {
  try {
    handler(value);
  } catch (e) {
    if (!(e instanceof Exited)) throw e;
  }
}

const hostile = {
  get message(): string {
    throw new Error('getter read');
  },
  get stack(): string {
    throw new Error('getter read');
  },
  toString(): string {
    throw new Error('toString called');
  },
  valueOf(): never {
    throw new Error('valueOf called');
  },
};

const proxy = new Proxy(
  {},
  {
    get() {
      throw new Error('proxy get');
    },
    has() {
      throw new Error('proxy has');
    },
    ownKeys() {
      throw new Error('proxy ownKeys');
    },
  },
);

describe('installFatalHandlers', () => {
  it('registers onFatal exactly once, even when installed twice', () => {
    const s = spyProc();
    installFatalHandlers(s.proc);
    installFatalHandlers(s.proc);
    expect(s.calls).toEqual(['onFatal']);
  });

  it('writes the internal_error reason plus newline to stderr and exits 2', () => {
    const s = spyProc();
    installFatalHandlers(s.proc);
    fire(s.handlers[0]!, new Error('secret-token-123'));
    expect(s.stderr).toEqual([denyReason('internal_error') + '\n']);
    expect(s.exits).toEqual([2]);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['string', 'secret-token-123'],
    ['number', 42],
    ['symbol', Symbol('secret')],
    ['bigint', 10n],
    ['plain object', { password: 'hunter2' }],
    ['array', ['secret']],
    ['Error with secret', new Error('Bearer abc.def.ghi')],
    ['throwing getters and toString', hostile],
    ['throwing proxy', proxy],
    ['null-prototype object', Object.create(null)],
  ])('denies with the same fixed output for %s', (_name, value) => {
    const s = spyProc();
    installFatalHandlers(s.proc);
    fire(s.handlers[0]!, value);
    expect(s.stderr).toEqual([denyReason('internal_error') + '\n']);
    expect(s.exits).toEqual([2]);
    expect(s.stderr.join('')).not.toMatch(/secret|hunter2|Bearer|getter|toString|proxy/);
  });

  it('still exits 2 when writing to stderr fails', () => {
    const s = spyProc({ stderrThrows: true });
    installFatalHandlers(s.proc);
    expect(() => s.handlers[0]!(new Error('x'))).toThrow();
    expect(s.exits).toEqual([2]);
  });

  it('never exits 0 or 1', () => {
    const s = spyProc();
    installFatalHandlers(s.proc);
    for (const v of [undefined, 'x', hostile, new Error('e')]) fire(s.handlers[0]!, v);
    expect(s.exits.every((c) => c === 2)).toBe(true);
  });
});
