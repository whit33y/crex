import { defineConfig } from 'prisma/config';

// DATABASE_URL is optional for `prisma generate`, required for migrate commands.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
