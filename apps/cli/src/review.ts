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
  formatLineRange,
  formatModelFooter,
  performReviewRun,
  type CompletedReviewRun,
  type Finding,
} from '@crex/core';
import { createGitHubProvider } from '@crex/vcs';
import { UsageError, type Command } from './args';
import type { CliIo } from './cli';
import { readActionsRun, type ActionsRun } from './github-actions';
import { isGitHubActions, localReviewTarget } from './github-target';

type ReviewCommand = Extract<Command, { name: 'review' }>;

/** `crex review`: one review run on one pull request. */
export async function review(command: ReviewCommand, io: CliIo): Promise<number> {
  if (!command.target && !isGitHubActions(io.env))
    throw new UsageError('crex review needs --repo owner/name and --pr N.');

  try {
    const run: ActionsRun = command.target
      ? { kind: 'review', target: localReviewTarget(command.target, io.env) }
      : readActionsRun(io.env);
    if (run.kind === 'skip') {
      io.stdout.write(`Skipped: ${run.reason}\n`);
      return 0;
    }
    const { pr, connection } = run.target;

    const warn = (message: string) => io.stderr.write(`Warning: ${message}\n`);
    const vcs = createGitHubProvider({
      ...connection,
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

function formatDryRun(outcome: CompletedReviewRun): string {
  const { pullRequest } = outcome;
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
      ...dropped.flatMap(({ finding, explanation }) => [
        ...formatFinding(finding),
        `  Reason: ${explanation}`,
      ]),
    );
  }
  if (outcome.notReviewed.length > 0) {
    lines.push('', `Not reviewed (${outcome.notReviewed.length})`);
    lines.push(...outcome.notReviewed.map((file) => `- ${file.path}: ${file.reason}`));
  }
  lines.push('', formatModelFooter(outcome.model, outcome.usage));
  return `${lines.join('\n')}\n`;
}

function formatFinding(finding: Finding): string[] {
  return [
    '',
    `- [${finding.severity}] ${finding.category} · ${finding.file}:${formatLineRange(finding)}`,
    `  ${finding.title}`,
    ...finding.body.split('\n').map((line) => (line ? `    ${line}` : '')),
  ];
}
