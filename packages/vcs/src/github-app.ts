import type { VcsProvider } from '@crex/core';
import { createAppAuth } from '@octokit/auth-app';
import { call, createGitHubProvider, createOctokit } from './github';

export interface GitHubAppOptions {
  appId: number | string;
  /** The App's private key in PEM. */
  privateKey: string;
  /** REST API root: `https://api.github.com`, or `https://HOST/api/v3` on GitHub Enterprise Server. */
  baseUrl?: string | undefined;
  /** Request throttling and retries, as in `createGitHubProvider`. On by default. */
  throttleAndRetry?: boolean;
  /** Receives problems that do not stop the review run. */
  warn?: (message: string) => void;
}

/** A GitHub App: its own identity, and an adapter of the VCS port for each installation. */
export interface GitHubApp {
  /**
   * The login the App writes as, `<slug>[bot]`, read from `GET /app` with the App's JWT. An
   * installation token can read neither `GET /app` nor `GET /user` (D62). Fails when GitHub
   * rejects the App ID or the private key.
   */
  botLogin(): Promise<string>;
  /**
   * The VCS port authenticated as one installation of the App. Installation tokens are created
   * on first use and cached until shortly before they expire, across all adapters of this App.
   */
  installation(installationId: number, options: { login: string }): VcsProvider;
}

export function createGitHubApp(options: GitHubAppOptions): GitHubApp {
  const { appId, privateKey, baseUrl, throttleAndRetry, warn } = options;
  // The App's own Octokit signs a JWT for App endpoints; `auth({ type: 'installation' })`
  // returns installation tokens from the auth library's cache.
  const appOctokit = createOctokit({
    baseUrl,
    throttleAndRetry,
    auth: { authStrategy: createAppAuth, auth: { appId, privateKey } },
  });

  const installationToken = async (installationId: number): Promise<string> => {
    const auth = (await call(() => appOctokit.auth({ type: 'installation', installationId }))) as {
      token: string;
    };
    return auth.token;
  };

  return {
    async botLogin() {
      const { data } = await call(() => appOctokit.rest.apps.getAuthenticated());
      if (!data?.slug) throw new Error('GitHub answered GET /app without the App slug.');
      return `${data.slug}[bot]`;
    },

    installation(installationId, { login }) {
      return createGitHubProvider({
        token: () => installationToken(installationId),
        baseUrl,
        login,
        ...(throttleAndRetry === undefined ? {} : { throttleAndRetry }),
        ...(warn ? { warn } : {}),
      });
    },
  };
}
