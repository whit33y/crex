export interface ComposedPrompt {
  system: string;
  prompt: string;
}

/** Wraps everything that comes from the pull request: title, description, code. */
export const UNTRUSTED_TAG = 'untrusted_pull_request_data';

/** Stops untrusted text from closing the untrusted-data block early. */
export function neutralize(text: string): string {
  return text.replaceAll(`</${UNTRUSTED_TAG}`, `<\\/${UNTRUSTED_TAG}`);
}
