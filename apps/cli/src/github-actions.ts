import { readFileSync } from 'node:fs';
import type { PrRef } from '@crex/core';
import { GITHUB_API_URL } from '@crex/vcs';

type Env = Record<string, string | undefined>;

/** Which pull request `crex review` works on and how it reaches GitHub. */
export interface GitHubReviewTarget {
  pr: PrRef;
  token: string;
  /** REST API root from `GITHUB_API_URL`; on GitHub Enterprise Server it points at the instance. */
  apiUrl: string;
  /** Login behind the token when known without asking GitHub. */
  login?: string;
}

/** The user behind the Actions GITHUB_TOKEN; its comments carry this login. */
export const GITHUB_ACTIONS_BOT = 'github-actions[bot]';

/** The Actions environment or event payload is not one `crex review` can work with. */
export class ActionsEnvironmentError extends Error {
  override readonly name = 'ActionsEnvironmentError';
}

/** The runner sets `GITHUB_ACTIONS=true` in every job. */
export function isGitHubActions(env: Env): boolean {
  return env.GITHUB_ACTIONS === 'true';
}

/** A GitHub Actions job either reviews one pull request or is skipped with a reason. */
export type ActionsRun =
  { kind: 'review'; target: GitHubReviewTarget } | { kind: 'skip'; reason: string };

/**
 * Reads the pull request from the event payload and the token from the job's environment, or
 * says why this job is skipped.
 */
export function readActionsRun(env: Env): ActionsRun {
  const event = env.GITHUB_EVENT_NAME;
  if (event === 'pull_request_target')
    throw new ActionsEnvironmentError(
      'pull_request_target is not supported: it runs with a write token and secrets on pull requests from forks. Trigger the workflow on pull_request instead.',
    );
  if (event !== 'pull_request')
    throw new ActionsEnvironmentError(
      `crex review runs on pull_request events in GitHub Actions; this job was triggered by ${event ?? 'an unknown event'}.`,
    );

  const payload = readEvent(env);
  const pullRequest = payload.pull_request;
  const fullName = payload.repository?.full_name ?? env.GITHUB_REPOSITORY;
  const [owner, name] = fullName?.split('/') ?? [];
  if (!pullRequest || typeof pullRequest.number !== 'number' || !owner || !name)
    throw new ActionsEnvironmentError(
      `The event file ${env.GITHUB_EVENT_PATH} has no pull request.`,
    );

  const pr: PrRef = { repo: { owner, name }, number: pullRequest.number };
  const ref = `${owner}/${name}#${pr.number}`;

  // Actions passes no secrets and a read-only GITHUB_TOKEN to a job for a fork's pull request.
  const headRepo = pullRequest.head?.repo?.full_name;
  if (headRepo !== pullRequest.base?.repo?.full_name)
    return {
      kind: 'skip',
      reason: `${ref} comes from a fork (${headRepo ?? 'deleted repository'}). In GitHub Actions a job for a fork's pull request gets no secrets and a read-only token, so CRex does not review it.`,
    };

  const vcsToken = env.CREX_VCS_TOKEN?.trim();
  const token = vcsToken || env.GITHUB_TOKEN?.trim();
  if (!token)
    throw new ActionsEnvironmentError(
      'GITHUB_TOKEN is not set. Add `GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}` to the env of the crex review step, or set CREX_VCS_TOKEN.',
    );

  return {
    kind: 'review',
    target: {
      pr,
      token,
      apiUrl: env.GITHUB_API_URL || GITHUB_API_URL,
      // GITHUB_TOKEN is an installation token: `GET /user` answers 403, but its user is fixed.
      ...(vcsToken ? {} : { login: GITHUB_ACTIONS_BOT }),
    },
  };
}

interface PullRequestEvent {
  pull_request?: {
    number?: number;
    head?: { repo?: { full_name?: string } | null };
    base?: { repo?: { full_name?: string } };
  };
  repository?: { full_name?: string };
}

function readEvent(env: Env): PullRequestEvent {
  const path = env.GITHUB_EVENT_PATH;
  if (!path) throw new ActionsEnvironmentError('GITHUB_EVENT_PATH is not set.');
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as PullRequestEvent;
  } catch (error) {
    throw new ActionsEnvironmentError(
      `Cannot read the event file ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
