import {
  fileLines,
  parseHunkHeader,
  type ExcerptLine,
  type HunkExcerpt,
  type HunkLines,
} from '@crex/core';

/** Lines of the new file shown above and below each hunk, on top of the diff's own context. */
export const SURROUNDING_LINES = 10;

interface Hunk extends HunkLines {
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
  const lines = content === null ? [] : fileLines(content);
  const contextLine = (n: number): ExcerptLine => ({
    kind: 'context',
    newLine: n,
    text: lines[n - 1] ?? '',
  });
  const hunks = parseHunks(patch);
  const excerpts: HunkExcerpt[] = [];
  let shownUpTo = 0;

  hunks.forEach((hunk, i) => {
    const nextFirst = hunks[i + 1]?.first ?? Infinity;
    const before = range(
      Math.max(1, hunk.first - surrounding, shownUpTo + 1),
      Math.min(lines.length, hunk.first - 1),
    );
    const after = range(
      hunk.last + 1,
      Math.min(lines.length, hunk.last + surrounding, nextFirst - 1),
    );
    const shown = [...before.map(contextLine), ...hunk.lines, ...after.map(contextLine)];

    const start = before[0] ?? hunk.first;
    const previous = excerpts.at(-1);
    if (previous && start <= shownUpTo + 1) previous.lines.push(...shown);
    else excerpts.push({ lines: shown });
    shownUpTo = Math.max(shownUpTo, after.at(-1) ?? hunk.last);
  });
  return excerpts;
}

function parseHunks(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let current: Hunk | undefined;
  let newLine = 0;

  for (const raw of patch.split('\n')) {
    const header = parseHunkHeader(raw);
    if (header) {
      current = { ...header, lines: [] };
      hunks.push(current);
      newLine = header.first;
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

function range(from: number, to: number): number[] {
  return to < from ? [] : Array.from({ length: to - from + 1 }, (_, i) => from + i);
}
