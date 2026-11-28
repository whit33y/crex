/**
 * @crex/config – Config schemas, layer merging, .crex.yaml and PR override parsing.
 * See docs/03-specyfikacja-mvp.md (7.2) and D34.
 */
import type { ReviewSettings } from '@crex/core';

/** Settings used when a repository has no `.crex.yaml` (spec 7.2). */
export function defaultReviewSettings(): ReviewSettings {
  return {
    language: 'en',
    focus: {
      security: 'high',
      bugs: 'high',
      performance: 'medium',
      maintainability: 'medium',
      tests: 'low',
      style: 'off',
    },
  };
}
