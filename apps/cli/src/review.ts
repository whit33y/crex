import { createModelFromEnv, createReviewModel, structuredOutputModeFromEnv } from '@crex/ai';
import { createCrexYamlSource } from '@crex/config';
import { createApiContextProvider } from '@crex/context';
import {
  composePublication,
  performReviewRun,
  type CompletedReviewRun,
  type Finding,
  type PrRef,
} from '@crex/core';
import { createGitHubProvider, GITHUB_API_URL } from '@crex/vcs';
import { UsageError, type Command } from './args';
import type { CliIo } from './cli';

type ReviewCommand = Extract<Command, { name: 'review' }>;

/** A problem with the environment that stops the review run before it starts. */
class ReviewConfigError extends Error {
  override readonly name = 'ReviewConfigError';
}

/** `crex review`: one review run on one pull request. */
export async function review(command: ReviewCommand, io: CliIo): Promise<number> {
  if (!command.target) throw new UsageError('crex review needs --repo owner/name and --pr N.');
  const pr: PrRef = {
    repo: { owner: command.target.owner, name: command.target.name },
    number: command.target.pr,
  };

  try {
    const token = io.env.CREX_VCS_TOKEN?.trim();
    if (!token) throw new ReviewConfigError('CREX_VCS_TOKEN is required for --repo/--pr mode.');

    const vcs = createGitHubProvider({
      token,
      baseUrl: io.env.GITHUB_API_URL || GITHUB_API_URL,
      throttleAndRetry: io.githubThrottleAndRetry ?? true,
    });
    const model = createReviewModel(io.model ?? createModelFromEnv(io.env).model, {
      structuredOutput: structuredOutputModeFromEnv(io.env),
    });

    const config = createCrexYamlSource(vcs, {
      warn: (message) => io.stderr.write(`Warning: ${message}\n`),
    });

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
