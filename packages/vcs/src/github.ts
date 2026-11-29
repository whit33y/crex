import type {
  ChangedFile,
  ChangedFileStatus,
  PrRef,
  Publication,
  PullRequest,
  RepoRef,
  StatusCheckResult,
  VcsProvider,
} from '@crex/core';
import { Octokit } from '@octokit/core';
import { paginateRest } from '@octokit/plugin-paginate-rest';
import { restEndpointMethods } from '@octokit/plugin-rest-endpoint-methods';
import { retry } from '@octokit/plugin-retry';
import { throttling, type ThrottlingOptions } from '@octokit/plugin-throttling';
import { RequestError } from '@octokit/request-error';
import type { EndpointOptions, RequestInterface, RequestParameters, Route } from '@octokit/types';

const CrexOctokit = Octokit.plugin(restEndpointMethods, paginateRest, throttling, retry);
type CrexOctokit = InstanceType<typeof CrexOctokit>;
type CommentId = NonNullable<
  Parameters<CrexOctokit['rest']['issues']['updateComment']>[0]
>['comment_id'];

/** Returns a current token on every request, e.g. a cached GitHub App installation token. */
export type TokenSource = () => Promise<string>;

export interface GitHubProviderOptions {
  /** A fixed token, or a source asked for one before every request. */
  token: string | TokenSource;
  /** REST API root: `https://api.github.com`, or `https://HOST/api/v3` on GitHub Enterprise Server. */
  baseUrl?: string | undefined;
  /**
   * Login behind the token when it is known up front, such as `github-actions[bot]` for the
   * Actions `GITHUB_TOKEN`. Without it the adapter asks `GET /user`; an installation token
   * cannot read that, and the adapter then takes the newest summary comment by a bot account.
   */
  login?: string;
  /**
   * Login to take when `GET /user` is not allowed, such as `github-actions[bot]` for a token
   * that may be the Actions `GITHUB_TOKEN` (D69). Without it the adapter takes the newest
   * summary comment by a bot account.
   */
  fallbackLogin?: string | undefined;
  /**
   * Request throttling and retries on rate limits and server errors. On by default; tests turn
   * it off because it spaces writes seconds apart and retries with backoff.
   */
  throttleAndRetry?: boolean;
  /** Receives problems that do not stop the review run. */
  warn?: (message: string) => void;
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

/** Hidden marker by which a later review run finds its summary comment. */
export const SUMMARY_COMMENT_MARKER = '<!-- crex:summary -->';

/** Name of the check run that carries the status check (D49). */
export const STATUS_CHECK_NAME = 'crex/review';

/** The GitHub adapter of the VCS port. Octokit stays inside; only domain types come out. */
export function createGitHubProvider(options: GitHubProviderOptions): VcsProvider {
  const { token, ...octokitOptions } = options;
  const octokit = createOctokit({
    ...octokitOptions,
    auth: typeof token === 'string' ? { auth: token } : { authStrategy: tokenSourceAuth(token) },
  });
  let identity: Promise<string | null> | undefined;
  /**
   * Login behind the token, or `null` when the token cannot read it (an installation token)
   * and there is no fallback login.
   */
  const authenticatedLogin = () =>
    (identity ??= options.login
      ? Promise.resolve(options.login)
      : whoAmI(octokit).then((login) => login ?? options.fallbackLogin ?? null));

  /** The id of the summary comment an earlier review run left under this identity, if any. */
  const findOwnSummaryComment = async (pr: PrRef) => {
    const comments = await call(() =>
      octokit.paginate(octokit.rest.issues.listComments, {
        owner: pr.repo.owner,
        repo: pr.repo.name,
        issue_number: pr.number,
        per_page: 100,
      }),
    );
    const marked = comments.filter((comment) => comment.body?.includes(SUMMARY_COMMENT_MARKER));
    if (marked.length === 0) return undefined;
    const me = await authenticatedLogin();
    if (me !== null) {
      return marked.find((comment) => comment.user?.login.toLowerCase() === me.toLowerCase())?.id;
    }
    // An installation token cannot read its own login, but it writes as a bot account.
    const newestByBot = marked.findLast((comment) => comment.user?.type === 'Bot');
    if (newestByBot) {
      options.warn?.(
        `Cannot tell which account the GitHub token belongs to (GET /user is not allowed), so CRex edits the newest summary comment written by a bot account (${newestByBot.user?.login}).`,
      );
    }
    return newestByBot?.id;
  };

  const writeSummaryComment = async (
    pr: PrRef,
    body: string,
    existingId: CommentId | undefined,
  ): Promise<void> => {
    const owner = pr.repo.owner;
    const repo = pr.repo.name;
    const markedBody = `${SUMMARY_COMMENT_MARKER}\n${body}`;
    if (existingId !== undefined) {
      await call(() =>
        octokit.rest.issues.updateComment({
          owner,
          repo,
          comment_id: existingId,
          body: markedBody,
        }),
      );
    } else {
      await call(() =>
        octokit.rest.issues.createComment({
          owner,
          repo,
          issue_number: pr.number,
          body: markedBody,
        }),
      );
    }
  };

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
        // The raw media type returns the file itself, up to 100 MB; the JSON form leaves the
        // content empty above 1 MB. A directory still comes back as a JSON listing.
        const { data } = await octokit.rest.repos.getContent({
          owner: repo.owner,
          repo: repo.name,
          path,
          ref: sha,
          mediaType: { format: 'raw' },
        });
        const body: unknown = data;
        if (typeof body === 'string') return body;
        if (body instanceof ArrayBuffer) return Buffer.from(body).toString('utf8');
        return null;
      } catch (error) {
        if (error instanceof RequestError && error.status === 404) return null;
        throw toGitHubError(error);
      }
    },

    async publish(pr: PrRef, publication: Publication): Promise<void> {
      // Everything that only reads, and so can fail without leaving a trace, goes first: an
      // error after the pull request review is posted would leave half a publication behind.
      const summaryCommentId = await findOwnSummaryComment(pr);
      if (publication.inlineComments.length > 0) {
        await call(() =>
          octokit.rest.pulls.createReview({
            owner: pr.repo.owner,
            repo: pr.repo.name,
            pull_number: pr.number,
            commit_id: publication.commitSha,
            // Always COMMENT: CRex never approves or requests changes (D37). Leaving the event
            // out would create a pending review instead.
            event: 'COMMENT',
            body: `CRex left ${publication.inlineComments.length} inline comment(s); the summary comment has the rest.`,
            comments: publication.inlineComments.map((comment) => ({
              path: comment.path,
              line: comment.endLine,
              side: 'RIGHT' as const,
              ...(comment.startLine < comment.endLine
                ? { start_line: comment.startLine, start_side: 'RIGHT' as const }
                : {}),
              body: comment.body,
            })),
          }),
        );
      }
      await writeSummaryComment(pr, publication.summaryComment, summaryCommentId);
    },

    async upsertSummaryComment(pr: PrRef, body: string): Promise<void> {
      await writeSummaryComment(pr, body, await findOwnSummaryComment(pr));
    },

    // A check run; only a GitHub App may create one (D66).
    async startStatusCheck(repo: RepoRef, sha: string): Promise<string> {
      const { data } = await call(() =>
        octokit.rest.checks.create({
          owner: repo.owner,
          repo: repo.name,
          name: STATUS_CHECK_NAME,
          head_sha: sha,
          status: 'in_progress',
          started_at: new Date().toISOString(),
        }),
      );
      return String(data.id);
    },

    async completeStatusCheck(repo: RepoRef, id: string, result: StatusCheckResult): Promise<void> {
      await call(() =>
        octokit.rest.checks.update({
          owner: repo.owner,
          repo: repo.name,
          check_run_id: Number(id),
          status: 'completed',
          conclusion: result.conclusion,
          completed_at: new Date().toISOString(),
          output: { title: result.title, summary: result.text },
        }),
      );
    },
  };
}

async function whoAmI(octokit: CrexOctokit): Promise<string | null> {
  try {
    return (await octokit.rest.users.getAuthenticated()).data.login;
  } catch (error) {
    // Installation tokens (including the Actions GITHUB_TOKEN) cannot read `GET /user`.
    if (error instanceof RequestError && error.status === 403) return null;
    throw toGitHubError(error);
  }
}

interface OctokitOptions {
  baseUrl?: string | undefined;
  throttleAndRetry?: boolean | undefined;
  /** `{ auth }` for a fixed token, `{ authStrategy, auth? }` for anything else. */
  auth: Record<string, unknown>;
}

/** An Octokit auth strategy that asks `source` for the token before every request. */
function tokenSourceAuth(source: TokenSource) {
  return () =>
    Object.assign(async () => ({ type: 'token', token: await source() }), {
      hook: async (
        request: RequestInterface,
        route: Route | EndpointOptions,
        parameters?: RequestParameters,
      ) => {
        const endpoint = request.endpoint.merge(route as string, parameters);
        endpoint.headers.authorization = `token ${await source()}`;
        return request(endpoint as EndpointOptions);
      },
    });
}

export function createOctokit({
  baseUrl,
  throttleAndRetry = true,
  auth,
}: OctokitOptions): CrexOctokit {
  const throttle: ThrottlingOptions = {
    enabled: throttleAndRetry,
    // Retry once after the primary rate limit resets; give up on secondary limits.
    onRateLimit: (_retryAfter, _options, _octokit, retryCount) => retryCount < 1,
    onSecondaryRateLimit: () => false,
  };
  return new CrexOctokit({
    ...auth,
    baseUrl: (baseUrl ?? GITHUB_API_URL).replace(/\/+$/, ''),
    userAgent: 'crex',
    throttle,
    retry: { enabled: throttleAndRetry, retries: 2 },
  });
}

export async function call<T>(request: () => Promise<T>): Promise<T> {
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
