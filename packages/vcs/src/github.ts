import type {
  ChangedFile,
  ChangedFileStatus,
  PrRef,
  PullRequest,
  RepoRef,
  VcsProvider,
} from '@crex/core';
import { Octokit } from '@octokit/core';
import { paginateRest } from '@octokit/plugin-paginate-rest';
import { restEndpointMethods } from '@octokit/plugin-rest-endpoint-methods';
import { retry } from '@octokit/plugin-retry';
import { throttling, type ThrottlingOptions } from '@octokit/plugin-throttling';
import { RequestError } from '@octokit/request-error';

const CrexOctokit = Octokit.plugin(restEndpointMethods, paginateRest, throttling, retry);
type CrexOctokit = InstanceType<typeof CrexOctokit>;

export interface GitHubProviderOptions {
  token: string;
  /** REST API root: `https://api.github.com`, or `https://HOST/api/v3` on GitHub Enterprise Server. */
  baseUrl?: string;
  /**
   * Request throttling and retries on rate limits and server errors. On by default; tests turn
   * it off because it spaces writes seconds apart and retries with backoff.
   */
  throttleAndRetry?: boolean;
}

/** A GitHub API call failed. The message names the request and the status. */
export class GitHubError extends Error {
  override readonly name = 'GitHubError';
  constructor(
    message: string,
    readonly status: number | undefined,
  ) {
    super(message);
  }
}

export const GITHUB_API_URL = 'https://api.github.com';

/** The GitHub adapter of the VCS port. Octokit stays inside; only domain types come out. */
export function createGitHubProvider(options: GitHubProviderOptions): VcsProvider {
  const octokit = createOctokit(options);

  return {
    kind: 'github',

    async getPullRequest(pr: PrRef): Promise<PullRequest> {
      const { data } = await call(() =>
        octokit.rest.pulls.get({
          owner: pr.repo.owner,
          repo: pr.repo.name,
          pull_number: pr.number,
        }),
      );
      return {
        ref: pr,
        title: data.title,
        description: data.body ?? '',
        author: data.user.login,
        isDraft: data.draft ?? false,
        baseSha: data.base.sha,
        headSha: data.head.sha,
        isFork: data.head.repo?.full_name !== data.base.repo.full_name,
      };
    },

    async getChangedFiles(pr: PrRef): Promise<ChangedFile[]> {
      const files = await call(() =>
        octokit.paginate(octokit.rest.pulls.listFiles, {
          owner: pr.repo.owner,
          repo: pr.repo.name,
          pull_number: pr.number,
          per_page: 100,
        }),
      );
      return files.map((file) => ({
        path: file.filename,
        ...(file.previous_filename ? { previousPath: file.previous_filename } : {}),
        status: toStatus(file.status),
        patch: file.patch ?? null,
      }));
    },

    async getFile(repo: RepoRef, path: string, sha: string): Promise<string | null> {
      try {
        const { data } = await octokit.rest.repos.getContent({
          owner: repo.owner,
          repo: repo.name,
          path,
          ref: sha,
        });
        if (Array.isArray(data) || data.type !== 'file' || !('content' in data)) return null;
        return Buffer.from(data.content, 'base64').toString('utf8');
      } catch (error) {
        if (error instanceof RequestError && error.status === 404) return null;
        throw toGitHubError(error);
      }
    },
  };
}

function createOctokit({
  token,
  baseUrl,
  throttleAndRetry = true,
}: GitHubProviderOptions): CrexOctokit {
  const throttle: ThrottlingOptions = {
    enabled: throttleAndRetry,
    // Retry once after the primary rate limit resets; give up on secondary limits.
    onRateLimit: (_retryAfter, _options, _octokit, retryCount) => retryCount < 1,
    onSecondaryRateLimit: () => false,
  };
  return new CrexOctokit({
    auth: token,
    baseUrl: (baseUrl ?? GITHUB_API_URL).replace(/\/+$/, ''),
    userAgent: 'crex',
    throttle,
    retry: { enabled: throttleAndRetry, retries: 2 },
  });
}

async function call<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    throw toGitHubError(error);
  }
}

function toGitHubError(error: unknown): unknown {
  if (!(error instanceof RequestError)) return error;
  const { method, url } = error.request;
  const detail =
    typeof error.response?.data === 'object' &&
    error.response.data !== null &&
    'message' in error.response.data
      ? String(error.response.data.message)
      : error.message;
  return new GitHubError(
    `GitHub API request ${method} ${new URL(url).pathname} failed with status ${error.status}: ${detail}`,
    error.status,
  );
}

function toStatus(status: string): ChangedFileStatus {
  switch (status) {
    case 'added':
    case 'removed':
    case 'renamed':
      return status;
    default:
      // modified, changed, copied, unchanged
      return 'modified';
  }
}
