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
 * One review run over a pull request: read it, build the context, ask the model about each
 * file group and collect the result. Publishing is left to the caller.
 */
export async function performReviewRun(
  deps: ReviewRunDeps,
  input: ReviewRunInput,
): Promise<ReviewRunOutcome> {
  const pullRequest = await deps.vcs.getPullRequest(input.pr);
  const context = await deps.context.prepare({ pullRequest });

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
