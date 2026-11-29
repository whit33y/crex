import { replyingModel, textResult } from '@crex/testing';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { BOT_LOGIN, useServer } from './testing/harness';

/**
 * Seam 1: process roles (D52). An `api` server and a `worker` server share one database, as two
 * containers would; the worker concurrency limits review runs performed at once.
 */

const server = useServer();

const CART = 'export const total = (items: number[]) => items.reduce((a, b) => a + b, 0);\n';

function addCartPullRequest(number = 7) {
  return server.addPullRequest({
    owner: 'acme',
    repo: 'shop',
    number,
    title: 'Add cart total',
    headSha: `head${number}`,
    files: [
      {
        path: 'src/cart.ts',
        status: 'added',
        patch: `@@ -0,0 +1 @@\n+${CART.trimEnd()}`,
        content: CART,
      },
    ],
  });
}

const REPLY = { summary: 'Adds a cart total.', findings: [] };
const reviewer = () => replyingModel(REPLY);

/** A model that takes `ms` to answer, so overlapping review runs show in their timestamps. */
function slowModel(ms: number) {
  return new MockLanguageModelV4({
    modelId: 'mock-model',
    doGenerate: async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return textResult(JSON.stringify(REPLY));
    },
  });
}

/** What the API role needs: the database, the master key and the webhook secret. */
const API_ONLY = {
  CREX_ROLE: 'api',
  CREX_GITHUB_APP_ID: undefined,
  CREX_GITHUB_APP_PRIVATE_KEY: undefined,
  CREX_AI_PROVIDER: undefined,
  CREX_AI_MODEL: undefined,
  CREX_AI_BASE_URL: undefined,
};

const WORKER = { CREX_ROLE: 'worker', CREX_GITHUB_WEBHOOK_SECRET: undefined };

describe('separate api and worker servers', () => {
  it('complete a review run end to end on the same database', async () => {
    await server.start({ model: reviewer(), env: API_ONLY });
    await server.start({ model: reviewer(), env: WORKER });
    const pr = addCartPullRequest();

    expect((await server.deliverPullRequest('opened', pr)).status).toBe(202);

    const [run, ...others] = await server.settled();
    expect(others).toEqual([]);
    expect(run).toMatchObject({ status: 'completed', trigger: 'opened' });
    expect(server.github.commentsOn('acme', 'shop', 7)).toEqual([
      expect.objectContaining({
        author: BOT_LOGIN,
        body: expect.stringContaining('Adds a cart total.'),
      }),
    ]);
  });

  it('an api-only server leaves the review run queued until a worker starts', async () => {
    await server.start({ model: reviewer(), env: API_ONLY });
    const pr = addCartPullRequest();

    expect((await server.deliverPullRequest('opened', pr)).status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 1500));

    expect(await server.db().reviewRun.findMany()).toEqual([
      expect.objectContaining({ status: 'queued', startedAt: null }),
    ]);
    // The API role never talks to GitHub, not even to learn the bot login.
    expect(server.github.requests).toEqual([]);

    await server.start({ model: reviewer(), env: WORKER });
    const [run] = await server.settled();
    expect(run).toMatchObject({ status: 'completed' });
  });

  it.each([
    ['api', API_ONLY],
    ['worker', WORKER],
    ['all', {}],
  ])('%s answers /healthz and /readyz', async (_, env) => {
    const { app } = await server.start({ model: reviewer(), env });

    expect((await app.request('/healthz')).status).toBe(200);
    expect(await (await app.request('/readyz')).json()).toEqual({ status: 'ready' });
  });

  it('a worker serves no webhooks', async () => {
    await server.start({ model: reviewer(), env: WORKER });

    const res = await server.deliverPullRequest('opened', addCartPullRequest());

    expect(res.status).toBe(404);
    expect(await server.db().reviewRun.count()).toBe(0);
  });
});

describe('the worker concurrency', () => {
  const MODEL_MS = 1500;

  async function twoReviewRuns(concurrency: string) {
    await server.start({
      model: slowModel(MODEL_MS),
      env: { CREX_WORKER_CONCURRENCY: concurrency },
    });
    await server.deliverPullRequest('opened', addCartPullRequest(7));
    await server.deliverPullRequest('opened', addCartPullRequest(8));
    const runs = await server.settled(20_000);
    expect(runs.map((run) => run.status)).toEqual(['completed', 'completed']);
    const [first, second] = [...runs].sort(
      (a, b) => a.startedAt!.getTime() - b.startedAt!.getTime(),
    );
    return { first: first!, second: second! };
  }

  it('1: the second review run starts only after the first one finishes', async () => {
    const { first, second } = await twoReviewRuns('1');

    expect(second.startedAt!.getTime()).toBeGreaterThanOrEqual(first.finishedAt!.getTime());
  }, 30_000);

  it('2 (the default): two review runs are performed at once', async () => {
    const { first, second } = await twoReviewRuns('2');

    expect(second.startedAt!.getTime()).toBeLessThan(first.finishedAt!.getTime());
  }, 30_000);
});
