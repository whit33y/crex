import { replyingModel, type FullFakePullRequest } from '@crex/testing';
import { PgBoss } from 'pg-boss';
import { describe, expect, it } from 'vitest';
import { REVIEW_RUN_QUEUE } from './queue';
import { BOT_LOGIN, useServer } from './testing/harness';

/**
 * Seam 1: one review run per pull request, head commit and trigger at a time (D64), and
 * Redeliver as a deliberate rerun (D63).
 */

const server = useServer();

const CART = 'export const total = (items: number[]) => items.reduce((a, b) => a + b, 0);\n';

function addCartPullRequest(number = 7): FullFakePullRequest {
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

const REPLY = {
  summary: 'Adds a cart total.',
  findings: [
    {
      file: 'src/cart.ts',
      startLine: 1,
      endLine: 1,
      severity: 'minor',
      category: 'maintainability',
      title: 'Name the reducer arguments.',
      body: '`a` and `b` say nothing about what they hold.',
      confidence: 0.8,
    },
  ],
};

/** A model that answers only once `release()` is called, so a review run stays `running`. */
function heldModel() {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const model = replyingModel(REPLY);
  const answer = model.doGenerate.bind(model);
  model.doGenerate = async (options) => {
    await released;
    return answer(options);
  };
  return { model, release };
}

/** Waits until some review run is `running`. */
async function untilRunning() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if ((await server.db().reviewRun.count({ where: { status: 'running' } })) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('No review run started.');
}

/** Runs `fn` with a pg-boss of the test's own on the server's database. */
async function withBoss<T>(fn: (boss: PgBoss) => Promise<T>): Promise<T> {
  const boss = new PgBoss({ connectionString: server.databaseUrl(), supervise: false });
  await boss.start();
  try {
    return await fn(boss);
  } finally {
    await boss.stop({ graceful: false });
  }
}

/** Waits until a worker has finished a pg-boss job. */
async function untilJobDone(boss: PgBoss, jobId: string) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const job = await boss.getJobById(REVIEW_RUN_QUEUE, jobId);
    if (job && ['completed', 'failed'].includes(job.state)) return job.state;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Job ${jobId} was not finished.`);
}

describe('two deliveries for the same pull request, head commit and trigger', () => {
  it('end with one review run, one GitHub review and one delivery marked as already queued', async () => {
    const held = heldModel();
    await server.start({ model: held.model });
    const pr = addCartPullRequest();

    const first = await server.deliverPullRequest('opened', pr, { deliveryId: 'delivery-1' });
    await untilRunning();
    const second = await server.deliverPullRequest('opened', pr, { deliveryId: 'delivery-2' });
    held.release();

    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ status: 'queued' });
    expect(second.status).toBe(202);
    expect(await second.json()).toEqual({ status: 'already_queued' });
    expect(server.logs.join('\n')).toMatch(/Webhook delivery delivery-2: .*already queued/);
    const runs = await server.settled();
    expect(runs.map((run) => run.status)).toEqual(['completed']);
    expect(server.github.reviewsOn('acme', 'shop', 7)).toHaveLength(1);
    expect(server.github.reviewsOn('acme', 'shop', 7)[0]!.author).toBe(BOT_LOGIN);
    const deliveries = await server
      .db()
      .webhookDelivery.findMany({ orderBy: { receivedAt: 'asc' } });
    expect(deliveries.map((d) => [d.deliveryId, d.outcome, d.reviewRunId])).toEqual([
      ['delivery-1', 'queued', runs[0]!.id],
      ['delivery-2', 'already_queued', null],
    ]);
  });
});

describe('deliveries for different pull requests', () => {
  it('run as two review runs, even while the first is running', async () => {
    const held = heldModel();
    await server.start({ model: held.model });
    const first = addCartPullRequest(7);
    const second = addCartPullRequest(8);

    await server.deliverPullRequest('opened', first);
    await untilRunning();
    const res = await server.deliverPullRequest('opened', second);
    held.release();

    expect(await res.json()).toEqual({ status: 'queued' });
    const runs = await server.settled();
    expect(runs.map((run) => run.status)).toEqual(['completed', 'completed']);
    expect(server.github.reviewsOn('acme', 'shop', 7)).toHaveLength(1);
    expect(server.github.reviewsOn('acme', 'shop', 8)).toHaveLength(1);
  });
});

describe('Redeliver of a finished delivery', () => {
  it('queues a second review run that edits the same summary comment', async () => {
    await server.start({ model: replyingModel(REPLY) });
    const pr = addCartPullRequest();

    await server.deliverPullRequest('opened', pr, { deliveryId: 'delivery-1' });
    await server.settled();
    const again = await server.deliverPullRequest('opened', pr, { deliveryId: 'delivery-1' });

    expect(await again.json()).toEqual({ status: 'queued' });
    const runs = await server.settled();
    expect(runs.map((run) => run.status)).toEqual(['completed', 'completed']);
    const comments = server.github.commentsOn('acme', 'shop', 7);
    expect(comments).toHaveLength(1);
    const commentEdits = server.github
      .writeRequests()
      .filter(
        (request) => request.method === 'PATCH' && request.url.pathname.includes('/comments/'),
      );
    expect(commentEdits).toHaveLength(1);
    expect(commentEdits[0]!.url.pathname).toBe(
      `/repos/acme/shop/issues/comments/${comments[0]!.id}`,
    );
  });
});

describe('startup', () => {
  it('updates the options of a review-run queue that already exists', async () => {
    await withBoss(async (boss) => {
      await boss.deleteQueue(REVIEW_RUN_QUEUE);
      await boss.createQueue(REVIEW_RUN_QUEUE, {
        policy: 'exclusive',
        retryLimit: 3,
        expireInSeconds: 60,
      });
    });

    await server.start({ model: replyingModel(REPLY) });

    const queue = await withBoss((boss) => boss.getQueue(REVIEW_RUN_QUEUE));
    expect(queue).toMatchObject({
      policy: 'exclusive',
      retryLimit: 0,
      expireInSeconds: 900,
      heartbeatSeconds: 30,
    });
  });

  it('refuses a review-run queue with another policy', async () => {
    await withBoss(async (boss) => {
      await boss.deleteQueue(REVIEW_RUN_QUEUE);
      await boss.createQueue(REVIEW_RUN_QUEUE, { policy: 'standard' });
    });
    try {
      await expect(server.start({ model: replyingModel(REPLY) })).rejects.toThrow(
        /policy "standard" instead of "exclusive"/,
      );
    } finally {
      await withBoss((boss) => boss.deleteQueue(REVIEW_RUN_QUEUE));
    }
  });
});

describe('a job delivered a second time', () => {
  it('for a review run that already left queued asks neither the model nor GitHub', async () => {
    const model = replyingModel(REPLY);
    await server.start({ model });
    await server.deliverPullRequest('opened', addCartPullRequest());
    const [run] = await server.settled();
    const requestsBefore = server.github.requests.length;
    const callsBefore = model.doGenerateCalls.length;

    // pg-boss delivers at least once: the same job data can reach a worker again.
    await withBoss(async (boss) => {
      const jobId = await boss.send(REVIEW_RUN_QUEUE, { reviewRunId: run!.id });
      await untilJobDone(boss, jobId!);
    });

    expect(model.doGenerateCalls.length).toBe(callsBefore);
    expect(server.github.requests.length).toBe(requestsBefore);
    const runs = await server.settled();
    expect(runs).toEqual([run]);
  });
});
