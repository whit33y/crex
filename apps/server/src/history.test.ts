import { groupAwareModel, pullRequestPayload, replyingModel, type FakeFile } from '@crex/testing';
import { describe, expect, it } from 'vitest';
import { REVIEW_RUN_QUEUE } from './queue';
import { INSTALLATION_ID, useServer } from './testing/harness';

/**
 * Seam 1: the review run history (D50, D60). Signed webhooks go in; the test reads what the
 * database keeps about the review run: its findings and LLM calls, and the deliveries.
 */

const server = useServer();

const CART = [
  'export function total(items: number[]) {',
  '  let sum = 0;',
  '  for (const item of items) sum += item;',
  '  return sum;',
  '}',
  '',
  '',
  '',
  '',
  'export const VAT = 0.23;',
].join('\n');

/** `src/cart.ts` changes lines 1–4 and line 10 in two hunks; line 7 is outside both. */
const CART_PATCH = [
  '@@ -1,1 +1,4 @@',
  '-export function total(items: number[]) { return 0; }',
  '+export function total(items: number[]) {',
  '+  let sum = 0;',
  '+  for (const item of items) sum += item;',
  '+  return sum;',
  '@@ -7,1 +10,1 @@',
  '-export const VAT = 0.2;',
  '+export const VAT = 0.23;',
].join('\n');

function finding(file: string, line: number, title: string) {
  return {
    file,
    startLine: line,
    endLine: line,
    severity: 'major',
    category: 'bug',
    title,
    body: `Body of: ${title}`,
    confidence: 0.9,
  };
}

describe('findings of a completed review run', () => {
  it('are stored with where they went and why they are not inline comments', async () => {
    await server.start({
      model: replyingModel({
        summary: 'Sums the cart.',
        findings: [
          finding('src/cart.ts', 2, 'Inside a hunk'),
          finding('src/cart.ts', 7, 'Outside every hunk'),
          finding('src/elsewhere.ts', 3, 'Outside the diff'),
          finding('pnpm-lock.yaml', 1, 'In an ignored file'),
        ],
      }),
    });
    const pr = server.addPullRequest({
      owner: 'acme',
      repo: 'shop',
      number: 7,
      files: [
        { path: 'src/cart.ts', status: 'modified', patch: CART_PATCH, content: CART },
        {
          path: 'pnpm-lock.yaml',
          status: 'modified',
          patch: '@@ -1,1 +1,1 @@\n-lockfileVersion: 8\n+lockfileVersion: 9',
          content: 'lockfileVersion: 9\n',
        },
      ],
    });

    await server.deliverPullRequest('opened', pr);
    const [run] = await server.settled();

    expect(run).toMatchObject({ status: 'completed', error: null });
    const findings = await server.db().finding.findMany({ where: { reviewRunId: run!.id } });
    const byTitle = Object.fromEntries(
      findings.map((row) => [row.title, [row.placement, row.reason]]),
    );
    expect(byTitle).toEqual({
      'Inside a hunk': ['inline_comment', null],
      'Outside every hunk': ['summary_comment', 'outside_hunks'],
      'Outside the diff': ['dropped', 'not_in_diff'],
      'In an ignored file': ['dropped', 'ignored'],
    });
    expect(findings.find((row) => row.title === 'Inside a hunk')).toMatchObject({
      file: 'src/cart.ts',
      startLine: 2,
      endLine: 2,
      severity: 'major',
      category: 'bug',
      body: 'Body of: Inside a hunk',
      confidence: 0.9,
    });
  });
});

/** A new file of `lines` lines, each about 30 characters long. */
function addedFile(path: string, lines: number): FakeFile {
  const body = Array.from(
    { length: lines },
    (_, i) => `export const v${i + 1} = ${i + 1}; // ${path}`,
  );
  return {
    path,
    status: 'added',
    patch: [`@@ -0,0 +1,${lines} @@`, ...body.map((line) => `+${line}`)].join('\n'),
    content: `${body.join('\n')}\n`,
  };
}

describe('LLM calls of a completed review run', () => {
  it('are stored per call, two file groups and the summary merge, adding up to the totals', async () => {
    await server.start({
      model: groupAwareModel({
        reviewUsage: { inputTokens: 1200, outputTokens: 80 },
        mergeUsage: { inputTokens: 300, outputTokens: 40 },
      }),
      // Small enough that each file needs a file group of its own.
      env: { CREX_AI_CONTEXT_WINDOW: '4000' },
    });
    const pr = server.addPullRequest({
      owner: 'acme',
      repo: 'shop',
      number: 7,
      files: [addedFile('src/a.ts', 60), addedFile('src/b.ts', 60)],
    });

    await server.deliverPullRequest('opened', pr);
    const [run] = await server.settled();

    expect(run).toMatchObject({ status: 'completed', inputTokens: 2700, outputTokens: 200 });
    const calls = await server.db().llmCall.findMany({ where: { reviewRunId: run!.id } });
    expect(calls.map((call) => call.role).sort()).toEqual([
      'file_group',
      'file_group',
      'summary_merge',
    ]);
    for (const call of calls) {
      expect(call.modelName).toBe('mock-model');
      expect(call.latencyMs).toBeGreaterThanOrEqual(0);
    }
    expect(calls.reduce((sum, call) => sum + call.inputTokens, 0)).toBe(run!.inputTokens);
    expect(calls.reduce((sum, call) => sum + call.outputTokens, 0)).toBe(run!.outputTokens);
    expect(calls.find((call) => call.role === 'summary_merge')).toMatchObject({
      inputTokens: 300,
      outputTokens: 40,
    });
  });
});

describe('webhook deliveries', () => {
  const quietModel = () => replyingModel({ summary: 'Small change.', findings: [] });
  const smallPullRequest = () =>
    server.addPullRequest({
      owner: 'acme',
      repo: 'shop',
      number: 7,
      files: [addedFile('src/a.ts', 3)],
    });

  it('stores an ignored event with outcome ignored and no review run', async () => {
    await server.start({ model: quietModel() });
    const payload = pullRequestPayload('closed', smallPullRequest(), {
      installationId: INSTALLATION_ID,
    });
    const before = new Date();

    const res = await server.deliver('pull_request', payload, { deliveryId: 'delivery-1' });

    expect(res.status).toBe(202);
    const deliveries = await server.db().webhookDelivery.findMany();
    expect(deliveries).toEqual([
      expect.objectContaining({
        connectionId: 'github',
        deliveryId: 'delivery-1',
        event: 'pull_request',
        action: 'closed',
        outcome: 'ignored',
        reviewRunId: null,
      }),
    ]);
    expect(deliveries[0]!.receivedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(await server.db().reviewRun.count()).toBe(0);
  });

  it('stores an event without an action', async () => {
    await server.start({ model: quietModel() });

    await server.deliver('ping', { zen: 'Keep it logically awesome.' }, { deliveryId: 'ping-1' });

    expect(await server.db().webhookDelivery.findMany()).toEqual([
      expect.objectContaining({
        deliveryId: 'ping-1',
        event: 'ping',
        action: null,
        outcome: 'ignored',
      }),
    ]);
  });

  it('points at the review run it queued', async () => {
    await server.start({ model: quietModel() });

    await server.deliverPullRequest('opened', smallPullRequest(), { deliveryId: 'delivery-2' });
    const [run] = await server.settled();

    expect(await server.db().webhookDelivery.findMany()).toEqual([
      expect.objectContaining({
        connectionId: 'github',
        deliveryId: 'delivery-2',
        event: 'pull_request',
        action: 'opened',
        outcome: 'queued',
        reviewRunId: run!.id,
      }),
    ]);
  });

  it('stores each delivery of a redelivered id as its own row (D63)', async () => {
    await server.start({ model: quietModel() });
    const pr = smallPullRequest();

    await server.deliverPullRequest('opened', pr, { deliveryId: 'same' });
    await server.settled();
    await server.deliverPullRequest('opened', pr, { deliveryId: 'same' });
    await server.settled();

    expect(await server.db().webhookDelivery.count({ where: { deliveryId: 'same' } })).toBe(2);
  });

  it('is stored before its job is queued, and a job that cannot be queued leaves no review run', async () => {
    await server.start({ model: quietModel() });
    // Without the queue, queueing the job fails.
    await server.withBoss((boss) => boss.deleteQueue(REVIEW_RUN_QUEUE));

    const res = await server.deliverPullRequest('opened', smallPullRequest(), {
      deliveryId: 'delivery-3',
    });

    expect(res.status).toBe(500);
    expect(await server.db().webhookDelivery.findMany()).toEqual([
      expect.objectContaining({
        deliveryId: 'delivery-3',
        event: 'pull_request',
        action: 'opened',
        outcome: null,
        reviewRunId: null,
      }),
    ]);
    expect(await server.db().reviewRun.count()).toBe(0);
  });

  it('leaves no row for a delivery with a bad signature', async () => {
    await server.start({ model: quietModel() });

    const res = await server.deliverPullRequest('opened', smallPullRequest(), {
      signature: `sha256=${'0'.repeat(64)}`,
    });

    expect(res.status).toBe(401);
    expect(await server.db().webhookDelivery.count()).toBe(0);
  });
});

describe('the HTTP API', () => {
  it('serves none of the history before M4 (D50)', async () => {
    const running = await server.start({
      model: replyingModel({ summary: 'Small change.', findings: [] }),
    });
    const pr = server.addPullRequest({
      owner: 'acme',
      repo: 'shop',
      number: 7,
      files: [addedFile('src/a.ts', 3)],
    });
    await server.deliverPullRequest('opened', pr);
    const [run] = await server.settled();

    for (const path of [
      '/api/v1/review-runs',
      `/api/v1/review-runs/${run!.id}`,
      `/api/v1/review-runs/${run!.id}/findings`,
      '/api/v1/findings',
      '/api/v1/llm-calls',
      '/api/v1/webhook-deliveries',
      '/api/v1/deliveries',
      '/api/v1/repositories',
    ]) {
      const res = await running.app.request(path);
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).not.toContain(run!.id);
    }
  });
});
