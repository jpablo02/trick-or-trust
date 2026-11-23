/**
 * Lenient dotenv parser for the app env files (Registry, Wallet, Relay).
 * Skips blanks and comments, accepts an `export ` prefix, splits on the first `=`,
 * removes one pair of matching quotes. Never throws and never returns a raw line.
 */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const rawLine of String(text).split(/\r?\n/)) {
      let line = rawLine.trim();
      if (line === '' || line.startsWith('#')) continue;
      if (/^export\s+/.test(line)) line = line.replace(/^export\s+/, '');
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(key)) continue;
      out[key] = unquote(line.slice(eq + 1).trim());
    }
  } catch {
    return out;
  }
  return out;
}

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    if ((first === '"' || first === "'") && value[value.length - 1] === first) {
      return value.slice(1, -1);
    }
  }
  return value;
}
