/**
 * @crex/context – ContextProvider implementations: API (level 1) and workspace (level 2).
 * See docs/03-specyfikacja-mvp.md (5.4) and D38.
 */
import { matchesAnyPath } from '@crex/config';
import type {
  ContextInput,
  ContextProvider,
  NotReviewedFile,
  ReviewContext,
  ReviewFile,
  VcsProvider,
} from '@crex/core';
import { groupFiles } from './grouping';

/**
 * Level 1 context: the diff and the full changed files, read through the VCS API at the head
 * commit, split into file groups that fit the token budget of one model call. Files matching
 * an ignore glob are left out without a trace.
 */
export function createApiContextProvider(vcs: VcsProvider): ContextProvider {
  return {
    level: 1,
    async prepare({ pullRequest, ignore, groupTokenBudget }: ContextInput): Promise<ReviewContext> {
      const changed = await vcs.getChangedFiles(pullRequest.ref);
      const files: ReviewFile[] = [];
      const notReviewed: NotReviewedFile[] = [];

      for (const file of changed) {
        if (file.patch === null) {
          notReviewed.push({ path: file.path, reason: 'no diff available (binary or too large)' });
          continue;
        }
        if (matchesAnyPath(file.path, ignore)) continue;
        const content =
          file.status === 'removed'
            ? null
            : await vcs.getFile(pullRequest.ref.repo, file.path, pullRequest.headSha);
        files.push({ path: file.path, status: file.status, patch: file.patch, content });
      }

      const grouped = groupFiles(files, groupTokenBudget);
      return { groups: grouped.groups, notReviewed: [...notReviewed, ...grouped.notReviewed] };
    },
  };
}
