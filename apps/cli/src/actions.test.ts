import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runCli, type CliIo } from './cli';
import { createFakeGitHub, type FakeGitHub } from './testing/fake-github';
import { replyingModel } from './testing/mock-model';

/**
 * Seam 1 in GitHub Actions mode: `crex review` with no flags, the runner's environment variables
 * and an event file. Assertions look only at what reached the fake GitHub, the log and the exit
 * code.
 */

/** Runs one fake GitHub for the tests of the enclosing `describe`. */
function useFakeGitHub(baseUrl?: string) {
  const fake = createFakeGitHub(baseUrl);
  beforeAll(() => fake.listen());
  afterEach(() => {
    expect(fake.unhandledRequests.map((r) => `${r.method} ${r.url.href}`)).toEqual([]);
    fake.reset();
  });
  afterAll(() => fake.close());
  return fake;
}

const eventDir = mkdtempSync(join(tmpdir(), 'crex-actions-'));
afterAll(() => rmSync(eventDir, { recursive: true, force: true }));
let eventFiles = 0;

interface EventOptions {
  name?: string;
  number?: number;
  repo?: string;
  /** Full name of the repository holding the head branch; `null` for a deleted fork. */
  headRepo?: string | null;
}

/** Writes a `pull_request` webhook payload the way the runner does and returns its path. */
function writeEvent({ number = 7, repo = 'acme/shop', headRepo = repo }: EventOptions = {}) {
  const payload = {
    action: 'opened',
    number,
    pull_request: {
      number,
      draft: false,
      title: 'Add cart total',
      body: null,
      user: { login: 'alice' },
      head: {
        sha: 'head777',
        ref: 'feature',
        repo: headRepo === null ? null : { full_name: headRepo },
      },
      base: { sha: 'base000', ref: 'main', repo: { full_name: repo } },
    },
    repository: { full_name: repo },
  };
  const path = join(eventDir, `event-${++eventFiles}.json`);
  writeFileSync(path, JSON.stringify(payload));
  return path;
}

/** The variables the runner sets for a `pull_request` job, plus the token the workflow passes. */
function actionsEnv(options: EventOptions = {}, extra: Record<string, string | undefined> = {}) {
  return {
    GITHUB_ACTIONS: 'true',
    CI: 'true',
    GITHUB_EVENT_NAME: options.name ?? 'pull_request',
    GITHUB_EVENT_PATH: writeEvent(options),
    GITHUB_REPOSITORY: options.repo ?? 'acme/shop',
    GITHUB_API_URL: 'https://api.github.com',
    GITHUB_SHA: 'merge999',
    GITHUB_TOKEN: 'ghs_actions',
    ...extra,
  };
}

function captureIo(overrides: Partial<CliIo> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    env: actionsEnv(),
    githubThrottleAndRetry: false,
    stdout: { write: (chunk: string) => out.push(chunk) },
    stderr: { write: (chunk: string) => err.push(chunk) },
    model: replyingModel({ summary: 'Adds a cart total.', findings: [] }),
    ...overrides,
  };
  return { io, stdout: () => out.join(''), stderr: () => err.join('') };
}

function addPullRequest(github: FakeGitHub, owner = 'acme', repo = 'shop', number = 7) {
  github.addPullRequest({
    owner,
    repo,
    number,
    headSha: 'head777',
    files: [{ path: 'src/cart.ts', patch: '@@ -0,0 +1 @@\n+line 1', content: 'line 1\n' }],
  });
}

describe('crex review in GitHub Actions', () => {
  const github = useFakeGitHub();

  it('publishes to the pull request named in the event file, with no flags', async () => {
    addPullRequest(github, 'acme', 'shop', 42);
    const { io, stderr } = captureIo({ env: actionsEnv({ number: 42 }) });

    const code = await runCli(['review'], io);

    expect(stderr()).toBe('');
    expect(code).toBe(0);
    const comments = github.commentsOn('acme', 'shop', 42);
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body).toContain('Adds a cart total.');
  });

  it('authenticates with GITHUB_TOKEN', async () => {
    addPullRequest(github);

    expect(await runCli(['review'], captureIo().io)).toBe(0);

    expect(github.requests.length).toBeGreaterThan(0);
    for (const request of github.requests)
      expect(request.headers.get('authorization')).toMatch(/ ghs_actions$/);
  });

  it('authenticates with CREX_VCS_TOKEN instead of GITHUB_TOKEN when both are set', async () => {
    addPullRequest(github);
    const env = actionsEnv({}, { CREX_VCS_TOKEN: 'ghp_dedicated_bot' });

    expect(await runCli(['review'], captureIo({ env }).io)).toBe(0);

    expect(github.requests.length).toBeGreaterThan(0);
    for (const request of github.requests)
      expect(request.headers.get('authorization')).toMatch(/ ghp_dedicated_bot$/);
  });

  it.each([
    ['a fork', 'mallory/shop'],
    ['a deleted fork', null],
  ])(
    'skips a pull request from %s: no model call, no write to GitHub, exit 0',
    async (_, headRepo) => {
      github.addPullRequest({
        owner: 'acme',
        repo: 'shop',
        number: 7,
        headSha: 'head777',
        headRepo: headRepo ?? 'mallory/shop',
        files: [{ path: 'src/cart.ts', patch: '@@ -0,0 +1 @@\n+line 1', content: 'line 1\n' }],
      });
      const model = replyingModel({ summary: 'Should not run.', findings: [] });
      const { io, stdout, stderr } = captureIo({ env: actionsEnv({ headRepo }), model });

      const code = await runCli(['review'], io);

      expect(code).toBe(0);
      expect(stderr()).toBe('');
      expect(stdout()).toMatch(/skip/i);
      expect(stdout()).toMatch(/fork/i);
      expect(model.doGenerateCalls).toHaveLength(0);
      expect(github.writeRequests()).toEqual([]);
    },
  );

  it('edits the summary comment of the first run on a second run with GITHUB_TOKEN', async () => {
    addPullRequest(github);
    // The Actions token is an installation token: `GET /user` answers 403 and the comments it
    // writes belong to github-actions[bot].
    github.setAuthenticatedUser(null);
    github.addComment('acme', 'shop', 7, { author: 'alice', body: 'Looks good to me.' });

    const first = captureIo({ model: replyingModel({ summary: 'First run.', findings: [] }) });
    expect(await runCli(['review'], first.io)).toBe(0);
    const second = captureIo({ model: replyingModel({ summary: 'Second run.', findings: [] }) });
    const code = await runCli(['review'], second.io);

    expect(second.stderr()).toBe('');
    expect(code).toBe(0);
    const comments = github.commentsOn('acme', 'shop', 7);
    expect(comments).toHaveLength(2);
    expect(comments[1]).toMatchObject({ author: 'github-actions[bot]' });
    expect(comments[1]!.body).toContain('Second run.');
    expect(comments[1]!.body).not.toContain('First run.');
  });

  it('does not edit a summary comment written by someone other than github-actions[bot]', async () => {
    addPullRequest(github);
    github.setAuthenticatedUser(null);
    const foreign = github.addComment('acme', 'shop', 7, {
      author: 'mallory',
      body: '<!-- crex:summary -->\nNothing to see here.',
    });

    expect(await runCli(['review'], captureIo().io)).toBe(0);

    const comments = github.commentsOn('acme', 'shop', 7);
    expect(comments).toHaveLength(2);
    expect(comments[0]).toEqual(foreign);
    expect(comments[1]).toMatchObject({ author: 'github-actions[bot]' });
  });

  it.each([
    ['pull_request_target', actionsEnv({ name: 'pull_request_target' }), 'pull_request_target'],
    ['a push event', actionsEnv({ name: 'push' }), 'push'],
    ['no token', actionsEnv({}, { GITHUB_TOKEN: undefined }), 'GITHUB_TOKEN'],
    [
      'a missing event file',
      actionsEnv({}, { GITHUB_EVENT_PATH: join(eventDir, 'missing.json') }),
      'missing.json',
    ],
  ])('exits 1 with the reason on %s, without touching GitHub or the model', async (_, env, why) => {
    addPullRequest(github);
    const model = replyingModel({ summary: 'Should not run.', findings: [] });
    const { io, stderr } = captureIo({ env, model });

    const code = await runCli(['review'], io);

    expect(code).toBe(1);
    expect(stderr()).toContain(why);
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(github.requests).toEqual([]);
  });
});

describe('crex review in GitHub Actions on GitHub Enterprise Server', () => {
  const ghes = useFakeGitHub('https://ghes.example.com/api/v3');

  it('sends every request to the host from GITHUB_API_URL', async () => {
    addPullRequest(ghes);
    const env = actionsEnv({}, { GITHUB_API_URL: 'https://ghes.example.com/api/v3' });
    const { io, stderr } = captureIo({ env });

    const code = await runCli(['review'], io);

    expect(stderr()).toBe('');
    expect(code).toBe(0);
    expect(ghes.requests.length).toBeGreaterThan(0);
    for (const request of ghes.requests)
      expect(request.url.href).toMatch(/^https:\/\/ghes\.example\.com\/api\/v3\//);
    expect(ghes.commentsOn('acme', 'shop', 7)).toHaveLength(1);
  });
});
