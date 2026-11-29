import type { RepoRef, VcsProvider } from '@crex/core';
import type { GitHubApp } from '@crex/vcs';

/** The one VCS connection of M2, defined by the environment (D58). */
export const GITHUB_CONNECTION = 'github';

/** A stored repository, as far as reaching it on GitHub goes. */
export interface StoredRepository {
  /** `owner/name`. */
  fullName: string;
  installationId: bigint | null;
}

/** `acme/shop` -> `{ owner: 'acme', name: 'shop' }`. */
export function repoRefOf(repository: StoredRepository): RepoRef {
  const [owner = '', name = ''] = repository.fullName.split('/');
  return { owner, name };
}

/** The VCS port authenticated as the App installation that covers the repository. */
export function installationOf(github: GitHubApp, repository: StoredRepository): VcsProvider {
  if (repository.installationId === null) {
    throw new Error(`No GitHub App installation is known for ${repository.fullName}.`);
  }
  return github.installation(Number(repository.installationId));
}
