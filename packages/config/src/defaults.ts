import type { EffectiveConfig, ReviewSettings } from '@crex/core';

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
    paths: [],
  };
}

/**
 * Files no review run sends to the model: lockfiles, build output, minified, binary and
 * generated files. `review.ignore` in `.crex.yaml` is appended to this list.
 */
export const DEFAULT_IGNORE: readonly string[] = [
  // Lockfiles
  '*.lock',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'go.sum',
  // Build output
  '**/dist/**',
  // Minified files and source maps
  '*.min.js',
  '*.min.css',
  '*.map',
  // Binary files
  '*.{png,jpg,jpeg,gif,webp,ico,bmp,tiff,pdf,zip,gz,tgz,bz2,xz,7z,rar,jar,war}',
  '*.{woff,woff2,ttf,otf,eot,mp3,mp4,wav,ogg,mov,avi,wasm,exe,dll,so,dylib,class,pyc,o,a}',
  // Generated files
  '*.generated.*',
  '**/__generated__/**',
  '*.pb.go',
  '*_pb2.py',
];

/** The effective config of a review run in a repository without `.crex.yaml` (spec 7.2). */
export function defaultEffectiveConfig(): EffectiveConfig {
  return {
    settings: defaultReviewSettings(),
    ignore: [...DEFAULT_IGNORE],
    triggers: { skipDrafts: true, skipAuthors: ['dependabot[bot]', 'renovate[bot]'] },
  };
}
