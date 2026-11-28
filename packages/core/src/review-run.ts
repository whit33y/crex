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
  usage: TokenUsage;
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
  const pullRequest = await deps.vcs.getPullRequest(input.pr);
  if (pullRequest.isFork) {
    // Reviewing forks needs server mode (M2); no configuration turns this on.
    return { status: 'skipped', pullRequest, reason: 'the pull request comes from a fork' };
  }
  const config = await deps.config.load(pullRequest);

  const skipReason = reasonToSkip(pullRequest, config.triggers);
  if (skipReason) return { status: 'skipped', pullRequest, reason: skipReason };

  const context = await deps.context.prepare({
    pullRequest,
    ignore: config.ignore,
    groupTokenBudget: Math.floor(deps.model.contextWindow * GROUP_SHARE_OF_CONTEXT_WINDOW),
  });

  const findings: Finding[] = [];
  const summaries: string[] = [];
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };

  for (const group of context.groups) {
    const result = await deps.model.reviewFileGroup({
      pullRequest,
      group,
      settings: config.settings,
    });
    findings.push(...result.findings);
    summaries.push(result.summary);
    usage.inputTokens += result.usage.inputTokens;
    usage.outputTokens += result.usage.outputTokens;
  }

  let summary = summaries[0] ?? '';
  if (summaries.length > 1) {
    const merged = await deps.model.mergeSummaries({
      pullRequest,
      summaries,
      settings: config.settings,
    });
    summary = merged.summary;
    usage.inputTokens += merged.usage.inputTokens;
    usage.outputTokens += merged.usage.outputTokens;
  }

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
