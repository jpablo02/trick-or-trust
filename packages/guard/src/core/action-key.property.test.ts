// Property 1: the action hash covers only executed content.
// **Validates: Requirements 2.1, 2.2**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { actionHash } from '../cooldown.js';
import { CWD_FIELDS, DESCRIPTIVE_FIELDS } from './action-key.js';
import type { ToolKind } from './classify.js';

const RUNS = { numRuns: 100 };

const arbWord = fc.stringMatching(/^[a-z0-9]{1,6}$/);
const arbWords = fc.array(arbWord, { minLength: 1, maxLength: 4 });
const arbOuter = fc.stringMatching(/^[ \t\n]{0,3}$/);
const arbGap = fc.stringMatching(/^[ \t\n]{1,3}$/);
const arbGaps = fc.array(arbGap, { minLength: 4, maxLength: 4 });
const arbValue = fc.string({ maxLength: 20 });
const arbCase = fc.constantFrom<(s: string) => string>(
  (s) => s,
  (s) => s.toUpperCase(),
  (s) => s.charAt(0).toUpperCase() + s.slice(1),
);
/** Any subset of the descriptive names in random case with random values. */
const arbDescriptive = fc
  .uniqueArray(fc.tuple(fc.constantFrom(...DESCRIPTIVE_FIELDS), arbCase, arbValue), {
    maxLength: 8,
    selector: ([name]) => name,
  })
  .map((items) => items.map(([name, toCase, value]) => [toCase(name), value] as const));
const arbCwdField = fc.constantFrom(...CWD_FIELDS);
const arbCwd = fc.stringMatching(/^[A-Za-z0-9_/.-]{1,12}$/);

const fromEntries = (entries: readonly (readonly [string, unknown])[]): Record<string, unknown> =>
  Object.fromEntries(entries);
const reversed = <T>(items: readonly T[]): T[] => [...items].reverse();
/** `words` joined with the given (non-empty) whitespace gaps. Its collapsed form is `words.join(' ')`. */
const spaced = (words: readonly string[], gaps: readonly string[]): string =>
  words.map((w, i) => (i === 0 ? w : `${gaps[i - 1] ?? ' '}${w}`)).join('');

/** One shell call for the given words: spacing, outer whitespace, descriptive fields and an optional cwd vary. */
const arbShellCall = (words: readonly string[], cwd: string | undefined) =>
  fc.tuple(arbGaps, arbOuter, arbOuter, arbDescriptive, arbCwdField, arbOuter).map(
    ([gaps, nameOuter, cmdOuter, desc, cwdField, cwdOuter]) => {
      const text = spaced(words, gaps);
      const entries: (readonly [string, unknown])[] = [['command', `${cmdOuter}${text}${cmdOuter}`], ...desc];
      if (cwd !== undefined) entries.push([cwdField, `${cwdOuter}${cwd}${cwdOuter}`]);
      return { toolName: `${nameOuter}${text}${nameOuter}`, entries };
    },
  );

const arbTwoCalls = fc
  .tuple(arbWords, fc.option(arbCwd, { nil: undefined }))
  .chain(([words, cwd]) => fc.tuple(arbShellCall(words, cwd), arbShellCall(words, cwd)));

describe('Property 1: same executed content, same hash', () => {
  it('shell by kind: whitespace, descriptive fields and key order do not matter', () => {
    fc.assert(
      fc.property(arbTwoCalls, ([one, two]) => {
        expect(actionHash('executeBash', fromEntries(one.entries), 'shell')).toBe(
          actionHash('executeBash', fromEntries(reversed(two.entries)), 'shell'),
        );
      }),
      RUNS,
    );
  });

  it('other tools: descriptive fields and key order do not matter', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<ToolKind>('other', 'file_write', 'read_only', 'sensitive'),
        fc.stringMatching(/^[A-Za-z][A-Za-z0-9_]{0,11}$/),
        fc.uniqueArray(fc.tuple(fc.stringMatching(/^f_[a-z]{1,6}$/), arbValue), {
          minLength: 1,
          maxLength: 4,
          selector: ([k]) => k,
        }),
        arbDescriptive,
        arbDescriptive,
        (kind, tool, executed, descA, descB) => {
          expect(actionHash(tool, fromEntries([...executed, ...descA]), kind)).toBe(
            actionHash(tool, fromEntries(reversed([...executed, ...descB])), kind),
          );
        },
      ),
      RUNS,
    );
  });
});

describe('Property 1: Crew-style shell calls (tool_name is the command text)', () => {
  it('whitespace variations of tool_name, command and descriptive fields give the same hash', () => {
    fc.assert(
      fc.property(arbTwoCalls, ([one, two]) => {
        // Within one call tool_name and tool_input.command carry the same inner spacing; only the outer whitespace differs.
        // The default kind comes from the tool name, so detection must work by shape.
        expect(actionHash(one.toolName, fromEntries(one.entries))).toBe(actionHash(two.toolName, fromEntries(two.entries)));
      }),
      RUNS,
    );
  });

  it('a different collapsed command or a different cwd gives a different hash', () => {
    fc.assert(
      fc.property(arbWords, arbWords, arbCwd, arbCwd, (wordsA, wordsB, cwdA, cwdB) => {
        fc.pre(wordsA.join(' ') !== wordsB.join(' '));
        fc.pre(cwdA !== cwdB);
        const call = (words: readonly string[], cwd?: string) => {
          const text = words.join(' ');
          return actionHash(text, cwd === undefined ? { command: text } : { command: text, cwd });
        };
        expect(call(wordsA)).not.toBe(call(wordsB));
        expect(call(wordsA, cwdA)).not.toBe(call(wordsA, cwdB));
        expect(call(wordsA, cwdA)).not.toBe(call(wordsA));
      }),
      RUNS,
    );
  });

  it('with kind shell the hash does not depend on tool_name', () => {
    fc.assert(
      fc.property(arbWords, fc.string({ maxLength: 30 }), arbDescriptive, (words, otherName, desc) => {
        const text = words.join(' ');
        const base = actionHash(text, { command: text }, 'shell');
        expect(actionHash(otherName, { command: text }, 'shell')).toBe(base);
        expect(actionHash(otherName, { command: text, ...fromEntries(desc) }, 'shell')).toBe(base);
      }),
      RUNS,
    );
  });
});

describe('Property 1: different executed content, different hash', () => {
  it('one changed element in a shell call (collapsed command or cwd) changes the hash', () => {
    fc.assert(
      fc.property(arbWords, arbWords, arbCwd, (wordsA, wordsB, cwd) => {
        fc.pre(wordsA.join(' ') !== wordsB.join(' '));
        const a = { command: wordsA.join(' '), cwd };
        const hash = (input: unknown) => actionHash('executeBash', input, 'shell');
        expect(hash(a)).not.toBe(hash({ ...a, command: wordsB.join(' ') }));
        expect(hash(a)).not.toBe(hash({ ...a, cwd: `${cwd}x` }));
      }),
      RUNS,
    );
  });

  it('one changed path, content, operation or other non-descriptive field changes the hash', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<ToolKind>('file_write', 'other', 'read_only'),
        fc.uniqueArray(fc.tuple(fc.constantFrom('path', 'content', 'operation', 'f_a', 'f_b', 'offset'), arbValue), {
          minLength: 1,
          maxLength: 5,
          selector: ([k]) => k,
        }),
        fc.nat(),
        arbDescriptive,
        (kind, entries, pick, desc) => {
          const index = pick % entries.length;
          const changed = entries.map(([k, v], i) => [k, i === index ? `${v}x` : v] as const);
          expect(actionHash('fs_write', fromEntries([...entries, ...desc]), kind)).not.toBe(
            actionHash('fs_write', fromEntries([...changed, ...desc]), kind),
          );
        },
      ),
      RUNS,
    );
  });

  it('a different tool name gives a different hash for a non-shell call', () => {
    expect(actionHash('toolA', { f_a: '1' }, 'other')).not.toBe(actionHash('toolB', { f_a: '1' }, 'other'));
  });
});
