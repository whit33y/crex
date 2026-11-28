import { minimatch } from 'minimatch';

/**
 * Whether a repository path matches a glob from the configuration, e.g. `src/api/**`.
 * A pattern without a slash, such as `*.snap`, matches the file name at any depth.
 */
export function matchesPath(path: string, pattern: string): boolean {
  return minimatch(path, pattern, { dot: true, matchBase: true });
}

/** Whether a repository path matches any of the globs. */
export function matchesAnyPath(path: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => matchesPath(path, pattern));
}
