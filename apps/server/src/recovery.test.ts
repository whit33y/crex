import { replyingModel, type FullFakePullRequest } from '@crex/testing';
import { describe, expect, it } from 'vitest';
import { REVIEW_RUN_QUEUE } from './queue';
import { useServer } from './testing/harness';

/**
 * Seam 1: no review run stays `queued` or `running` and no status check stays in progress after
 * a worker dies, a model hangs or the server restarts (D64, D68).
 */

const server = useServer();

const CART = 'export const total = (items: number[]) => items.reduce((a, b) => a + b, 0);\n';

function addCartPullRequest(): FullFakePullRequest {
  return server.addPullRequest({
    owner: 'acme',
    repo: 'shop',
    number: 7,
    title: 'Add cart total',
    headSha: 'head7',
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

/** A model whose call never answers, so its review run stays `running`. */
function hangingModel() {
  const model = replyingModel(REPLY);
  model.doGenerate = () => new Promise(() => {});
  return model;
}

/** A model that answers only once `release()` is called. */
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

async function until(condition: () => boolean) {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Timed out.');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Waits until some review run is `running` and returns it. */
async function untilRunning() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const run = await server.db().reviewRun.findFirst({ where: { status: 'running' } });
    if (run?.statusCheckId) return run;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('No review run started.');
}

/** Short timings, so the tests wait for cleanup and shutdown in milliseconds, not minutes. */
const FAST = { cleanupIntervalMs: 100, shutdownTimeoutMs: 1_000 };

describe('a review run whose job pg-boss has failed', () => {
  it('becomes failed with "worker stopped" and its status check completes as failure', async () => {
    await server.start({ model: hangingModel(), ...FAST });
    await server.deliverPullRequest('opened', addCartPullRequest());
    const running = await untilRunning();

    await server.withBoss((boss) => boss.fail(REVIEW_RUN_QUEUE, running.jobId!));

    const [run] = await server.settled();
    expect(run).toMatchObject({ id: running.id, status: 'failed', error: 'worker stopped' });
    expect(run!.finishedAt).not.toBeNull();
    const [checkRun, ...others] = server.github.checkRunsOn('acme', 'shop');
    expect(others).toEqual([]);
    expect(String(checkRun!.id)).toBe(running.statusCheckId);
    expect(checkRun).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(checkRun!.output?.summary).toBe('worker stopped');
  });
});

describe('a review run whose job pg-boss failed while the model was still thinking', () => {
  it('stays failed when the model answers later, and nothing is published', async () => {
    const held = heldModel();
    await server.start({ model: held.model, ...FAST });
    await server.deliverPullRequest('opened', addCartPullRequest());
    const running = await untilRunning();
    await server.withBoss((boss) => boss.fail(REVIEW_RUN_QUEUE, running.jobId!));
    const [failed] = await server.settled();
    expect(failed).toMatchObject({ status: 'failed', error: 'worker stopped' });

    held.release();
    await until(() => server.logs.some((line) => line.includes('nothing published')));

    const run = await server.db().reviewRun.findUniqueOrThrow({ where: { id: running.id } });
    expect(run).toEqual(failed);
    expect(server.github.reviewsOn('acme', 'shop', 7)).toEqual([]);
    expect(server.github.commentsOn('acme', 'shop', 7)).toEqual([]);
    const [checkRun] = server.github.checkRunsOn('acme', 'shop');
    expect(checkRun!.history.map(({ conclusion }) => conclusion)).toEqual([undefined, 'failure']);
    expect(await server.db().llmCall.count()).toBe(0);
  });
});

describe('a server stopped while a model call never answers', () => {
  it('leaves a failed review run and a failed status check after the next start, and nothing published', async () => {
    const first = await server.start({ model: hangingModel(), ...FAST });
    await server.deliverPullRequest('opened', addCartPullRequest());
    const running = await untilRunning();

    await first.close();
    await server.start({ model: replyingModel(REPLY), ...FAST });

    const run = await server.db().reviewRun.findUniqueOrThrow({ where: { id: running.id } });
    expect(run).toMatchObject({ status: 'failed', error: 'worker stopped' });
    const [checkRun, ...others] = server.github.checkRunsOn('acme', 'shop');
    expect(others).toEqual([]);
    expect(checkRun).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(server.github.reviewsOn('acme', 'shop', 7)).toEqual([]);
    expect(server.github.commentsOn('acme', 'shop', 7)).toEqual([]);
  });
});

describe('cleanup', () => {
  it('never touches a review run that finished', async () => {
    await server.start({ model: replyingModel(REPLY), ...FAST });
    await server.deliverPullRequest('opened', addCartPullRequest());
    const [finished] = await server.settled();
    expect(finished!.status).toBe('completed');
    // Even when its job is one pg-boss has failed, as a dead worker's would be.
    const failedJobId = await server.withBoss(async (boss) => {
      const id = await boss.send(
        REVIEW_RUN_QUEUE,
        { reviewRunId: finished!.id },
        { singletonKey: 'finished', startAfter: 3600 },
      );
      await boss.fail(REVIEW_RUN_QUEUE, id!);
      return id!;
    });
    await server
      .db()
      .reviewRun.update({ where: { id: finished!.id }, data: { jobId: failedJobId } });
    await new Promise((resolve) => setTimeout(resolve, 5 * FAST.cleanupIntervalMs));

    const run = await server.db().reviewRun.findUniqueOrThrow({ where: { id: finished!.id } });
    expect(run).toEqual({ ...finished, jobId: failedJobId });
    const [checkRun] = server.github.checkRunsOn('acme', 'shop');
    expect(checkRun!.history.map(({ conclusion }) => conclusion)).toEqual([undefined, 'success']);
  });
});
