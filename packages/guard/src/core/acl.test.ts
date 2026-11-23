import { describe, expect, it } from 'vitest';
import { parseIcaclsAces, parseWhoami, verifyAcl } from './acl.js';

const DIR = 'C:\\Users\\ana\\.trick-or-trust';
const USER = 'PC\\ana';
const SYSTEM = 'NT AUTHORITY\\SYSTEM';
const TAIL = '\nSuccessfully processed 1 files; Failed processing 0 files\n';

function icacls(...entries: string[]): string {
  const [first = '', ...rest] = entries;
  return `${DIR} ${first}\n${rest.map((e) => `                              ${e}`).join('\n')}\n${TAIL}`;
}

function verifyDir(text: string) {
  return verifyAcl({
    dir: parseIcaclsAces(text, DIR),
    files: [],
    userName: USER,
    systemName: SYSTEM,
  });
}

describe('parseIcaclsAces', () => {
  it('strips the path prefix, reads flags and stops at the blank line', () => {
    const aces = parseIcaclsAces(icacls(`${USER}:(OI)(CI)(F)`, `${SYSTEM}:(OI)(CI)(F)`), DIR);
    expect(aces.map((a) => a.principal)).toEqual([USER, SYSTEM]);
    expect([...(aces[0]?.flags ?? [])].sort()).toEqual(['CI', 'F', 'OI']);
  });
});

describe('verifyAcl with icacls samples', () => {
  it('accepts only the user and SYSTEM with full control', () => {
    const text = icacls(`${USER}:(OI)(CI)(F)`, `${SYSTEM}:(OI)(CI)(F)`);
    expect(verifyDir(text)).toEqual({ ok: true });
  });

  it('rejects a localized BUILTIN\\Administradores entry', () => {
    const text = icacls(
      `${USER}:(OI)(CI)(F)`,
      `${SYSTEM}:(OI)(CI)(F)`,
      'BUILTIN\\Administradores:(OI)(CI)(F)',
    );
    expect(verifyDir(text)).toEqual({ ok: false, reason: 'extra_principal' });
  });

  it('rejects an inherited entry on the directory', () => {
    const text = icacls(`${USER}:(I)(OI)(CI)(F)`, `${SYSTEM}:(I)(OI)(CI)(F)`);
    expect(verifyDir(text)).toEqual({ ok: false, reason: 'inherited_on_dir' });
  });

  it('rejects an extra user', () => {
    const text = icacls(`${USER}:(OI)(CI)(F)`, `${SYSTEM}:(OI)(CI)(F)`, 'PC\\bob:(OI)(CI)(R)');
    expect(verifyDir(text)).toEqual({ ok: false, reason: 'extra_principal' });
  });

  it('rejects a missing SYSTEM entry', () => {
    const text = icacls(`${USER}:(OI)(CI)(F)`);
    expect(verifyDir(text)).toEqual({ ok: false, reason: 'missing_principal' });
  });

  it('rejects a deny entry', () => {
    const text = icacls(`${USER}:(OI)(CI)(F)`, `${SYSTEM}:(OI)(CI)(F)`, `${USER}:(DENY)(WD)`);
    expect(verifyDir(text)).toEqual({ ok: false, reason: 'deny_entry' });
  });

  it('rejects an entry without full control', () => {
    const text = icacls(`${USER}:(OI)(CI)(M)`, `${SYSTEM}:(OI)(CI)(F)`);
    expect(verifyDir(text)).toEqual({ ok: false, reason: 'not_full' });
  });
});

describe('parseWhoami', () => {
  const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';

  it('reads the SID from valid csv output', () => {
    expect(parseWhoami(`"pc\\ana","${SID}"\r\n`)).toEqual({ sid: SID });
  });

  it('returns undefined for an invalid SID or shape', () => {
    expect(parseWhoami('"pc\\ana","not-a-sid"')).toBeUndefined();
    expect(parseWhoami('pc\\ana S-1-5-21-1')).toBeUndefined();
    expect(parseWhoami('')).toBeUndefined();
  });

  it('returns undefined when there are extra lines', () => {
    expect(parseWhoami(`"pc\\ana","${SID}"\n"pc\\bob","${SID}"\n`)).toBeUndefined();
    expect(parseWhoami(`WARNING: something\n"pc\\ana","${SID}"`)).toBeUndefined();
  });
});
