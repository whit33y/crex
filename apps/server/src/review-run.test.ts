import { generateKeyPairSync } from 'node:crypto';
import { failingModel, pullRequestPayload, replyingModel } from '@crex/testing';
import { describe, expect, it } from 'vitest';
import { StartupError } from './server';
import { BOT_LOGIN, INSTALLATION_ID, useServer } from './testing/harness';

/**
 * Seam 1: the server in the test process. A signed webhook goes in; the test checks the HTTP
 * answer, what reached the fake GitHub and the review run history in the database.
 */

const server = useServer();

const CART = 'export const total = (items: number[]) => items.reduce((a, b) => a + b, 0);\n';

function addCartPullRequest(
  overrides: { number?: number; draft?: boolean; headRepo?: string } = {},
) {
  return server.addPullRequest({
    owner: 'acme',
    repo: 'shop',
    number: 7,
    title: 'Add cart total',
    headSha: 'head777',
    files: [
      {
        path: 'src/cart.ts',
        status: 'added',
        patch: `@@ -0,0 +1 @@\n+${CART.trimEnd()}`,
        content: CART,
      },
    ],
    ...overrides,
  });
}

const FINDING = {
  file: 'src/cart.ts',
  startLine: 1,
  endLine: 1,
  severity: 'minor',
  category: 'maintainability',
  title: 'Name the reducer arguments.',
  body: '`a` and `b` say nothing about what they hold.',
  confidence: 0.8,
};

/** Writes to GitHub other than starting and completing the status check. */
const writesBesidesStatusCheck = () =>
  server.github
    .writeRequests()
    .filter((r) => !/\/check-runs(\/|$)/.test(r.url.pathname))
    .map((r) => `${r.method} ${r.url.pathname}`);

const reviewer = () => replyingModel({ summary: 'Adds a cart total.', findings: [FINDING] });

describe('a pull request event', () => {
  it.each(['opened', 'reopened', 'ready_for_review'])(
    '%s: performs a review run and publishes it as the App bot',
    async (action) => {
      await server.start({ model: reviewer() });
      const pr = addCartPullRequest();

      const res = await server.deliverPullRequest(action, pr);

      expect(res.status).toBe(202);
      const [run, ...others] = await server.settled();
      expect(others).toEqual([]);
      expect(run).toMatchObject({ status: 'completed', trigger: action, headSha: 'head777' });
      const reviews = server.github.reviewsOn('acme', 'shop', 7);
      expect(reviews).toHaveLength(1);
      expect(reviews[0]).toMatchObject({ event: 'COMMENT', author: BOT_LOGIN });
      expect(reviews[0]!.comments).toHaveLength(1);
      const comments = server.github.commentsOn('acme', 'shop', 7);
      expect(comments).toHaveLength(1);
      expect(comments[0]!.author).toBe(BOT_LOGIN);
      expect(comments[0]!.body).toContain('Adds a cart total.');
    },
  );
});

describe('the review run', () => {
  it('reviews a pull request from a fork and publishes it', async () => {
    await server.start({ model: reviewer() });
    const pr = addCartPullRequest({ headRepo: 'outsider/shop' });

    expect((await server.deliverPullRequest('opened', pr)).status).toBe(202);

    const [run] = await server.settled();
    expect(run).toMatchObject({ status: 'completed' });
    expect(server.github.reviewsOn('acme', 'shop', 7)).toHaveLength(1);
    expect(server.github.commentsOn('acme', 'shop', 7)).toHaveLength(1);
  });

  it('skips a draft pull request when triggers.skipDrafts is on and writes nothing but the status check', async () => {
    await server.start({ model: reviewer() });
    const pr = addCartPullRequest({ draft: true });
    server.github.addFile(
      'acme',
      'shop',
      pr.baseSha,
      '.crex.yaml',
      'triggers:\n  skipDrafts: true\n',
    );

    expect((await server.deliverPullRequest('opened', pr)).status).toBe(202);

    const [run] = await server.settled();
    expect(run).toMatchObject({ status: 'skipped', error: null });
    expect(run!.skipReason).toMatch(/draft/i);
    expect(server.github.reviewsOn('acme', 'shop', 7)).toEqual([]);
    expect(server.github.commentsOn('acme', 'shop', 7)).toEqual([]);
    expect(writesBesidesStatusCheck()).toEqual([]);
  });

  it('fails with the model error and writes nothing to GitHub but the status check', async () => {
    await server.start({ model: failingModel('the model is overloaded') });
    const pr = addCartPullRequest();

    expect((await server.deliverPullRequest('opened', pr)).status).toBe(202);

    const [run] = await server.settled();
    expect(run).toMatchObject({ status: 'failed', skipReason: null });
    expect(run!.error).toContain('the model is overloaded');
    expect(run!.finishedAt).toBeInstanceOf(Date);
    expect(server.github.reviewsOn('acme', 'shop', 7)).toEqual([]);
    expect(server.github.commentsOn('acme', 'shop', 7)).toEqual([]);
    expect(writesBesidesStatusCheck()).toEqual([]);
  });

  it('edits the summary comment of an earlier review run, found by marker and bot login', async () => {
    await server.start({ model: reviewer() });
    const pr = addCartPullRequest();
    // A summary comment by another bot must stay untouched.
    const foreign = server.github.addComment('acme', 'shop', 7, {
      author: 'other-bot[bot]',
      body: '<!-- crex:summary -->\nNot ours.',
    });

    await server.deliverPullRequest('opened', pr);
    await server.settled();
    await server.deliverPullRequest('reopened', pr);
    const runs = await server.settled();

    expect(runs.map((run) => run.status)).toEqual(['completed', 'completed']);
    const comments = server.github.commentsOn('acme', 'shop', 7);
    expect(comments).toHaveLength(2);
    expect(comments[0]).toEqual(foreign);
    expect(comments[1]!.author).toBe(BOT_LOGIN);
    const edits = server.github
      .writeRequests()
      .filter((r) => r.method === 'PATCH' && r.url.pathname.includes('/issues/comments/'));
    expect(edits).toHaveLength(1);
    expect(edits[0]!.url.pathname).toBe(`/repos/acme/shop/issues/comments/${comments[1]!.id}`);
  });

  it('records the commits, the model and its token usage', async () => {
    await server.start({ model: reviewer() });
    await server.deliverPullRequest('opened', addCartPullRequest());

    const [run] = await server.settled();
    expect(run).toMatchObject({
      modelName: 'mock-model',
      inputTokens: 100,
      outputTokens: 20,
      baseSha: 'base000',
      headSha: 'head777',
    });
    expect(run!.jobId).toEqual(expect.any(String));
    expect(run!.startedAt).toBeInstanceOf(Date);
    expect(run!.finishedAt).toBeInstanceOf(Date);
  });
});

describe('the status check', () => {
  it('starts crex/review on the head commit as in progress and completes it as success after the publication', async () => {
    await server.start({ model: reviewer() });
    const pr = addCartPullRequest();

    await server.deliverPullRequest('opened', pr);
    await server.settled();

    const checkRuns = server.github.checkRunsOn('acme', 'shop');
    expect(checkRuns).toHaveLength(1);
    const [checkRun] = checkRuns;
    expect(checkRun).toMatchObject({ name: 'crex/review', headSha: 'head777', author: BOT_LOGIN });
    expect(checkRun!.history.map(({ status, conclusion }) => [status, conclusion])).toEqual([
      ['in_progress', undefined],
      ['completed', 'success'],
    ]);
    expect(checkRun!.output?.title).toBe('1 inline comment, 0 findings in the summary comment');
    expect(checkRun!.output?.summary).toContain('Adds a cart total.');
    // Started before the publication, completed after it.
    const writes = server.github.writeRequests().map((r) => `${r.method} ${r.url.pathname}`);
    expect(writes).toEqual([
      'POST /repos/acme/shop/check-runs',
      'POST /repos/acme/shop/pulls/7/reviews',
      'POST /repos/acme/shop/issues/7/comments',
      `PATCH /repos/acme/shop/check-runs/${checkRun!.id}`,
    ]);
  });

  it('stores the check run id on the review run', async () => {
    await server.start({ model: reviewer() });
    await server.deliverPullRequest('opened', addCartPullRequest());

    const [run] = await server.settled();
    const [checkRun] = server.github.checkRunsOn('acme', 'shop');
    expect(run!.statusCheckId).toBe(String(checkRun!.id));
  });

  it('completes as skipped with the skip reason for a skipped review run', async () => {
    await server.start({ model: reviewer() });
    const pr = addCartPullRequest({ draft: true });
    server.github.addFile(
      'acme',
      'shop',
      pr.baseSha,
      '.crex.yaml',
      'triggers:\n  skipDrafts: true\n',
    );

    await server.deliverPullRequest('opened', pr);
    const [run] = await server.settled();

    const [checkRun, ...others] = server.github.checkRunsOn('acme', 'shop');
    expect(others).toEqual([]);
    expect(checkRun).toMatchObject({ status: 'completed', conclusion: 'skipped' });
    expect(checkRun!.output?.summary).toContain(run!.skipReason);
  });

  it('completes as failure with the error message when the model fails', async () => {
    await server.start({ model: failingModel('the model is overloaded') });

    await server.deliverPullRequest('opened', addCartPullRequest());
    await server.settled();

    const [checkRun, ...others] = server.github.checkRunsOn('acme', 'shop');
    expect(others).toEqual([]);
    expect(checkRun).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(checkRun!.output?.summary).toContain('the model is overloaded');
  });
});

describe('the repository', () => {
  it('is recorded with its installation on the first webhook and reused on the next', async () => {
    await server.start({ model: reviewer() });
    const first = addCartPullRequest({ number: 7 });
    const second = addCartPullRequest({ number: 8 });

    await server.deliverPullRequest('opened', first);
    await server.settled();
    await server.deliverPullRequest('opened', second);
    await server.deliverPullRequest('reopened', first);
    await server.settled();

    const repositories = await server.db().repository.findMany();
    expect(repositories).toEqual([
      expect.objectContaining({
        connectionId: 'github',
        fullName: 'acme/shop',
        installationId: BigInt(INSTALLATION_ID),
        enabled: true,
      }),
    ]);
    const pullRequests = await server.db().pullRequest.findMany({ orderBy: { number: 'asc' } });
    expect(pullRequests.map((pr) => [pr.number, pr.repositoryId])).toEqual([
      [7, repositories[0]!.id],
      [8, repositories[0]!.id],
    ]);
    expect(await server.db().reviewRun.count()).toBe(3);
  });
});

describe('a webhook CRex does not act on', () => {
  it.each([
    ['a wrong signature', { signature: `sha256=${'0'.repeat(64)}` }],
    ['a signature made with another secret', { secret: 'not-the-secret' }],
    ['no signature', { signature: null }],
  ])('with %s gets 401, creates no row and sends nothing to GitHub', async (_, options) => {
    await server.start({ model: reviewer() });
    const pr = addCartPullRequest();
    const requestsAtStart = server.github.requests.length;

    const res = await server.deliverPullRequest('opened', pr, options);

    expect(res.status).toBe(401);
    expect(server.logs.join('\n')).toMatch(/Rejected webhook delivery/);
    expect(await server.db().repository.count()).toBe(0);
    expect(await server.db().reviewRun.count()).toBe(0);
    expect(server.github.requests.slice(requestsAtStart)).toEqual([]);
  });

  it.each([
    ['pull_request', 'synchronize'],
    ['pull_request', 'closed'],
    ['issues', 'opened'],
  ])('%s.%s gets 202 and starts no review run', async (event, action) => {
    await server.start({ model: reviewer() });
    const pr = addCartPullRequest();
    const payload = pullRequestPayload(action, pr, { installationId: INSTALLATION_ID });
    const requestsAtStart = server.github.requests.length;

    const res = await server.deliver(event, payload);

    expect(res.status).toBe(202);
    expect(await server.db().reviewRun.count()).toBe(0);
    expect(server.logs.join('\n')).toContain('Ignored webhook delivery');
    expect(server.github.requests.slice(requestsAtStart)).toEqual([]);
  });
});

describe('startup', () => {
  it('fails with a clear message when GitHub rejects the App credentials', async () => {
    const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs1', format: 'pem' })
      .toString();

    await expect(
      server.start({ model: reviewer(), env: { CREX_GITHUB_APP_PRIVATE_KEY: otherKey } }),
    ).rejects.toThrow(
      /GitHub rejected the App credentials: .*GET \/app.*401.*Check CREX_GITHUB_APP_ID and CREX_GITHUB_APP_PRIVATE_KEY/,
    );
  });

  it('fails when the App ID does not match the key', async () => {
    await expect(
      server.start({ model: reviewer(), env: { CREX_GITHUB_APP_ID: '999' } }),
    ).rejects.toThrow(StartupError);
  });
});
