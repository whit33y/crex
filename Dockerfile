# syntax=docker/dockerfile:1

FROM node:26-alpine AS build
# Node 25+ no longer bundles corepack; it installs the pnpm version pinned in package.json.
RUN apk add --no-cache openssl && npm install -g corepack && corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm build
# Production node_modules for the CLI bundle: Prisma runtime and the Prisma CLI used by `crex migrate`.
RUN pnpm --filter @crex/cli deploy --prod /out

FROM node:26-alpine
RUN apk add --no-cache openssl
ENV NODE_ENV=production \
    CREX_WEB_DIR=/app/web \
    CREX_PRISMA_CONFIG=/app/db/prisma.config.ts
WORKDIR /app
COPY --from=build /out/ /app/
COPY --from=build /repo/apps/web/dist/web/browser /app/web
COPY --from=build /repo/packages/db/prisma.config.ts /app/db/prisma.config.ts
COPY --from=build /repo/packages/db/prisma /app/db/prisma
RUN chmod +x /app/dist/crex.js && ln -s /app/dist/crex.js /usr/local/bin/crex
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["crex", "serve"]
