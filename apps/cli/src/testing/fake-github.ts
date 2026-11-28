import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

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
}

const API = 'https://api.github.com';

export function createFakeGitHub(baseUrl: string = API) {
  const pulls = new Map<
    string,
    Required<Omit<FakePullRequest, 'headRepo'>> & { headRepo: string }
  >();
  /** `${owner}/${repo}@${sha}` -> path -> content */
  const trees = new Map<string, Map<string, string>>();
  const requests: RecordedRequest[] = [];
  const unhandledRequests: RecordedRequest[] = [];

  const tree = (owner: string, repo: string, sha: string) => {
    const key = `${owner}/${repo}@${sha}`;
    let files = trees.get(key);
    if (!files) trees.set(key, (files = new Map()));
    return files;
  };

  const record = (request: Request): RecordedRequest => {
    const entry = { method: request.method, url: new URL(request.url), headers: request.headers };
    requests.push(entry);
    return entry;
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
      if (request.headers.get('accept')?.includes('raw')) return HttpResponse.text(content);
      return HttpResponse.json({
        type: 'file',
        path,
        encoding: 'base64',
        content: Buffer.from(content).toString('base64'),
      });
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
      requests.length = 0;
      unhandledRequests.length = 0;
    },
    close: () => server.close(),
  };
}

export type FakeGitHub = ReturnType<typeof createFakeGitHub>;
