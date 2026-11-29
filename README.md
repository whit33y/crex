# CRex

Self-hosted, open-source AI code review for any Git provider and any LLM.

> **Status: pre-alpha (milestone M1).** `crex review` reviews one GitHub pull request in GitHub Actions or from your machine.
> The plan lives in [`docs/03-specyfikacja-mvp.md`](docs/03-specyfikacja-mvp.md) (working docs are in Polish for now).

## Review pull requests in GitHub Actions

`crex review` runs inside a GitHub Actions job with no flags. It reads the repository and the pull request number from the event payload, authenticates with the job's `GITHUB_TOKEN` and calls the API at `GITHUB_API_URL`, so GitHub Enterprise Server works without extra settings. It posts one summary comment and one pull request review with inline comments; a later run edits the summary comment instead of adding a new one. CRex never approves a pull request or requests changes.

CRex reviews its own pull requests with [`.github/workflows/crex-review.yml`](.github/workflows/crex-review.yml). That workflow needs the repository secret **`CREX_AI_API_KEY`**, which the maintainer adds under Settings → Secrets and variables → Actions. The repository variables `CREX_AI_PROVIDER` and `CREX_AI_MODEL` pick the provider and the model; without them the workflow uses Anthropic and `claude-sonnet-5-5`. While CRex is being tested, its repository runs on the Gemini free tier (`google`, `gemini-2.5-flash`).

### Add CRex to another repository

No image or package is published yet, so the job builds the CLI from source.

1. Add the AI key as a repository secret named `CREX_AI_API_KEY`.
2. Add `.github/workflows/crex-review.yml`:

```yaml
name: CRex review

on:
  pull_request:
    types: [opened, reopened, ready_for_review]

permissions:
  contents: read
  pull-requests: write

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          repository: whit33y/crex
          ref: main # pin a commit SHA for repeatable runs
          path: .crex
      - uses: pnpm/action-setup@v6
        with:
          package_json_file: .crex/package.json
      - uses: actions/setup-node@v7
        with:
          node-version: 26
      - run: pnpm --dir .crex install --frozen-lockfile
      - run: pnpm --dir .crex --filter @crex/cli build
      - run: node .crex/apps/cli/dist/crex.js review
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          CREX_AI_PROVIDER: anthropic
          CREX_AI_MODEL: claude-sonnet-5-5
          CREX_AI_API_KEY: ${{ secrets.CREX_AI_API_KEY }}
```

The job does not need your repository checked out: CRex reads the diff, the changed files and `.crex.yaml` through the API.

Leave `synchronize` out of the triggers for now. Until incremental review exists, every push would add a second set of inline comments.

### Environment variables

| Variable                    | Required | Meaning                                                                                             |
| --------------------------- | -------- | --------------------------------------------------------------------------------------------------- |
| `GITHUB_TOKEN`              | yes\*    | The job's token. Actions does not export it by itself: pass `${{ secrets.GITHUB_TOKEN }}` in `env`. |
| `CREX_VCS_TOKEN`            | no       | Overrides `GITHUB_TOKEN`, e.g. a bot account's token so comments appear under its name.             |
| `CREX_AI_PROVIDER`          | yes      | `openai`, `anthropic`, `google`, `azure`, `openai-compatible` or `ollama`.                          |
| `CREX_AI_MODEL`             | yes      | Model id (deployment name for `azure`).                                                             |
| `CREX_AI_API_KEY`           | yes\*\*  | The model's API key. Provider variables such as `ANTHROPIC_API_KEY` are not read.                   |
| `CREX_AI_BASE_URL`          | no       | Custom API address; required for `azure` and `openai-compatible`.                                   |
| `CREX_AI_STRUCTURED_OUTPUT` | no       | `prompt` for servers without JSON Schema support.                                                   |
| `CREX_AI_CONTEXT_WINDOW`    | no       | The model's context window in tokens. Default: the built-in model catalog, 32768 for other models.  |

\* Not needed when `CREX_VCS_TOKEN` is set. \*\* Optional for `openai-compatible` and `ollama`.

The runner sets `GITHUB_ACTIONS`, `GITHUB_EVENT_NAME`, `GITHUB_EVENT_PATH` and `GITHUB_API_URL`; CRex reads them and needs nothing else to find the pull request.

### Permissions

`contents: read` lets CRex read the changed files and `.crex.yaml`. `pull-requests: write` lets it post the summary comment and the inline comments. CRex needs nothing else; a top-level `permissions` block turns every other permission off.

### Pull requests from forks

CRex skips a pull request whose head branch is in a fork: it logs the reason and exits 0, so the job stays green. GitHub gives such a job no secrets and a read-only `GITHUB_TOKEN`, so CRex could neither call the model nor post a comment. Do not switch to `pull_request_target` to get around this: it runs with a write token and your secrets on code from the fork, and CRex refuses to run under it. Reviewing pull requests from forks will come with server mode.

Dependabot pull requests get the same treatment from GitHub (no secrets), but their branches live in your repository, so CRex does not skip them on its own. Add `dependabot[bot]` to `triggers.skipAuthors` in `.crex.yaml`.

## Requirements

- Node.js 26 LTS (`.nvmrc`), pnpm 12 (Node 26 has no bundled corepack: `npm i -g corepack && corepack enable`)
- Docker with Compose, for PostgreSQL and the production image

## Development

```bash
cp .env.example .env              # then set CREX_MASTER_KEY: openssl rand -base64 32
pnpm install
pnpm db:up                        # PostgreSQL in Docker
pnpm dev                          # API on :3000, applies migrations on start
pnpm dev:web                      # Angular on :4200, proxies /api to :3000
```

| Command                     | What it does                                                                      |
| --------------------------- | --------------------------------------------------------------------------------- |
| `pnpm test`                 | Vitest for all packages, then the Angular tests                                   |
| `pnpm lint` / `pnpm format` | ESLint / Prettier                                                                 |
| `pnpm typecheck`            | `tsc` in every package                                                            |
| `pnpm build`                | Angular app + bundled `crex` CLI                                                  |
| `pnpm db:migrate`           | Create and apply a new migration after editing `packages/db/prisma/schema.prisma` |

## Run with Docker

```bash
cp .env.example .env              # set CREX_MASTER_KEY
docker compose up -d --build
curl localhost:3000/readyz
```

To review pull requests as a GitHub App, register the App and fill `.env` as described in [`docs/05-github-app.md`](docs/05-github-app.md).

## Layout

```
apps/cli       `crex` command: serve, migrate, review (CI)
apps/server    Hono: REST API, webhooks, SPA hosting
apps/web       Angular admin UI
packages/core  review pipeline and ports – must not import adapters (enforced by ESLint)
packages/*     config, prompts, vcs, ai, trackers, context, db
```

## License

To be decided before the first public release.
