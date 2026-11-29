import { createPublicKey, verify, type KeyObject } from 'node:crypto';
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
  /** Login of the account the request was authenticated as. */
  author: string;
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

/** One state of a check run, as a create or update request left it. */
export interface FakeCheckRunState {
  status: string;
  conclusion?: string;
  output?: { title?: string; summary?: string; text?: string };
}

/** A check run (`POST /repos/{owner}/{repo}/check-runs`) with its current state. */
export interface FakeCheckRun extends FakeCheckRunState {
  id: number;
  name: string;
  headSha: string;
  /** Login of the account that created it. */
  author: string;
  /** Every state, from the create request on, in order. */
  history: FakeCheckRunState[];
}

/** A GitHub App the fake knows: it checks the App's JWTs and issues installation tokens. */
export interface FakeGitHubApp {
  id: number;
  slug: string;
  /** PEM of the App's public key; JWTs must be signed with the matching private key. */
  publicKey: string;
  /** Installations that may get an installation access token. */
  installations: number[];
}

/** A pull request with every field the fake fills in. */
export type FullFakePullRequest = Required<Omit<FakePullRequest, 'headRepo'>> & {
  headRepo: string;
};

const API = 'https://api.github.com';

/** Largest file whose content the contents API returns in its JSON form. */
const CONTENTS_JSON_LIMIT = 1024 * 1024;

export function createFakeGitHub(baseUrl: string = API) {
  const pulls = new Map<string, FullFakePullRequest>();
  /** `${owner}/${repo}@${sha}` -> path -> content */
  const trees = new Map<string, Map<string, string>>();
  const requests: RecordedRequest[] = [];
  const unhandledRequests: RecordedRequest[] = [];
  /** `${owner}/${repo}#${number}` -> reviews / issue comments */
  const reviews = new Map<string, FakeReview[]>();
  const issueComments = new Map<string, FakeIssueComment[]>();
  let nextCommentId = 1000;
  /** `${owner}/${repo}` -> check runs */
  const checkRuns = new Map<string, FakeCheckRun[]>();
  let nextCheckRunId = 5000;
  /** Login behind the token; `null` makes `GET /user` answer 403 like an installation token. */
  let authenticatedUser: string | null = 'crex-bot';
  let app: (FakeGitHubApp & { key: KeyObject }) | undefined;
  /** Installation access token -> installation id. */
  const installationTokens = new Map<string, number>();
  let nextTokenId = 1;

  /** The installation behind the request's token, if it is an installation access token. */
  const installationOf = (request: Request) => {
    const token = /^(?:token|bearer) (.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
    return token === undefined ? undefined : installationTokens.get(token);
  };

  /** Login of the account a request acts as: the App's bot for an installation token. */
  const actor = (request: Request) =>
    app && installationOf(request) !== undefined
      ? `${app.slug}[bot]`
      : (authenticatedUser ?? 'github-actions[bot]');

  /** Whether the request carries a valid JWT of the registered App. */
  const hasAppJwt = (request: Request) => {
    const jwt = /^bearer (.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
    return app !== undefined && jwt !== undefined && isValidAppJwt(jwt, app.id, app.key);
  };

  const badJwt = () =>
    HttpResponse.json({ message: 'A JSON web token could not be decoded' }, { status: 401 });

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

  const checksNeedApp = () =>
    HttpResponse.json({ message: 'You must authenticate via a GitHub App.' }, { status: 403 });

  const handlers = [
    http.get(`${baseUrl}/app`, ({ request }) => {
      record(request);
      if (!app || !hasAppJwt(request)) return badJwt();
      return HttpResponse.json({ id: app.id, slug: app.slug, name: app.slug });
    }),

    http.post(
      `${baseUrl}/app/installations/:installationId/access_tokens`,
      async ({ request, params }) => {
        record(request, await request.text());
        if (!app || !hasAppJwt(request)) return badJwt();
        const installationId = Number(params.installationId);
        if (!app.installations.includes(installationId)) return notFound();
        const token = `ghs_fake${nextTokenId++}`;
        installationTokens.set(token, installationId);
        return HttpResponse.json(
          {
            token,
            expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            permissions: { pull_requests: 'write', contents: 'read', checks: 'write' },
            repository_selection: 'all',
          },
          { status: 201 },
        );
      },
    ),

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
      if (authenticatedUser === null || installationOf(request) !== undefined) {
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
        const review = { comments: [], ...body, author: actor(request) } as FakeReview;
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
          author: actor(request),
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

    http.post(`${baseUrl}/repos/:owner/:repo/check-runs`, async ({ request, params }) => {
      const body = await recordWrite(request);
      // Like GitHub, only a GitHub App may create check runs (D66).
      if (installationOf(request) === undefined) return checksNeedApp();
      const state = checkRunState(body, { status: 'queued' });
      const checkRun: FakeCheckRun = {
        id: nextCheckRunId++,
        name: String(body.name),
        headSha: String(body.head_sha),
        author: actor(request),
        ...state,
        history: [state],
      };
      listOf(checkRuns, `${params.owner}/${params.repo}`).push(checkRun);
      return HttpResponse.json(toApiCheckRun(checkRun), { status: 201 });
    }),

    http.patch(`${baseUrl}/repos/:owner/:repo/check-runs/:id`, async ({ request, params }) => {
      const body = await recordWrite(request);
      if (installationOf(request) === undefined) return checksNeedApp();
      const checkRun = checkRuns
        .get(`${params.owner}/${params.repo}`)
        ?.find((c) => c.id === Number(params.id));
      if (!checkRun) return notFound();
      const { history, ...current } = checkRun;
      const state = checkRunState(body, current);
      Object.assign(checkRun, state);
      history.push(state);
      return HttpResponse.json(toApiCheckRun(checkRun));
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
    /**
     * Requests that would change something on GitHub. Creating an installation access token
     * is a POST, but changes nothing anyone sees, so it does not count.
     */
    writeRequests: () =>
      requests.filter(
        (r) =>
          r.method !== 'GET' &&
          r.method !== 'HEAD' &&
          !/^\/app\/installations\/[^/]+\/access_tokens$/.test(r.url.pathname),
      ),

    /** Pull request reviews CRex created on a pull request, in order. */
    reviewsOn: (owner: string, repo: string, number: number): FakeReview[] =>
      reviews.get(`${owner}/${repo}#${number}`) ?? [],

    /** Check runs created in a repository, in order. */
    checkRunsOn: (owner: string, repo: string): FakeCheckRun[] =>
      checkRuns.get(`${owner}/${repo}`) ?? [],

    /** The conversation comments on a pull request, in order. */
    commentsOn: (owner: string, repo: string, number: number): FakeIssueComment[] =>
      issueComments.get(`${owner}/${repo}#${number}`) ?? [],

    /** Puts an existing conversation comment on a pull request. */
    addComment(owner: string, repo: string, number: number, comment: Omit<FakeIssueComment, 'id'>) {
      const full = { id: nextCommentId++, ...comment };
      listOf(issueComments, `${owner}/${repo}#${number}`).push(full);
      return full;
    },

    /**
     * Registers the GitHub App: `GET /app` and installation access tokens then need a JWT
     * signed with its private key, and requests with its installation tokens act as
     * `<slug>[bot]`.
     */
    registerApp(registered: FakeGitHubApp) {
      app = { ...registered, key: createPublicKey(registered.publicKey) };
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

    addPullRequest(pr: FakePullRequest): FullFakePullRequest {
      const full: FullFakePullRequest = {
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
      return full;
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
      checkRuns.clear();
      authenticatedUser = 'crex-bot';
      app = undefined;
      installationTokens.clear();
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

/** The state a check run create or update request sets, on top of the `current` one. */
function checkRunState(
  body: Record<string, unknown>,
  current: FakeCheckRunState,
): FakeCheckRunState {
  const state: FakeCheckRunState = { ...current };
  if (typeof body.status === 'string') state.status = body.status;
  if (typeof body.conclusion === 'string') {
    state.conclusion = body.conclusion;
    // Like GitHub, a conclusion completes the check run.
    state.status = 'completed';
  }
  if (typeof body.output === 'object' && body.output !== null) {
    state.output = body.output as NonNullable<FakeCheckRunState['output']>;
  }
  return state;
}

function toApiCheckRun(checkRun: FakeCheckRun) {
  return {
    id: checkRun.id,
    name: checkRun.name,
    head_sha: checkRun.headSha,
    status: checkRun.status,
    conclusion: checkRun.conclusion ?? null,
    output: checkRun.output ?? null,
  };
}

/** Checks an RS256 JWT the way GitHub checks a GitHub App's: signature, issuer and expiry. */
function isValidAppJwt(jwt: string, appId: number, key: KeyObject): boolean {
  const [header, payload, signature] = jwt.split('.');
  if (!header || !payload || !signature) return false;
  const signed = verify(
    'RSA-SHA256',
    Buffer.from(`${header}.${payload}`),
    key,
    Buffer.from(signature, 'base64url'),
  );
  if (!signed) return false;
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
    iss?: string | number;
    exp?: number;
  };
  return String(claims.iss) === String(appId) && (claims.exp ?? 0) * 1000 > Date.now();
}

export type FakeGitHub = ReturnType<typeof createFakeGitHub>;

/**
 * Runs one fake GitHub for the tests of the enclosing file or `describe`. After every test it
 * checks what every seam 1 test must hold: no request the fake does not know, no pull request
 * review that approves or requests changes (D37) and no `neutral` check run (D59).
 */
export function useFakeGitHub(baseUrl?: string): FakeGitHub {
  const fake = createFakeGitHub(baseUrl);
  beforeAll(() => fake.listen());
  afterEach(() => {
    expect(fake.unhandledRequests.map((r) => `${r.method} ${r.url.href}`)).toEqual([]);
    expect(fake.writeRequests().map((r) => r.body)).not.toContainEqual(
      expect.stringMatching(/APPROVE|REQUEST_CHANGES/),
    );
    // The status check is never `neutral` (D59).
    expect(fake.writeRequests().map((r) => r.body)).not.toContainEqual(
      expect.stringMatching(/"conclusion":\s*"neutral"/),
    );
    fake.reset();
  });
  afterAll(() => fake.close());
  return fake;
}
