/** The new-file lines one diff hunk covers. */
export interface HunkLines {
  /** First new-file line the hunk covers; for a pure deletion, the line after it. */
  first: number;
  /** Last new-file line the hunk covers; `first - 1` for a pure deletion, which covers none. */
  last: number;
}

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/** Reads a unified diff hunk header such as `@@ -3,2 +3,3 @@`; `undefined` for any other line. */
export function parseHunkHeader(line: string): HunkLines | undefined {
  const match = HUNK_HEADER.exec(line);
  if (!match) return undefined;
  const start = Number(match[1]);
  const count = match[2] === undefined ? 1 : Number(match[2]);
  // A pure deletion (`+5,0`) names the line before the gap.
  const first = count > 0 ? start : start + 1;
  return { first, last: first + count - 1 };
}

/** The lines of a file's content; a final newline does not start an extra empty line. */
export function fileLines(content: string): string[] {
  return (content.endsWith('\n') ? content.slice(0, -1) : content).split('\n');
}
