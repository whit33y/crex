/**
 * @crex/vcs – VcsProvider port adapters: GitHub, Gitea/Forgejo, GitLab.
 * See docs/03-specyfikacja-mvp.md (5.1) and D40.
 */
export {
  createGitHubProvider,
  GITHUB_API_URL,
  GitHubError,
  SUMMARY_COMMENT_MARKER,
  type GitHubProviderOptions,
} from './github';
