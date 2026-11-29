import type { PullRequest, EffectiveConfig, EffectiveConfigSource, VcsProvider } from '@crex/core';
import { parseCrexYaml } from './crex-yaml';
import { defaultEffectiveConfig } from './defaults';

export const CREX_YAML = '.crex.yaml';

export interface CrexYamlSourceOptions {
  /** Receives problems that do not stop the review run, such as unknown keys. */
  warn: (message: string) => void;
}

/**
 * Reads `.crex.yaml` through the VCS port at the pull request's base commit, never from the
 * pull request branch (D34). A missing file means defaults; an invalid one throws a
 * `ConfigError` naming the key.
 */
export function createCrexYamlSource(
  vcs: VcsProvider,
  { warn }: CrexYamlSourceOptions,
): EffectiveConfigSource {
  return {
    async load(pullRequest: PullRequest): Promise<EffectiveConfig> {
      const text = await vcs.getFile(pullRequest.ref.repo, CREX_YAML, pullRequest.baseSha);
      if (text === null) return defaultEffectiveConfig();
      const { config, warnings } = parseCrexYaml(text, CREX_YAML);
      warnings.forEach(warn);
      return config;
    },
  };
}
