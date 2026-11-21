// Property 48: a fatal error at any point of runGuard denies with a short fixed reason and exits 2.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { denyReason } from '../core/deny.js';
import type { Fs, GuardDeps, Network, Stdin } from '../deps.js';
import { runGuard } from '../guard.js';
import { CHAOS_ENV, CHAOS_SENSITIVE_CALL, createTestWorld, ExitSignal } from '../testing/index.js';

const MARK = 'LEAKME';

class Weird {
  toString(): string {
    throw new Error(`${MARK}-toString`);
  }
}

/** Everything a program can throw, with text that must never reach stderr. */
const arbPlain: fc.Arbitrary<unknown> = fc.oneof(
  fc.string({ minLength: 1, maxLength: 80 }).map((s) => `${MARK}-${s}`),
  fc.integer(),
  fc.double({ noNaN: false }),
  fc.bigInt(),
  fc.boolean(),
  fc.constantFrom(undefined, null),
  fc.string({ maxLength: 30 }).map((s) => Symbol(`${MARK}-${s}`)),
  fc.string({ maxLength: 40 }).map((s) => new Error(`${MARK} Bearer ${s}`)),
  fc.string({ maxLength: 40 }).map((s) => Object.assign(new TypeError(`${MARK}-${s}`), { token: `${MARK}-tok` })),
  fc.string({ maxLength: 40 }).map((s) => ({ password: `${MARK}-${s}`, message: `${MARK}-${s}` })),
  fc.array(fc.string({ maxLength: 10 }).map((s) => `${MARK}-${s}`), { maxLength: 4 }),
  fc.constant(new Weird()),
  fc.constant(Object.create(null) as unknown),
  fc.constant({
    get message(): string {
      throw new Error(`${MARK}-getter`);
    },
    get stack(): string {
      throw new Error(`${MARK}-getter`);
    },
    toString(): string {
      throw new Error(`${MARK}-toString`);
    },
  }),
);

/** Boxed so fast-check never probes a hostile proxy itself. */
const arbThrown: fc.Arbitrary<{ value: unknown }> = fc.oneof(
  arbPlain.map((value) => ({ value })),
  fc.nat().map(() => ({
    value: new Proxy(
      {},
      {
        get(): never {
          throw new Error(`${MARK}-proxy`);
        },
        has(): never {
          throw new Error(`${MARK}-proxy`);
        },
        ownKeys(): never {
          throw new Error(`${MARK}-proxy`);
        },
      },
    ) as unknown,
  })),
);

type Point = 'clock' | 'stdin' | 'exists' | 'readFile' | 'net';
const arbPoint = fc.constantFrom<Point>('clock', 'stdin', 'exists', 'readFile', 'net');

describe('fatal handlers', () => {
  // Feature: guard, Property 48: Fatal handlers always deny with a short reason
  // **Validates: Requirements 11.7, 11.11, 11.12, 20.17**
  it('deny with a short fixed reason and exit 2, never 0, wherever the fatal strikes', async () => {
    await fc.assert(
      fc.asyncProperty(arbThrown, arbPoint, async ({ value }, point) => {
        const world = createTestWorld({ stdin: CHAOS_SENSITIVE_CALL, proc: { env: CHAOS_ENV, argv: ['--assume-sensitive'] } });
        const { proc } = world;
        let fired = false;
        const fire = (): void => {
          if (fired) return;
          fired = true;
          proc.triggerFatal(value);
        };

        const stdin: Stdin = {
          chunks() {
            if (point === 'stdin') fire();
            return world.stdin.chunks();
          },
        };
        const fs: Fs = {
          ...world.fs,
          readFile: (p, max) => {
            if (point === 'readFile') fire();
            return world.fs.readFile(p, max);
          },
          exists: (p) => {
            if (point === 'exists') fire();
            return world.fs.exists(p);
          },
        };
        const net: Network = {
          request: (req) => {
            if (point === 'net') fire();
            return world.net.request(req);
          },
        };
        const clock = {
          now: () => {
            if (point === 'clock') fire();
            return world.clock.now();
          },
          sleep: world.clock.sleep.bind(world.clock),
        };
        const deps: GuardDeps = { ...world.deps, clock, net, fs, stdin };

        let code: number | undefined;
        try {
          code = await runGuard(deps);
        } catch (e) {
          if (!(e instanceof ExitSignal)) throw e;
          code = e.code;
        }

        // The handler was registered before the first read, so the earliest points always fire.
        if (point === 'clock' || point === 'stdin') expect(fired).toBe(true);
        expect(code).toBe(2);
        expect(proc.exits.includes(0)).toBe(false);
        if (fired) {
          expect(proc.exits.length).toBeGreaterThan(0);
          expect(proc.exits[0]).toBe(2);
          expect(proc.stderrText[0]).toBe(`${denyReason('internal_error')}\n`);
        }
        for (const line of proc.stderrText) {
          expect(line.trimEnd().length).toBeLessThanOrEqual(160);
          expect(line).not.toContain(MARK);
        }
        expect(proc.stdoutText).toEqual([]);
      }),
      { numRuns: 150 },
    );
  }, 120_000);

  it('denyReason(internal_error) is at most 160 characters', () => {
    expect(denyReason('internal_error').length).toBeLessThanOrEqual(160);
  });
});
