import { describe, expect, it } from 'vitest';
import type { FileGroup, PullRequest } from './domain';
import type { ReviewModel, ReviewRunDeps } from './index';
import { performReviewRun } from './review-run';

/**
 * The review run outcome, at core's public interface, with in-memory ports: a pull request whose
 * context comes in two file groups.
 */

const PULL_REQUEST: PullRequest = {
  ref: { repo: { owner: 'acme', name: 'shop' }, number: 7 },
  title: 'Change the cart',
  description: '',
  author: 'octocat',
  isDraft: false,
  baseSha: 'base000',
  headSha: 'head000',
  isFork: false,
};

const fileGroup = (path: string): FileGroup => ({
  files: [{ path, status: 'added', patch: '@@ -0,0 +1 @@\n+x', content: 'x\n' }],
});

function depsWithTwoFileGroups(model: ReviewModel): ReviewRunDeps {
  return {
    vcs: {
      kind: 'github',
      getPullRequest: async () => PULL_REQUEST,
      getChangedFiles: async () => [],
      getFile: async () => null,
      publish: async () => {},
      upsertSummaryComment: async () => {},
      startStatusCheck: async () => '1',
      completeStatusCheck: async () => {},
    },
    config: {
      load: async () => ({
        settings: {
          language: 'en',
          focus: {
            security: 'high',
            bugs: 'high',
            performance: 'medium',
            maintainability: 'medium',
            tests: 'low',
            style: 'off',
          },
          paths: [],
        },
        ignore: [],
        triggers: { skipDrafts: true, skipAuthors: [] },
      }),
    },
    context: {
      level: 1,
      prepare: async () => ({
        groups: [fileGroup('src/a.ts'), fileGroup('src/b.ts')],
        notReviewed: [],
        ignored: [],
      }),
    },
    model,
  };
}

describe('the review run outcome', () => {
  it('lists every LLM call with its role, tokens and latency', async () => {
    let groupCalls = 0;
    const model: ReviewModel = {
      name: 'mock-model',
      contextWindow: 100_000,
      reviewFileGroup: async () => {
        groupCalls++;
        return {
          summary: `Group ${groupCalls}.`,
          findings: [],
          usage: { inputTokens: 100 * groupCalls, outputTokens: 20 * groupCalls },
        };
      },
      mergeSummaries: async () => ({
        summary: 'Merged.',
        usage: { inputTokens: 50, outputTokens: 10 },
      }),
    };

    const outcome = await performReviewRun(depsWithTwoFileGroups(model), {
      pr: PULL_REQUEST.ref,
    });

    expect(outcome.status).toBe('completed');
    if (outcome.status !== 'completed') return;
    expect(outcome.llmCalls).toEqual([
      { role: 'file_group', inputTokens: 100, outputTokens: 20, latencyMs: expect.any(Number) },
      { role: 'file_group', inputTokens: 200, outputTokens: 40, latencyMs: expect.any(Number) },
      { role: 'summary_merge', inputTokens: 50, outputTokens: 10, latencyMs: expect.any(Number) },
    ]);
    for (const call of outcome.llmCalls) expect(call.latencyMs).toBeGreaterThanOrEqual(0);
    // The summed usage for the footer stays as it was.
    expect(outcome.usage).toEqual({ inputTokens: 350, outputTokens: 70 });
  });
});
