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
import type { ContextProvider, ReviewConfigSource, ReviewModel, VcsProvider } from './ports';

export interface ReviewRunDeps {
  vcs: VcsProvider;
  config: ReviewConfigSource;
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
 * One review run over a pull request: read it, build the context, ask the model about each
 * file group and collect the result. Publishing is left to the caller.
 */
export async function performReviewRun(
  deps: ReviewRunDeps,
  input: ReviewRunInput,
): Promise<ReviewRunOutcome> {
  const pullRequest = await deps.vcs.getPullRequest(input.pr);
  const config = await deps.config.load(pullRequest);

  const skipReason = reasonToSkip(pullRequest, config.triggers);
  if (skipReason) return { status: 'skipped', pullRequest, reason: skipReason };

  const context = await deps.context.prepare({ pullRequest, ignore: config.ignore });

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

  return {
    status: 'completed',
    pullRequest,
    summary: summaries.join(' '),
    findings,
    placement: placeFindings(findings, [
      ...context.groups.flatMap((group) => group.files),
      ...context.notReviewed.map((file) => ({ path: file.path, patch: null })),
    ]),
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
