import type { Fs } from '../deps.js';
import { parseEnvFile } from './env-file.js';
import { hasGitSegment, isAbsolutePath, joinPath, selfAndAncestors } from './paths.js';
import { ENV_FILE_VAR, MAX_ENV_FILE_BYTES, type ConfigResult } from './types.js';

export interface EnvSources {
  /** Values parsed from the Guard_Env_File (empty when the file is missing). */
  readonly fileValues: Readonly<Record<string, string>>;
  /** Every non-empty value read from the file. Pass these to `redact`. */
  readonly secrets: readonly string[];
}

export interface LoadEnvSourcesInput {
  fs: Pick<Fs, 'readFile' | 'exists' | 'cwd' | 'homedir' | 'platform'>;
  env: (name: string) => string | undefined;
}

const DEFAULT_RELATIVE = ['.trick-or-trust', 'guard.env'];

function envFilePath(input: LoadEnvSourcesInput): string {
  const platform = input.fs.platform();
  const given = input.env(ENV_FILE_VAR);
  if (given !== undefined && given !== '') {
    return isAbsolutePath(given, platform) ? given : joinPath(input.fs.cwd(), given, platform);
  }
  let path = input.fs.homedir();
  for (const part of DEFAULT_RELATIVE) path = joinPath(path, part, platform);
  return path;
}

/** Req 13.8 to 13.11: locate, refuse inside a Git work tree, read and parse the Guard_Env_File. */
export async function loadEnvSources(input: LoadEnvSourcesInput): Promise<ConfigResult<EnvSources>> {
  const platform = input.fs.platform();
  const path = envFilePath(input);
  const inRepo: ConfigResult<EnvSources> = { ok: false, error: { code: 'env_file_in_repo' } };
  const invalid: ConfigResult<EnvSources> = { ok: false, error: { code: 'env_file_invalid' } };

  if (hasGitSegment(path, platform)) return inRepo;
  try {
    // The first entry is the file itself, which is not a directory, so start at its parent.
    for (const dir of selfAndAncestors(path, platform).slice(1)) {
      if (await input.fs.exists(joinPath(dir, '.git', platform))) return inRepo;
    }
  } catch {
    return invalid; // fail closed: the location could not be checked
  }

  let text: string;
  try {
    if (!(await input.fs.exists(path))) return { ok: true, value: { fileValues: {}, secrets: [] } };
    text = await input.fs.readFile(path, MAX_ENV_FILE_BYTES);
  } catch {
    return invalid;
  }
  const parsed = parseEnvFile(text);
  if (!parsed.ok) return parsed;
  const secrets = Object.values(parsed.value).filter((v) => v !== '');
  return { ok: true, value: { fileValues: parsed.value, secrets } };
}
