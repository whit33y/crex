# CRex

Self-hosted, open-source AI code review for any Git provider and any LLM.

> **Status: pre-alpha (milestone M0, project skeleton).** Nothing reviews code yet.
> The plan lives in [`docs/03-specyfikacja-mvp.md`](docs/03-specyfikacja-mvp.md) (working docs are in Polish for now).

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
