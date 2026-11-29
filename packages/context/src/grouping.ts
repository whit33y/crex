import type { FileGroup, NotReviewedFile, ReviewFile } from '@crex/core';
import { renderedFileLength } from '@crex/prompts';
import { hunksWithContext } from './hunks';

/**
 * Characters per token for a rough estimate without the model's tokenizer. Code tokenizes worse
 * than prose, so this errs on the side of smaller groups.
 */
const CHARS_PER_TOKEN = 3;

/** Estimated tokens of one file as the prompt shows it. */
export function estimateFileTokens(file: ReviewFile): number {
  return Math.ceil(renderedFileLength(file) / CHARS_PER_TOKEN);
}

export const TOO_LARGE =
  "too large for the model's context window, even as hunks (set CREX_AI_CONTEXT_WINDOW if the model takes more)";

/**
 * Splits files into file groups of at most `budget` estimated tokens, keeping the pull
 * request's order; each file lands in exactly one group. A file too large for a group on its
 * own goes in as hunks with surrounding lines, and is left out when even those do not fit.
 */
export function groupFiles(
  files: ReviewFile[],
  budget: number,
): { groups: FileGroup[]; notReviewed: NotReviewedFile[] } {
  const groups: FileGroup[] = [];
  const notReviewed: NotReviewedFile[] = [];
  let current: ReviewFile[] = [];
  let used = 0;

  for (const changed of files) {
    const file = fitToBudget(changed, budget);
    if (!file) {
      notReviewed.push({ path: changed.path, reason: TOO_LARGE });
      continue;
    }
    const cost = estimateFileTokens(file);
    if (current.length > 0 && used + cost > budget) {
      groups.push({ files: current });
      current = [];
      used = 0;
    }
    current.push(file);
    used += cost;
  }
  if (current.length > 0) groups.push({ files: current });
  return { groups, notReviewed };
}

function fitToBudget(file: ReviewFile, budget: number): ReviewFile | undefined {
  if (estimateFileTokens(file) <= budget) return file;
  const asHunks: ReviewFile = {
    ...file,
    content: null,
    hunks: hunksWithContext(file.patch, file.content),
  };
  return estimateFileTokens(asHunks) <= budget ? asHunks : undefined;
}
