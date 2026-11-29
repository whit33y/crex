import { parseHunkHeader, type HunkLines } from './diff';
import type { Finding, PlacedFindings } from './domain';

/** A changed file as placement sees it: its unified diff hunks, or `null` without a patch. */
export interface DiffFile {
  path: string;
  patch: string | null;
}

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
      placed.dropped.push(
        ignoredPaths.has(finding.file)
          ? { finding, cause: 'ignored', explanation: IGNORED }
          : { finding, cause: 'not_in_diff', explanation: NOT_IN_DIFF },
      );
      continue;
    }
    const first = hunkContaining(hunks, Math.min(finding.startLine, finding.endLine));
    const last = hunkContaining(hunks, Math.max(finding.startLine, finding.endLine));
    if (first && first === last) placed.inline.push(finding);
    else placed.outsideHunks.push(finding);
  }
  return placed;
}

function parseHunks(patch: string): HunkLines[] {
  return patch.split('\n').flatMap((line) => parseHunkHeader(line) ?? []);
}

function hunkContaining(hunks: HunkLines[], line: number): HunkLines | undefined {
  return hunks.find((hunk) => line >= hunk.first && line <= hunk.last);
}
