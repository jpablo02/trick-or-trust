import { MAX_ENV_FILE_BYTES, type ConfigResult } from './types.js';

const LINE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    if ((first === '"' || first === "'") && value[value.length - 1] === first) return value.slice(1, -1);
  }
  return value;
}

/**
 * Parses a Guard_Env_File. Any line that is not `NAME=value`, a `#` comment or blank makes the whole
 * file invalid. The error never carries a line or a value.
 */
export function parseEnvFile(text: string): ConfigResult<Record<string, string>> {
  const invalid: ConfigResult<Record<string, string>> = { ok: false, error: { code: 'env_file_invalid' } };
  if (Buffer.byteLength(text, 'utf8') > MAX_ENV_FILE_BYTES) return invalid;
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const raw of body.split('\n')) {
    const line = raw.replace(/\r$/, '').trim();
    if (line === '' || line.startsWith('#')) continue;
    const m = LINE.exec(line);
    if (m === null) return invalid;
    out[m[1] as string] = unquote((m[2] as string).trim());
  }
  return { ok: true, value: { ...out } };
}
