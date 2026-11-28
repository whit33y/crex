import type {
  ChangedFile,
  FileGroup,
  Finding,
  NotReviewedFile,
  PrRef,
  PullRequest,
  RepoRef,
  ReviewConfig,
  ReviewSettings,
  TokenUsage,
} from './domain';

/**
 * The VCS port (spec 5.1). M1 needs only the read operations below; publishing, webhooks,
 * permissions and threads are added by the milestones that use them. No provider SDK type
 * crosses this boundary.
 */
export interface VcsProvider {
  readonly kind: 'github';
  getPullRequest(pr: PrRef): Promise<PullRequest>;
  getChangedFiles(pr: PrRef): Promise<ChangedFile[]>;
  /** File content at a commit, or `null` when the file does not exist there. */
  getFile(repo: RepoRef, path: string, sha: string): Promise<string | null>;
}

/**
 * Reads the configuration of a review run for a pull request. It reads the repository's file
 * at the base commit, never from the pull request branch, so a pull request cannot weaken its
 * own review run (D34).
 */
export interface ReviewConfigSource {
  load(pullRequest: PullRequest): Promise<ReviewConfig>;
}

export interface ContextInput {
  pullRequest: PullRequest;
  /** Globs of changed files to leave out of the context. */
  ignore: string[];
}

/** What the model gets to see for a review run, split into file groups. */
export interface ReviewContext {
  groups: FileGroup[];
  notReviewed: NotReviewedFile[];
}

/** Builds the review context (spec 5.4). Level 1 reads everything through the VCS port. */
export interface ContextProvider {
  readonly level: 1;
  prepare(input: ContextInput): Promise<ReviewContext>;
}

export interface FileGroupReviewRequest {
  pullRequest: PullRequest;
  group: FileGroup;
  settings: ReviewSettings;
}

export interface FileGroupReview {
  findings: Finding[];
  /** A short summary of what the group's changes do. */
  summary: string;
  usage: TokenUsage;
}

/**
 * Core's own model port. Core must not import the AI SDK, so the AI package implements this
 * on top of it, and tests plug a mock language model in behind it.
 */
export interface ReviewModel {
  /** Name shown to people, e.g. in the summary comment footer. */
  readonly name: string;
  reviewFileGroup(request: FileGroupReviewRequest): Promise<FileGroupReview>;
}
