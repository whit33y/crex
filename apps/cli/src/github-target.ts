import type { PrRef } from '@crex/core';
import { GITHUB_API_URL, type GitHubProviderOptions } from '@crex/vcs';
import type { Env } from './cli';

/** How `crex review` reaches GitHub: the token, the API root and the login when known. */
export type GitHubConnection = Pick<GitHubProviderOptions, 'token' | 'baseUrl' | 'login'>;

/** Which pull request `crex review` works on and how it reaches GitHub. */
export interface GitHubReviewTarget {
  pr: PrRef;
  connection: GitHubConnection;
}

/** The environment lacks the GitHub token `crex review` needs. */
export class MissingTokenError extends Error {
  override readonly name = 'MissingTokenError';
}

/** The dedicated CRex token from CREX_VCS_TOKEN, if set. */
export function vcsToken(env: Env): string | undefined {
  return env.CREX_VCS_TOKEN?.trim() || undefined;
}

/** REST API root from `GITHUB_API_URL`; on GitHub Enterprise Server it points at the instance. */
export function githubApiUrl(env: Env): string {
  return env.GITHUB_API_URL || GITHUB_API_URL;
}

/** Local mode: the pull request from `--repo`/`--pr`, the token from CREX_VCS_TOKEN. */
export function localReviewTarget(pr: PrRef, env: Env): GitHubReviewTarget {
  const token = vcsToken(env);
  if (!token) throw new MissingTokenError('CREX_VCS_TOKEN is required for --repo/--pr mode.');
  return { pr, connection: { token, baseUrl: githubApiUrl(env) } };
}
