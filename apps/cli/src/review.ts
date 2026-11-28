import {
  contextWindowFromEnv,
  createModelFromEnv,
  createReviewModel,
  structuredOutputModeFromEnv,
} from '@crex/ai';
import { createCrexYamlSource } from '@crex/config';
import { createApiContextProvider } from '@crex/context';
import {
  composePublication,
  performReviewRun,
  type CompletedReviewRun,
  type Finding,
} from '@crex/core';
import { createGitHubProvider, GITHUB_API_URL } from '@crex/vcs';
import { UsageError, type Command, type ReviewTarget } from './args';
import type { CliIo } from './cli';
import {
  isGitHubActions,
  readActionsRun,
  type ActionsRun,
  type GitHubReviewTarget,
} from './github-actions';

type ReviewCommand = Extract<Command, { name: 'review' }>;

/** A problem with the environment that stops the review run before it starts. */
class ReviewConfigError extends Error {
  override readonly name = 'ReviewConfigError';
}

/** `crex review`: one review run on one pull request. */
export async function review(command: ReviewCommand, io: CliIo): Promise<number> {
  if (!command.target && !isGitHubActions(io.env))
    throw new UsageError('crex review needs --repo owner/name and --pr N.');

  try {
    const run: ActionsRun = command.target
      ? { kind: 'review', target: localReview(command.target, io.env) }
      : readActionsRun(io.env);
    if (run.kind === 'skip') {
      io.stdout.write(`Skipped: ${run.reason}\n`);
      return 0;
    }
    const { pr, token, apiUrl, login } = run.target;

    const warn = (message: string) => io.stderr.write(`Warning: ${message}\n`);
    const vcs = createGitHubProvider({
      token,
      baseUrl: apiUrl,
      ...(login ? { login } : {}),
      throttleAndRetry: io.githubThrottleAndRetry ?? true,
      warn,
    });
    const languageModel = io.model ?? createModelFromEnv(io.env).model;
    const model = createReviewModel(languageModel, {
      structuredOutput: structuredOutputModeFromEnv(io.env),
      contextWindow: contextWindowFromEnv(io.env, languageModel.modelId),
    });

    const config = createCrexYamlSource(vcs, { warn });

    const outcome = await performReviewRun(
      { vcs, config, context: createApiContextProvider(vcs), model },
      { pr },
    );
    if (outcome.status === 'skipped') {
      io.stdout.write(`Review run skipped: ${outcome.reason}.\n`);
      return 0;
    }
    if (command.dryRun) {
      io.stdout.write(formatDryRun(outcome));
      return 0;
    }
    const publication = composePublication(outcome);
    await vcs.publish(pr, publication);
    io.stdout.write(
      `Published to ${pr.repo.owner}/${pr.repo.name}#${pr.number}: ${publication.inlineComments.length} inline comment(s) and the summary comment.\n`,
    );
    return 0;
  } catch (error) {
    io.stderr.write(
      `crex review failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}

/** Local mode: the pull request from `--repo`/`--pr`, the token from CREX_VCS_TOKEN. */
function localReview(target: ReviewTarget, env: CliIo['env']): GitHubReviewTarget {
  const token = env.CREX_VCS_TOKEN?.trim();
  if (!token) throw new ReviewConfigError('CREX_VCS_TOKEN is required for --repo/--pr mode.');
  return {
    pr: { repo: { owner: target.owner, name: target.name }, number: target.pr },
    token,
    apiUrl: env.GITHUB_API_URL || GITHUB_API_URL,
  };
}

function formatDryRun(outcome: CompletedReviewRun): string {
  const { pullRequest, usage } = outcome;
  const { repo, number } = pullRequest.ref;
  const lines = [
    `Dry run: nothing was published to ${repo.owner}/${repo.name}#${number} (${pullRequest.title}).`,
    '',
    'Summary',
    outcome.summary,
    '',
    `Findings (${outcome.findings.length})`,
  ];
  const { inline, outsideHunks, dropped } = outcome.placement;
  lines.push('', `Inline comments (${inline.length})`, ...inline.flatMap(formatFinding));
  lines.push(
    '',
    `In the summary comment, outside the diff hunks (${outsideHunks.length})`,
    ...outsideHunks.flatMap(formatFinding),
  );
  if (dropped.length > 0) {
    lines.push('', `Dropped (${dropped.length})`);
    lines.push(
      ...dropped.flatMap(({ finding, reason }) => [
        ...formatFinding(finding),
        `  Reason: ${reason}`,
      ]),
    );
  }
  if (outcome.notReviewed.length > 0) {
    lines.push('', `Not reviewed (${outcome.notReviewed.length})`);
    lines.push(...outcome.notReviewed.map((file) => `- ${file.path}: ${file.reason}`));
  }
  lines.push(
    '',
    `Model: ${outcome.model} · Tokens: ${usage.inputTokens} in / ${usage.outputTokens} out`,
  );
  return `${lines.join('\n')}\n`;
}

function formatFinding(finding: Finding): string[] {
  const range =
    finding.startLine === finding.endLine
      ? `${finding.startLine}`
      : `${finding.startLine}-${finding.endLine}`;
  return [
    '',
    `- [${finding.severity}] ${finding.category} · ${finding.file}:${range}`,
    `  ${finding.title}`,
    ...finding.body.split('\n').map((line) => (line ? `    ${line}` : '')),
  ];
}
