import type { ExcerptLine, HunkExcerpt } from '@crex/core';

const MARKERS: Record<ExcerptLine['kind'], string> = { context: ' ', added: '+', removed: '-' };

/**
 * Shows a file that is too large to send whole: its hunks with surrounding lines, each line
 * prefixed with its number in the new version of the file and a diff marker, e.g.
 * `1003 + | code`. Removed lines have no number.
 */
export function renderHunks(excerpts: HunkExcerpt[]): string {
  const numbers = excerpts.flatMap((excerpt) => excerpt.lines.map((line) => line.newLine ?? 0));
  const width = String(Math.max(0, ...numbers)).length;
  const rendered = excerpts.map((excerpt) =>
    excerpt.lines
      .map((line) => {
        const number = line.newLine === null ? '' : String(line.newLine);
        return `${number.padStart(width)} ${MARKERS[line.kind]} | ${line.text}`;
      })
      .join('\n'),
  );
  return [
    '<hunks note="This file is too large to show whole. Only its changed parts are shown, with the lines around them. Each line starts with its number in the new version of the file; + marks an added line, - a removed line, which has no number.">',
    rendered.join('\n...\n'),
    '</hunks>',
  ].join('\n');
}
