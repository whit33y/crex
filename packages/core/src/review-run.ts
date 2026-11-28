import type {
  Finding,
  NotReviewedFile,
  PlacedFindings,
  PrRef,
  PullRequest,
  ReviewSettings,
  TokenUsage,
} from './domain';
import { placeFindings } from './placement';
import type { ContextProvider, ReviewModel, VcsProvider } from './ports';

export interface ReviewRunDeps {
  vcs: VcsProvider;
  context: ContextProvider;
  model: ReviewModel;
}

export interface ReviewRunInput {
  pr: PrRef;
  settings: ReviewSettings;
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

export type ReviewRunOutcome = CompletedReviewRun;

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
  const context = await deps.context.prepare({
    pullRequest,
    groupTokenBudget: Math.floor(deps.model.contextWindow * GROUP_SHARE_OF_CONTEXT_WINDOW),
  });

  const findings: Finding[] = [];
  const summaries: string[] = [];
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };

  for (const group of context.groups) {
    const result = await deps.model.reviewFileGroup({
      pullRequest,
      group,
      settings: input.settings,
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
      settings: input.settings,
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
    placement: placeFindings(findings, [
      ...context.groups.flatMap((group) => group.files),
      ...context.notReviewed.map((file) => ({ path: file.path, patch: null })),
    ]),
    notReviewed: context.notReviewed,
    model: deps.model.name,
    usage,
  };
}
