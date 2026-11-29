import type {
  Finding,
  NotReviewedFile,
  PlacedFindings,
  PrRef,
  PullRequest,
  ReviewTriggers,
  TokenUsage,
} from './domain';
import { placeFindings } from './placement';
import type { ContextProvider, EffectiveConfigSource, ReviewModel, VcsProvider } from './ports';

export interface ReviewRunDeps {
  vcs: VcsProvider;
  config: EffectiveConfigSource;
  context: ContextProvider;
  model: ReviewModel;
}

export interface ReviewRunInput {
  pr: PrRef;
  /** Stops the review run between steps and cancels LLM calls once aborted. */
  signal?: AbortSignal;
}

export interface CompletedReviewRun {
  status: 'completed';
  pullRequest: PullRequest;
  /** 2–5 sentences on what the pull request changes. */
  summary: string;
  /** Every finding the model returned. */
  findings: Finding[];
  /** Where each finding goes: inline comment, summary comment or dropped. */
  placement: PlacedFindings;
  notReviewed: NotReviewedFile[];
  /** Model name, for the footer. */
  model: string;
  /** Summed over every LLM call, for the footer. */
  usage: TokenUsage;
  /** Every LLM call of the review run, in order, for the review run history. */
  llmCalls: LlmCall[];
}

/**
 * The part an LLM call plays in a review run (spec 5.3): reviewing one file group, or merging
 * the summaries of several file groups into one.
 */
export type LlmCallRole = 'file_group' | 'summary_merge';

/** One LLM call: one file group review or the summary merge. */
export interface LlmCall extends TokenUsage {
  role: LlmCallRole;
  /** Wall-clock time from request to answer, in milliseconds. */
  latencyMs: number;
}

/** The review run stopped before asking the model, e.g. for a draft pull request. */
export interface SkippedReviewRun {
  status: 'skipped';
  pullRequest: PullRequest;
  /** Why, in words for the log. */
  reason: string;
}

export type ReviewRunOutcome = CompletedReviewRun | SkippedReviewRun;

/**
 * Share of the model's context window one file group may fill (D38). The rest is left for the
 * instructions, the pull request description and the model's reply.
 */
export const GROUP_SHARE_OF_CONTEXT_WINDOW = 0.6;

/**
 * One review run over a pull request: read it, build the context, ask the model about each
 * file group, merge the group summaries when there are several, and collect the result.
 * Publishing is left to the caller.
 */
export async function performReviewRun(
  deps: ReviewRunDeps,
  input: ReviewRunInput,
): Promise<ReviewRunOutcome> {
  const { signal } = input;
  const pullRequest = await deps.vcs.getPullRequest(input.pr);
  const config = await deps.config.load(pullRequest);
  signal?.throwIfAborted();

  const skipReason = reasonToSkip(pullRequest, config.triggers);
  if (skipReason) return { status: 'skipped', pullRequest, reason: skipReason };

  const context = await deps.context.prepare({
    pullRequest,
    ignore: config.ignore,
    groupTokenBudget: Math.floor(deps.model.contextWindow * GROUP_SHARE_OF_CONTEXT_WINDOW),
  });

  const findings: Finding[] = [];
  const summaries: string[] = [];
  const llmCalls: LlmCall[] = [];
  const timed = async <T extends { usage: TokenUsage }>(
    role: LlmCallRole,
    call: () => Promise<T>,
  ): Promise<T> => {
    signal?.throwIfAborted();
    const started = performance.now();
    const result = await call();
    llmCalls.push({
      role,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      latencyMs: Math.round(performance.now() - started),
    });
    return result;
  };

  for (const group of context.groups) {
    const result = await timed('file_group', () =>
      deps.model.reviewFileGroup({ pullRequest, group, settings: config.settings, signal }),
    );
    findings.push(...result.findings);
    summaries.push(result.summary);
  }

  signal?.throwIfAborted();
  let summary = summaries[0] ?? '';
  if (summaries.length > 1) {
    const merged = await timed('summary_merge', () =>
      deps.model.mergeSummaries({ pullRequest, summaries, settings: config.settings, signal }),
    );
    summary = merged.summary;
  }

  const usage: TokenUsage = {
    inputTokens: llmCalls.reduce((sum, call) => sum + call.inputTokens, 0),
    outputTokens: llmCalls.reduce((sum, call) => sum + call.outputTokens, 0),
  };

  return {
    status: 'completed',
    pullRequest,
    summary,
    findings,
    placement: placeFindings(
      findings,
      [
        ...context.groups.flatMap((group) => group.files),
        ...context.notReviewed.map((file) => ({ path: file.path, patch: null })),
      ],
      context.ignored,
    ),
    notReviewed: context.notReviewed,
    model: deps.model.name,
    usage,
    llmCalls,
  };
}

function reasonToSkip(pullRequest: PullRequest, triggers: ReviewTriggers): string | null {
  if (triggers.skipDrafts && pullRequest.isDraft) {
    return 'the pull request is a draft and triggers.skipDrafts is on';
  }
  if (triggers.skipAuthors.includes(pullRequest.author)) {
    return `the author ${pullRequest.author} is listed in triggers.skipAuthors`;
  }
  return null;
}
