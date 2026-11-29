import type {
  ChangedFile,
  FileGroup,
  Finding,
  NotReviewedFile,
  PrRef,
  Publication,
  PullRequest,
  RepoRef,
  EffectiveConfig,
  ReviewSettings,
  StatusCheckResult,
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
   * nor requests changes, then the summary comment as `upsertSummaryComment` does. Every read
   * happens before the first write, so a failed read leaves nothing on the pull request.
   */
  publish(pr: PrRef, publication: Publication): Promise<void>;
  /**
   * Edits the summary comment an earlier review run left under the same identity, found by its
   * hidden marker, or creates it when there is none.
   */
  upsertSummaryComment(pr: PrRef, body: string): Promise<void>;
  /**
   * Starts the status check `crex/review` on a commit as in progress (D49). Returns an opaque
   * id that `completeStatusCheck` takes, so completion updates the same status check.
   */
  startStatusCheck(repo: RepoRef, sha: string): Promise<string>;
  /** Completes a status check `startStatusCheck` started. */
  completeStatusCheck(repo: RepoRef, id: string, result: StatusCheckResult): Promise<void>;
}

/**
 * Reads the effective config of a review run for a pull request. It reads the repository's file
 * at the base commit, never from the pull request branch, so a pull request cannot weaken its
 * own review run (D34).
 */
export interface EffectiveConfigSource {
  load(pullRequest: PullRequest): Promise<EffectiveConfig>;
}

export interface ContextInput {
  pullRequest: PullRequest;
  /** Globs of changed files to leave out of the context. */
  ignore: string[];
  /** Estimated tokens the files of one file group may take (D38). */
  groupTokenBudget: number;
}

/** What the model gets to see for a review run, split into file groups. */
export interface ReviewContext {
  groups: FileGroup[];
  notReviewed: NotReviewedFile[];
  /** Paths of changed files left out because they match an ignore glob. */
  ignored: string[];
}

/** Builds the review context (spec 5.4). Level 1 reads everything through the VCS port. */
export interface ContextProvider {
  readonly level: 1;
  prepare(input: ContextInput): Promise<ReviewContext>;
}

/** What the model is asked about one file group. */
export interface FileGroupRequest {
  pullRequest: PullRequest;
  group: FileGroup;
  settings: ReviewSettings;
  /** Cancels the call once aborted. */
  signal?: AbortSignal | undefined;
}

/** What the model answered for one file group. */
export interface FileGroupResult {
  findings: Finding[];
  /** A short summary of what the group's changes do. */
  summary: string;
  usage: TokenUsage;
}

export interface SummaryMergeRequest {
  pullRequest: PullRequest;
  /** One short summary per file group, in group order. */
  summaries: string[];
  settings: ReviewSettings;
  /** Cancels the call once aborted. */
  signal?: AbortSignal | undefined;
}

export interface MergedSummary {
  /** 2–5 sentences on what the whole pull request changes. */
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
  /** Tokens the model takes in one call; file groups are sized from it. */
  readonly contextWindow: number;
  reviewFileGroup(request: FileGroupRequest): Promise<FileGroupResult>;
  /** The `summary_merge` role: merges the summaries of several file groups into one. */
  mergeSummaries(request: SummaryMergeRequest): Promise<MergedSummary>;
}
