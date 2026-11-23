// DPAPI edge: protects and unprotects data with the Windows user profile (scope CurrentUser) by
// running one fixed Windows PowerShell script through the injected ProcessRunner. The data goes
// only to the child's stdin and the result comes only from its stdout. A failure carries a fixed
// code and never any child output.
import type { Dpapi, DpapiErrorCode, DpapiResult, ProcessRunner } from './deps.js';

export const DPAPI_TIMEOUT_MS = 20000;
export const DPAPI_MAX_OUTPUT_BYTES = 64 * 1024;

const POWERSHELL_RELATIVE = '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function script(method: 'Protect' | 'Unprotect'): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$in = [Console]::In.ReadToEnd().Trim()',
    '$bytes = [Convert]::FromBase64String($in)',
    `$out = [System.Security.Cryptography.ProtectedData]::${method}($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    '[Console]::Out.Write([Convert]::ToBase64String($out))',
  ].join('\n');
}

function encode(text: string): string {
  return Buffer.from(text, 'utf16le').toString('base64');
}

const ENCODED = {
  Protect: encode(script('Protect')),
  Unprotect: encode(script('Unprotect')),
} as const;

const fail = (code: DpapiErrorCode): DpapiResult => ({ ok: false, code });

function validate(stdout: string): DpapiResult {
  const out = stdout.trim();
  if (out.length === 0 || out.length > DPAPI_MAX_OUTPUT_BYTES || !BASE64_RE.test(out)) {
    return fail('dpapi_bad_output');
  }
  return { ok: true, value: out };
}

export function createDpapi(runner: ProcessRunner, systemRoot: string | undefined): Dpapi {
  async function run(method: 'Protect' | 'Unprotect', input: string): Promise<DpapiResult> {
    if (systemRoot === undefined || systemRoot.trim() === '') return fail('dpapi_unsupported');
    const root = systemRoot.replace(/[\\/]+$/, '');
    try {
      const res = await runner.run(
        root + POWERSHELL_RELATIVE,
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', ENCODED[method]],
        { input, timeoutMs: DPAPI_TIMEOUT_MS },
      );
      if (res.timedOut) return fail('dpapi_timeout');
      if (res.code !== 0) return fail('dpapi_failed');
      return validate(res.stdout);
    } catch {
      return fail('dpapi_failed');
    }
  }
  return {
    protect: (plainBase64) => run('Protect', plainBase64),
    unprotect: (blobBase64) => run('Unprotect', blobBase64),
  };
}
