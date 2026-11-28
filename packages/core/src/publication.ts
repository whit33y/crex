import {
  SEVERITIES,
  type Finding,
  type InlineComment,
  type Publication,
  type TokenUsage,
} from './domain';
import type { CompletedReviewRun } from './review-run';

/**
 * Turns a completed review run into its Publication: one inline comment per finding inside a
 * hunk, and the summary comment with the description, the count of published findings per
 * severity, the findings outside hunks, the files not reviewed and the model footer (D37).
 */
export function composePublication(run: CompletedReviewRun): Publication {
  return {
    commitSha: run.pullRequest.headSha,
    summaryComment: composeSummaryComment(run),
    inlineComments: run.placement.inline.map(toInlineComment),
  };
}

function toInlineComment(finding: Finding): InlineComment {
  return {
    path: finding.file,
    startLine: Math.min(finding.startLine, finding.endLine),
    endLine: Math.max(finding.startLine, finding.endLine),
    body: `${findingHeading(finding)}\n\n${finding.body}`,
  };
}

function composeSummaryComment(run: CompletedReviewRun): string {
  const { inline, outsideHunks } = run.placement;
  const sections = [
    '## CRex summary',
    run.summary.trim(),
    severityCounts([...inline, ...outsideHunks]),
  ];

  if (outsideHunks.length > 0) {
    sections.push(
      [
        '### Findings outside the changed lines',
        ...outsideHunks.map(
          (finding) =>
            `- \`${finding.file}:${formatLineRange(finding)}\` ${findingHeading(finding)}\n\n${indent(finding.body)}`,
        ),
      ].join('\n\n'),
    );
  }

  if (run.notReviewed.length > 0) {
    sections.push(
      [
        '### Not reviewed',
        run.notReviewed.map((file) => `- \`${file.path}\`: ${file.reason}`).join('\n'),
      ].join('\n\n'),
    );
  }

  sections.push(`---\n<sub>${formatModelFooter(run.model, run.usage)}</sub>`);
  return `${sections.join('\n\n')}\n`;
}

function severityCounts(published: Finding[]): string {
  if (published.length === 0) return '**Findings:** none';
  const counts = SEVERITIES.map(
    (severity) => [severity, published.filter((f) => f.severity === severity).length] as const,
  )
    .filter(([severity, count]) => severity !== 'nit' || count > 0)
    .map(([severity, count]) => `${count} ${severity}`);
  return `**Findings:** ${counts.join(' · ')}`;
}

function findingHeading(finding: Finding): string {
  return `**[${finding.severity}] ${finding.category}:** ${finding.title}`;
}

/** The model and the tokens of a review run, e.g. `Model: m · Tokens: 100 in / 20 out`. */
export function formatModelFooter(model: string, usage: TokenUsage): string {
  return `Model: ${model} · Tokens: ${usage.inputTokens} in / ${usage.outputTokens} out`;
}

/** The lines of a finding, e.g. `12` or `12-15`. */
export function formatLineRange(finding: Finding): string {
  const start = Math.min(finding.startLine, finding.endLine);
  const end = Math.max(finding.startLine, finding.endLine);
  return start === end ? `${start}` : `${start}-${end}`;
}

function indent(markdown: string): string {
  return markdown
    .split('\n')
    .map((line) => (line ? `  ${line}` : ''))
    .join('\n');
}
