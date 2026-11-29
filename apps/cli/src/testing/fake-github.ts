import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, expect } from 'vitest';

/**
 * An in-memory GitHub served by msw, for seam 1 tests. It knows only the endpoints CRex uses;
 * any other request is recorded in `unhandledRequests` and answered with an error, so a test
 * that asserts `unhandledRequests` is empty fails on it.
 */

export interface FakeFile {
  path: string;
  status?: 'added' | 'modified' | 'removed' | 'renamed';
  previousPath?: string;
  /** Unified diff hunks; `null` mimics a binary or too-large file without a patch. */
  patch?: string | null;
  /** Content at the head commit (omit for a removed file). */
  content?: string;
}

export interface FakePullRequest {
  owner: string;
  repo: string;
  number: number;
  title?: string;
  body?: string | null;
  author?: string;
  draft?: boolean;
  baseSha?: string;
  headSha?: string;
  /** Full name of the repository holding the head branch, for fork pull requests. */
  headRepo?: string;
  files?: FakeFile[];
}

export interface RecordedRequest {
  method: string;
  url: URL;
  headers: Headers;
  /** Raw request body; `undefined` for GET. */
  body?: string;
}

/** A pull request review as CRex sent it (`POST /pulls/{n}/reviews`). */
export interface FakeReview {
  event?: string;
  commit_id?: string;
  body?: string;
  comments: {
    path: string;
    line: number;
    side?: string;
    start_line?: number;
    start_side?: string;
    body: string;
  }[];
}

/** A pull request conversation comment (an issue comment on GitHub). */
export interface FakeIssueComment {
  id: number;
  body: string;
  author: string;
}

const API = 'https://api.github.com';

/** Largest file whose content the contents API returns in its JSON form. */
const CONTENTS_JSON_LIMIT = 1024 * 1024;

export function createFakeGitHub(baseUrl: string = API) {
  const pulls = new Map<
    string,
    Required<Omit<FakePullRequest, 'headRepo'>> & { headRepo: string }
  >();
  /** `${owner}/${repo}@${sha}` -> path -> content */
  const trees = new Map<string, Map<string, string>>();
  const requests: RecordedRequest[] = [];
  const unhandledRequests: RecordedRequest[] = [];
  /** `${owner}/${repo}#${number}` -> reviews / issue comments */
  const reviews = new Map<string, FakeReview[]>();
  const issueComments = new Map<string, FakeIssueComment[]>();
  let nextCommentId = 1000;
  /** Login behind the token; `null` makes `GET /user` answer 403 like an installation token. */
  let authenticatedUser: string | null = 'crex-bot';

  const listOf = <T>(map: Map<string, T[]>, key: string) => {
    let list = map.get(key);
    if (!list) map.set(key, (list = []));
    return list;
  };

  const tree = (owner: string, repo: string, sha: string) => {
    const key = `${owner}/${repo}@${sha}`;
    let files = trees.get(key);
    if (!files) trees.set(key, (files = new Map()));
    return files;
  };

  const record = (request: Request, body?: string): RecordedRequest => {
    const entry = {
      method: request.method,
      url: new URL(request.url),
      headers: request.headers,
      ...(body === undefined ? {} : { body }),
    };
    requests.push(entry);
    return entry;
  };

  /** Records a write request together with its body and returns the parsed JSON. */
  const recordWrite = async (request: Request) => {
    const body = await request.text();
    record(request, body);
    return JSON.parse(body || '{}') as Record<string, unknown>;
  };

  const notFound = () => HttpResponse.json({ message: 'Not Found' }, { status: 404 });

  const handlers = [
    http.get(`${baseUrl}/repos/:owner/:repo/pulls/:number`, ({ request, params }) => {
      record(request);
      const pr = pulls.get(`${params.owner}/${params.repo}#${params.number}`);
      if (!pr) return notFound();
      const fullName = `${pr.owner}/${pr.repo}`;
      return HttpResponse.json({
        number: pr.number,
        title: pr.title,
        body: pr.body,
        draft: pr.draft,
        user: { login: pr.author },
        base: { sha: pr.baseSha, repo: { full_name: fullName } },
        head: { sha: pr.headSha, repo: { full_name: pr.headRepo } },
      });
    }),

    http.get(`${baseUrl}/repos/:owner/:repo/pulls/:number/files`, ({ request, params }) => {
      const { url } = record(request);
      const pr = pulls.get(`${params.owner}/${params.repo}#${params.number}`);
      if (!pr) return notFound();
      const perPage = Number(url.searchParams.get('per_page') ?? 30);
      const page = Number(url.searchParams.get('page') ?? 1);
      const slice = pr.files.slice((page - 1) * perPage, page * perPage);
      const headers = new Headers();
      if (page * perPage < pr.files.length) {
        const next = new URL(url);
        next.searchParams.set('page', String(page + 1));
        headers.set('link', `<${next.href}>; rel="next"`);
      }
      return HttpResponse.json(
        slice.map((file) => ({
          filename: file.path,
          status: file.status ?? 'modified',
          ...(file.previousPath ? { previous_filename: file.previousPath } : {}),
          ...(file.patch === null ? {} : { patch: file.patch ?? '' }),
        })),
        { headers },
      );
    }),

    http.get(`${baseUrl}/repos/:owner/:repo/contents/*`, ({ request, params }) => {
      const { url } = record(request);
      const path = decodeURIComponent(String(params[0]));
      const ref = url.searchParams.get('ref');
      const content = ref
        ? trees.get(`${params.owner}/${params.repo}@${ref}`)?.get(path)
        : undefined;
      if (content === undefined) return notFound();
      if (request.headers.get('accept')?.includes('raw')) {
        return new HttpResponse(content, {
          headers: { 'content-type': 'application/vnd.github.raw' },
        });
      }
      // Like GitHub, the JSON form carries no content for a file over 1 MB.
      const tooLarge = Buffer.byteLength(content) > CONTENTS_JSON_LIMIT;
      return HttpResponse.json({
        type: 'file',
        path,
        encoding: tooLarge ? 'none' : 'base64',
        content: tooLarge ? '' : Buffer.from(content).toString('base64'),
      });
    }),

    http.get(`${baseUrl}/user`, ({ request }) => {
      record(request);
      if (authenticatedUser === null) {
        return HttpResponse.json(
          { message: 'Resource not accessible by integration' },
          { status: 403 },
        );
      }
      return HttpResponse.json({ login: authenticatedUser, type: 'User' });
    }),

    http.post(
      `${baseUrl}/repos/:owner/:repo/pulls/:number/reviews`,
      async ({ request, params }) => {
        const key = `${params.owner}/${params.repo}#${params.number}`;
        const body = await recordWrite(request);
        if (!pulls.has(key)) return notFound();
        const review = { comments: [], ...body } as FakeReview;
        listOf(reviews, key).push(review);
        return HttpResponse.json({ id: listOf(reviews, key).length, state: 'COMMENTED' });
      },
    ),

    http.get(`${baseUrl}/repos/:owner/:repo/issues/:number/comments`, ({ request, params }) => {
      record(request);
      const key = `${params.owner}/${params.repo}#${params.number}`;
      if (!pulls.has(key)) return notFound();
      return HttpResponse.json(listOf(issueComments, key).map(toApiComment));
    }),

    http.post(
      `${baseUrl}/repos/:owner/:repo/issues/:number/comments`,
      async ({ request, params }) => {
        const key = `${params.owner}/${params.repo}#${params.number}`;
        const body = await recordWrite(request);
        if (!pulls.has(key)) return notFound();
        const comment = {
          id: nextCommentId++,
          body: String(body.body),
          author: authenticatedUser ?? 'github-actions[bot]',
        };
        listOf(issueComments, key).push(comment);
        return HttpResponse.json(toApiComment(comment), { status: 201 });
      },
    ),

    http.patch(`${baseUrl}/repos/:owner/:repo/issues/comments/:id`, async ({ request, params }) => {
      const body = await recordWrite(request);
      const prefix = `${params.owner}/${params.repo}#`;
      const comment = [...issueComments.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .flatMap(([, list]) => list)
        .find((c) => c.id === Number(params.id));
      if (!comment) return notFound();
      comment.body = String(body.body);
      return HttpResponse.json(toApiComment(comment));
    }),

    http.all('*', ({ request }) => {
      unhandledRequests.push(record(request));
      return HttpResponse.json({ message: 'Not handled by the fake GitHub' }, { status: 501 });
    }),
  ];

  const server = setupServer(...handlers);

  return {
    /** Every request the fake received, in order. */
    requests,
    unhandledRequests,
    /** Requests that would change something on GitHub. */
    writeRequests: () => requests.filter((r) => r.method !== 'GET' && r.method !== 'HEAD'),

    /** Pull request reviews CRex created on a pull request, in order. */
    reviewsOn: (owner: string, repo: string, number: number): FakeReview[] =>
      reviews.get(`${owner}/${repo}#${number}`) ?? [],

    /** The conversation comments on a pull request, in order. */
    commentsOn: (owner: string, repo: string, number: number): FakeIssueComment[] =>
      issueComments.get(`${owner}/${repo}#${number}`) ?? [],

    /** Puts an existing conversation comment on a pull request. */
    addComment(owner: string, repo: string, number: number, comment: Omit<FakeIssueComment, 'id'>) {
      const full = { id: nextCommentId++, ...comment };
      listOf(issueComments, `${owner}/${repo}#${number}`).push(full);
      return full;
    },

    /** Sets the login behind the token; `null` makes `GET /user` fail with 403. */
    setAuthenticatedUser(login: string | null) {
      authenticatedUser = login;
    },

    /**
     * Makes GitHub answer every `method` request to `path` (an msw path such as
     * `/repos/:owner/:repo/issues/:number/comments`) with a server error, until `reset`.
     */
    failOn(method: 'get' | 'post' | 'patch', path: string, status = 500) {
      server.use(
        http[method](`${baseUrl}${path}`, async ({ request }) => {
          record(request, method === 'get' ? undefined : await request.text());
          return HttpResponse.json({ message: 'Server Error' }, { status });
        }),
      );
    },

    addPullRequest(pr: FakePullRequest) {
      const full = {
        title: 'Change something',
        body: '',
        author: 'octocat',
        draft: false,
        baseSha: 'base000',
        headSha: 'head000',
        headRepo: `${pr.owner}/${pr.repo}`,
        files: [],
        ...pr,
      };
      pulls.set(`${pr.owner}/${pr.repo}#${pr.number}`, full);
      for (const file of full.files) {
        if (file.content !== undefined)
          tree(pr.owner, pr.repo, full.headSha).set(file.path, file.content);
      }
    },

    /** Puts a file into the repository at a commit (e.g. `.crex.yaml` at the base commit). */
    addFile(owner: string, repo: string, sha: string, path: string, content: string) {
      tree(owner, repo, sha).set(path, content);
    },

    listen: () => server.listen({ onUnhandledFrame: 'error' }),
    reset: () => {
      server.resetHandlers();
      pulls.clear();
      trees.clear();
      reviews.clear();
      issueComments.clear();
      authenticatedUser = 'crex-bot';
      requests.length = 0;
      unhandledRequests.length = 0;
    },
    close: () => server.close(),
  };
}

function toApiComment(comment: FakeIssueComment) {
  // GitHub Apps and the Actions token write as `name[bot]`, a user of type Bot.
  const type = comment.author.endsWith('[bot]') ? 'Bot' : 'User';
  return { id: comment.id, body: comment.body, user: { login: comment.author, type } };
}

export type FakeGitHub = ReturnType<typeof createFakeGitHub>;

/**
 * Runs one fake GitHub for the tests of the enclosing file or `describe`. After every test it
 * checks what every seam 1 test must hold: no request the fake does not know, and no pull
 * request review that approves or requests changes (D37).
 */
export function useFakeGitHub(baseUrl?: string): FakeGitHub {
  const fake = createFakeGitHub(baseUrl);
  beforeAll(() => fake.listen());
  afterEach(() => {
    expect(fake.unhandledRequests.map((r) => `${r.method} ${r.url.href}`)).toEqual([]);
    expect(fake.writeRequests().map((r) => r.body)).not.toContainEqual(
      expect.stringMatching(/APPROVE|REQUEST_CHANGES/),
    );
    fake.reset();
  });
  afterAll(() => fake.close());
  return fake;
}
