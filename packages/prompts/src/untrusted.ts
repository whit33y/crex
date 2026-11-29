import type { PullRequest } from '@crex/core';

export interface ComposedPrompt {
  system: string;
  prompt: string;
}

/** The first line of every system prompt. */
export const IDENTITY = 'You are CRex, a careful senior engineer reviewing a pull request.';

/** Wraps everything that comes from the pull request: title, description, code. */
export const UNTRUSTED_TAG = 'untrusted_pull_request_data';

/**
 * The untrusted-data block of a prompt: the pull request's title and description, then `parts`,
 * which the caller has already neutralized.
 */
export function untrustedBlock(pullRequest: PullRequest, parts: string[]): string {
  return [
    `<${UNTRUSTED_TAG}>`,
    `<title>${neutralize(pullRequest.title)}</title>`,
    `<description>${neutralize(pullRequest.description)}</description>`,
    ...parts,
    `</${UNTRUSTED_TAG}>`,
  ].join('\n');
}

/** Stops untrusted text from closing the untrusted-data block early. */
export function neutralize(text: string): string {
  return text.replaceAll(`</${UNTRUSTED_TAG}`, `<\\/${UNTRUSTED_TAG}`);
}
