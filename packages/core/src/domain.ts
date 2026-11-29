/** A repository on a VCS provider, e.g. `whit33y/crex`. */
export interface RepoRef {
  owner: string;
  name: string;
}

/** A pull request within a repository. */
export interface PrRef {
  repo: RepoRef;
  number: number;
}

/** The pull request as a review run sees it. Title, description and code are untrusted data. */
export interface PullRequest {
  ref: PrRef;
  title: string;
  description: string;
  author: string;
  isDraft: boolean;
  baseSha: string;
  headSha: string;
  /** The head branch lives in a different repository than the base. */
  isFork: boolean;
}

export type ChangedFileStatus = 'added' | 'modified' | 'removed' | 'renamed';

/** One file changed by the pull request, as reported by the VCS. */
export interface ChangedFile {
  path: string;
  previousPath?: string;
  status: ChangedFileStatus;
  /** Unified diff hunks. `null` when the VCS gives no patch (binary or too large). */
  patch: string | null;
}

/** A changed file prepared for the model: its patch and its full content at the head commit. */
export interface ReviewFile {
  path: string;
  status: ChangedFileStatus;
  patch: string;
  /** Full content at the head commit; `null` for a removed file or a file sent as hunks. */
  content: string | null;
  /**
   * Set when the file is too large for a file group on its own (D38): its diff hunks with
   * surrounding lines, numbered by the new version of the file, shown instead of the patch and
   * the full content.
   */
  hunks?: HunkExcerpt[];
}

/** One line of a hunk excerpt. */
export interface ExcerptLine {
  kind: 'context' | 'added' | 'removed';
  /** Line number in the new version of the file; `null` for a removed line. */
  newLine: number | null;
  text: string;
}

/** A diff hunk, or several close ones, with the lines around it. */
export interface HunkExcerpt {
  lines: ExcerptLine[];
}

/** A set of files reviewed together in one LLM call. */
export interface FileGroup {
  files: ReviewFile[];
}

/** A changed file that never reached the model, with the reason. */
export interface NotReviewedFile {
  path: string;
  reason: string;
}

export const SEVERITIES = ['critical', 'major', 'minor', 'nit'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const CATEGORIES = [
  'security',
  'bug',
  'performance',
  'maintainability',
  'tests',
  'style',
  'docs',
  'requirements',
] as const;
export type Category = (typeof CATEGORIES)[number];

/** A single issue the model reports. Lines refer to the new version of the file. */
export interface Finding {
  file: string;
  startLine: number;
  endLine: number;
  severity: Severity;
  category: Category;
  /** One sentence. */
  title: string;
  /** Markdown reasoning. */
  body: string;
  /** 0..1 */
  confidence: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export const FOCUS_AREAS = [
  'security',
  'bugs',
  'performance',
  'maintainability',
  'tests',
  'style',
] as const;
export type FocusArea = (typeof FOCUS_AREAS)[number];
export type FocusWeight = 'off' | 'low' | 'medium' | 'high';

/** Why a finding cannot be published, as the review run history records it (D60). */
export type DropCause = 'not_in_diff' | 'ignored';

/** A finding that cannot be published, with why. */
export interface DroppedFinding {
  finding: Finding;
  /** Why, as a code for the review run history. */
  cause: DropCause;
  /** The cause in words, for people. */
  explanation: string;
}

/** Where each finding of a review run goes, decided by code and never by the model (D33). */
export interface PlacedFindings {
  /** Lines inside one diff hunk: published as inline comments. */
  inline: Finding[];
  /** Lines in a changed file but outside its hunks: listed in the summary comment. */
  outsideHunks: Finding[];
  /** Not publishable at all, e.g. a file outside the diff. */
  dropped: DroppedFinding[];
}

/** A comment on lines of the new version of a file, carrying one finding. */
export interface InlineComment {
  path: string;
  startLine: number;
  endLine: number;
  /** Markdown. */
  body: string;
}

/** Everything a review run sends to the VCS for one pull request. */
export interface Publication {
  /** The head commit the review run read; inline comments refer to it. */
  commitSha: string;
  /** Markdown of the summary comment. The VCS adapter adds its hidden marker. */
  summaryComment: string;
  inlineComments: InlineComment[];
}

/**
 * How a status check ends (D59): `success` once the publication is sent, `skipped` for a
 * skipped review run, `failure` on error. `neutral` is never used.
 */
export type StatusCheckConclusion = 'success' | 'skipped' | 'failure';

/** The final state of a status check, shown on the pull request's head commit. */
export interface StatusCheckResult {
  conclusion: StatusCheckConclusion;
  /** One line, e.g. `2 inline comments, 1 finding in the summary comment`. */
  title: string;
  /** Markdown with the details, e.g. the skip reason or the error message. */
  text: string;
}

/** Instructions from `.crex.yaml` for the files matching a glob, e.g. `src/api/**`. */
export interface PathInstructions {
  path: string;
  instructions: string;
}

/** The part of the effective config that shapes what the model is asked. */
export interface ReviewSettings {
  /** Language of comments and the summary, e.g. `en` or `pl`. */
  language: string;
  focus: Record<FocusArea, FocusWeight>;
  /** Reach the model only together with files that match their path. */
  paths: PathInstructions[];
}

/** When a review run is skipped instead of performed. */
export interface ReviewTriggers {
  skipDrafts: boolean;
  /** Logins such as `dependabot[bot]`. */
  skipAuthors: string[];
}

/**
 * The effective config of one review run: the defaults with the repository's `.crex.yaml` on
 * top. M1 has only these two layers and does not record the source of each value yet.
 */
export interface EffectiveConfig {
  settings: ReviewSettings;
  /** Globs of changed files that never reach the model, defaults included. */
  ignore: string[];
  triggers: ReviewTriggers;
}
