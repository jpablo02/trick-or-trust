import fc from 'fast-check';
import { describe, it } from 'vitest';
import { verifyAcl, type Ace } from './acl.js';

const USER = 'DESKTOP-1\\Alice';
const SYSTEM = 'NT AUTHORITY\\SYSTEM';

const principals = [
  USER,
  USER.toUpperCase(),
  SYSTEM,
  SYSTEM.toLowerCase(),
  'BUILTIN\\Administrators',
  'BUILTIN\\Administradores',
  'BUILTIN\\Administratoren',
  'DESKTOP-1\\Bob',
  'Everyone',
  'BUILTIN\\Users',
];

const isUser = (p: string): boolean => p.toLowerCase() === USER.toLowerCase();
const isSystem = (p: string): boolean => p.toLowerCase() === SYSTEM.toLowerCase();

const aceArb: fc.Arbitrary<Ace> = fc
  .record({
    principal: fc.constantFrom(...principals),
    full: fc.boolean(),
    deny: fc.boolean(),
    inherited: fc.boolean(),
    extra: fc.subarray(['OI', 'CI', 'R', 'M', 'RX']),
  })
  .map(({ principal, full, deny, inherited, extra }) => {
    const flags = new Set<string>(extra);
    if (full) flags.add('F');
    if (deny) flags.add('DENY');
    if (inherited) flags.add('I');
    return { principal, flags };
  });

// Bias towards the interesting case: both principals present and Full.
const goodAce = (principal: string): Ace => ({ principal, flags: new Set(['OI', 'CI', 'F']) });
const goodDirArb = fc.constantFrom([goodAce(USER), goodAce(SYSTEM)], [goodAce(SYSTEM), goodAce(USER)]);

const dirArb = fc.oneof(fc.array(aceArb, { maxLength: 6 }), goodDirArb);
const filesArb = fc.array(fc.oneof(fc.array(aceArb, { maxLength: 4 }), goodDirArb), { maxLength: 3 });

/** Independent oracle for the verdict. */
function expected(dir: readonly Ace[], files: readonly (readonly Ace[])[]): boolean {
  const all = [dir, ...files];
  const everyEntryOk = all.every((aces) =>
    aces.every(
      (a) =>
        (isUser(a.principal) || isSystem(a.principal)) && a.flags.has('F') && !a.flags.has('DENY'),
    ),
  );
  const dirHasBoth = dir.some((a) => isUser(a.principal)) && dir.some((a) => isSystem(a.principal));
  const dirInherited = dir.some((a) => a.flags.has('I'));
  return everyEntryOk && dirHasBoth && !dirInherited;
}

describe('verifyAcl verdict', () => {
  // Feature: agent-key-store-protection, Property 5: ACL verdict is exactly the two principals with Full control
  it('accepts iff only the current user and SYSTEM hold Full allow entries, with no inheritance on the directory', () => {
    // **Validates: Requirements 3.1**
    fc.assert(
      fc.property(dirArb, filesArb, (dir, files) => {
        const verdict = verifyAcl({ dir, files, userName: USER, systemName: SYSTEM });
        return verdict.ok === expected(dir, files);
      }),
      { numRuns: 500 },
    );
  });
});
