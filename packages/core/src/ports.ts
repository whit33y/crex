import type {
  ChangedFile,
  FileGroup,
  Finding,
  NotReviewedFile,
  PrRef,
  Publication,
  PullRequest,
  RepoRef,
  ReviewConfig,
  ReviewSettings,
  TokenUsage,
} from './domain';

/**
 * The VCS port (spec 5.1). M1 needs the read operations and publishing below; webhooks,
 * permissions and threads are added by the milestones that use them. No provider SDK type
 * crosses this boundary.
 */
export interface VcsProvider {
  readonly kind: 'github';
  getPullRequest(pr: PrRef): Promise<PullRequest>;
  getChangedFiles(pr: PrRef): Promise<ChangedFile[]>;
  /** File content at a commit, or `null` when the file does not exist there. */
  getFile(repo: RepoRef, path: string, sha: string): Promise<string | null>;
  /**
   * Sends the publication: the inline comments as one provider review that neither approves
   * nor requests changes, then the summary comment through `upsertSummaryComment`.
   */
  publish(pr: PrRef, publication: Publication): Promise<void>;
  /**
   * Edits the summary comment an earlier review run left under the same identity, found by its
   * hidden marker, or creates it when there is none.
   */
  upsertSummaryComment(pr: PrRef, body: string): Promise<void>;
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
