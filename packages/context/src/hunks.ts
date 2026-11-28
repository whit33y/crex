import type { ExcerptLine, HunkExcerpt } from '@crex/core';

/** Lines of the new file shown above and below each hunk, on top of the diff's own context. */
export const SURROUNDING_LINES = 10;

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

interface Hunk {
  /** First new-file line the hunk covers; for a pure deletion, the line after it. */
  first: number;
  /** Last new-file line the hunk covers; `first - 1` for a pure deletion. */
  last: number;
  lines: ExcerptLine[];
}

/**
 * The patch's hunks with up to `surrounding` lines of the new file around each, numbered by
 * the new version so that findings refer to real lines. Hunks whose surroundings touch are
 * merged into one excerpt.
 */
export function hunksWithContext(
  patch: string,
  content: string | null,
  surrounding: number = SURROUNDING_LINES,
): HunkExcerpt[] {
  const fileLines = content === null ? [] : splitLines(content);
  const contextLine = (n: number): ExcerptLine => ({
    kind: 'context',
    newLine: n,
    text: fileLines[n - 1] ?? '',
  });
  const hunks = parseHunks(patch);
  const excerpts: HunkExcerpt[] = [];
  let shownUpTo = 0;

  hunks.forEach((hunk, i) => {
    const nextFirst = hunks[i + 1]?.first ?? Infinity;
    const before = range(
      Math.max(1, hunk.first - surrounding, shownUpTo + 1),
      Math.min(fileLines.length, hunk.first - 1),
    );
    const after = range(
      hunk.last + 1,
      Math.min(fileLines.length, hunk.last + surrounding, nextFirst - 1),
    );
    const lines = [...before.map(contextLine), ...hunk.lines, ...after.map(contextLine)];

    const start = before[0] ?? hunk.first;
    const previous = excerpts.at(-1);
    if (previous && start <= shownUpTo + 1) previous.lines.push(...lines);
    else excerpts.push({ lines });
    shownUpTo = Math.max(shownUpTo, after.at(-1) ?? hunk.last);
  });
  return excerpts;
}

function parseHunks(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let current: Hunk | undefined;
  let newLine = 0;

  for (const raw of patch.split('\n')) {
    const header = HUNK_HEADER.exec(raw);
    if (header) {
      const start = Number(header[1]);
      const count = header[2] === undefined ? 1 : Number(header[2]);
      const first = count > 0 ? start : start + 1;
      current = { first, last: first + count - 1, lines: [] };
      hunks.push(current);
      newLine = first;
      continue;
    }
    if (!current || raw === '') continue;
    const text = raw.slice(1);
    if (raw.startsWith('+')) current.lines.push({ kind: 'added', newLine: newLine++, text });
    else if (raw.startsWith('-')) current.lines.push({ kind: 'removed', newLine: null, text });
    else if (raw.startsWith(' ')) current.lines.push({ kind: 'context', newLine: newLine++, text });
    // `\ No newline at end of file` belongs to neither side.
  }
  return hunks;
}

function splitLines(content: string): string[] {
  return (content.endsWith('\n') ? content.slice(0, -1) : content).split('\n');
}

function range(from: number, to: number): number[] {
  return to < from ? [] : Array.from({ length: to - from + 1 }, (_, i) => from + i);
}
