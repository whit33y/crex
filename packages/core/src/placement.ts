import type { Finding, PlacedFindings } from './domain';

/** A changed file as placement sees it: its unified diff hunks, or `null` without a patch. */
export interface DiffFile {
  path: string;
  patch: string | null;
}

/** The new-file line range of one hunk; empty when `count` is 0 (a pure deletion). */
interface HunkRange {
  start: number;
  count: number;
}

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

export const NOT_IN_DIFF = 'the file is not part of the pull request diff';
export const IGNORED = 'the file matches an ignore pattern (defaults or review.ignore)';

/**
 * Places each finding: lines inside one diff hunk become an inline comment, lines in a changed
 * file but outside its hunks go to the summary comment, and a file outside the diff or an
 * ignored file (`ignored` paths) is dropped. GitHub rejects a whole review over one comment off
 * the diff, so only code decides this.
 */
export function placeFindings(
  findings: Finding[],
  diff: DiffFile[],
  ignored: readonly string[] = [],
): PlacedFindings {
  const hunksByPath = new Map(diff.map((file) => [file.path, parseHunks(file.patch ?? '')]));
  const ignoredPaths = new Set(ignored);
  const placed: PlacedFindings = { inline: [], outsideHunks: [], dropped: [] };

  for (const finding of findings) {
    const hunks = hunksByPath.get(finding.file);
    if (!hunks) {
      const reason = ignoredPaths.has(finding.file) ? IGNORED : NOT_IN_DIFF;
      placed.dropped.push({ finding, reason });
      continue;
    }
    const first = hunkContaining(hunks, Math.min(finding.startLine, finding.endLine));
    const last = hunkContaining(hunks, Math.max(finding.startLine, finding.endLine));
    if (first && first === last) placed.inline.push(finding);
    else placed.outsideHunks.push(finding);
  }
  return placed;
}

function parseHunks(patch: string): HunkRange[] {
  const hunks: HunkRange[] = [];
  for (const line of patch.split('\n')) {
    const match = HUNK_HEADER.exec(line);
    if (!match) continue;
    hunks.push({ start: Number(match[1]), count: match[2] === undefined ? 1 : Number(match[2]) });
  }
  return hunks;
}

function hunkContaining(hunks: HunkRange[], line: number): HunkRange | undefined {
  return hunks.find((hunk) => line >= hunk.start && line < hunk.start + hunk.count);
}
