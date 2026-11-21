/** Path helpers that work on both POSIX and win32 paths, independent of the host platform. */

export type Platform = 'posix' | 'win32';

export function isAbsolutePath(path: string, platform: Platform): boolean {
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(path) || /^[\\/]{2}[^\\/]/.test(path);
  return path.startsWith('/');
}

export function joinPath(base: string, name: string, platform: Platform): string {
  const sep = platform === 'win32' ? '\\' : '/';
  const trimmed = base.replace(platform === 'win32' ? /[\\/]+$/ : /\/+$/, '');
  return `${trimmed}${sep}${name}`;
}

/** Returns the directories from `path` itself up to the root, each as a path string. */
export function selfAndAncestors(path: string, platform: Platform): string[] {
  const sepRe = platform === 'win32' ? /[\\/]+/ : /\/+/;
  const sep = platform === 'win32' ? '\\' : '/';
  let prefix = '';
  let rest = path;
  if (platform === 'win32') {
    const drive = /^([A-Za-z]:)[\\/]*/.exec(path);
    const unc = /^[\\/]{2}[^\\/]+[\\/]+[^\\/]+/.exec(path);
    if (drive !== null) {
      prefix = `${drive[1] as string}${sep}`;
      rest = path.slice(drive[0].length);
    } else if (unc !== null) {
      prefix = unc[0].replace(/[\\/]+/g, sep).replace(/^\\\\/, '\\\\');
      rest = path.slice(unc[0].length);
    }
  } else if (path.startsWith('/')) {
    prefix = '/';
    rest = path.replace(/^\/+/, '');
  }
  const segs = rest.split(sepRe).filter((s) => s !== '' && s !== '.');
  const out: string[] = [];
  for (let i = segs.length; i >= 0; i -= 1) {
    const joined = segs.slice(0, i).join(sep);
    out.push(i === 0 ? (prefix === '' ? '.' : prefix) : `${prefix}${joined}`);
  }
  return out;
}

export function hasGitSegment(path: string, platform: Platform): boolean {
  const sepRe = platform === 'win32' ? /[\\/]+/ : /\/+/;
  return path.split(sepRe).some((s) => (platform === 'win32' ? s.toLowerCase() : s) === '.git');
}
