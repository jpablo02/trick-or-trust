import { CONFIG_VARIABLES, VAR_WORKSPACE_ROOT } from './types.js';

/**
 * Merges the Guard_Env_File values with the process environment. The process environment wins
 * (Requirement 13.1). Empty values count as unset, except an empty process-environment TTT_WORKSPACE_ROOT. Only known variables are kept, and
 * `TTT_GUARD_ENV_FILE` never comes from the file it names.
 */
export function mergeConfigSources(
  fileValues: Readonly<Record<string, string>>,
  env: (name: string) => string | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of CONFIG_VARIABLES) {
    const fromEnv = env(name);
    // A set-but-empty TTT_WORKSPACE_ROOT must survive so it is rejected as workspace_invalid (Req 13.14).
    if (fromEnv !== undefined && (fromEnv !== '' || name === VAR_WORKSPACE_ROOT)) {
      out[name] = fromEnv;
      continue;
    }
    const fromFile = Object.prototype.hasOwnProperty.call(fileValues, name) ? fileValues[name] : undefined;
    if (fromFile !== undefined && fromFile !== '') out[name] = fromFile;
  }
  return out;
}
