export interface GitHubProfile {
  login: string;
  name: string | null;
}

export interface GitHubClient {
  authorizeUrl(state: string, redirectUri: string): string;
  /** Exchanges the code, reads the profile and drops the access token before returning. */
  fetchProfile(code: string, redirectUri: string): Promise<GitHubProfile>;
}

/** Thrown when GitHub returns an error, denies access or is unreachable. Never carries tokens. */
export class GitHubError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitHubError';
  }
}

export const GITHUB_TIMEOUT_MS = 5000;
export const MAX_NAME_LENGTH = 256;

const AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const TOKEN_URL = 'https://github.com/login/oauth/access_token';
const USER_URL = 'https://api.github.com/user';

export type VerifiedNameResult = { ok: true; value: string } | { ok: false; error: 'empty_name' | 'name_too_long' };

/** Trimmed display name, else trimmed login, else failure. Names over 256 characters are rejected. */
export function deriveVerifiedName(profile: GitHubProfile): VerifiedNameResult {
  const name = typeof profile.name === 'string' ? profile.name.trim() : '';
  const login = typeof profile.login === 'string' ? profile.login.trim() : '';
  const chosen = name !== '' ? name : login;
  if (chosen === '') return { ok: false, error: 'empty_name' };
  if (chosen.length > MAX_NAME_LENGTH) return { ok: false, error: 'name_too_long' };
  return { ok: true, value: chosen };
}

export interface GitHubClientOptions {
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function createGitHubClient(opts: GitHubClientOptions): GitHubClient {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? GITHUB_TIMEOUT_MS;

  async function request(url: string, init: RequestInit): Promise<unknown> {
    let res: Response;
    try {
      res = await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new GitHubError('GitHub is unreachable');
    }
    if (!res.ok) throw new GitHubError(`GitHub returned status ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw new GitHubError('GitHub returned an invalid response');
    }
  }

  return {
    authorizeUrl(state, redirectUri) {
      const u = new URL(AUTHORIZE_URL);
      u.searchParams.set('client_id', opts.clientId);
      u.searchParams.set('redirect_uri', redirectUri);
      u.searchParams.set('state', state);
      u.searchParams.set('scope', 'read:user');
      return u.toString();
    },

    async fetchProfile(code, redirectUri) {
      // The access token lives only in this local variable and is never returned or logged.
      const tokenBody = (await request(TOKEN_URL, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: opts.clientId,
          client_secret: opts.clientSecret,
          code,
          redirect_uri: redirectUri,
        }),
      })) as { access_token?: unknown; error?: unknown } | null;
      const accessToken = tokenBody?.access_token;
      if (typeof accessToken !== 'string' || accessToken === '') {
        throw new GitHubError('GitHub denied access');
      }

      const user = (await request(USER_URL, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${accessToken}`,
          'User-Agent': 'trick-or-trust-registry',
        },
      })) as { login?: unknown; name?: unknown } | null;
      if (user === null || typeof user !== 'object' || typeof user.login !== 'string') {
        throw new GitHubError('GitHub returned an invalid profile');
      }
      return { login: user.login, name: typeof user.name === 'string' ? user.name : null };
    },
  };
}
