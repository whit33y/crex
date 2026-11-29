import { defineConfig } from 'vitest/config';

// The Angular app (apps/web) runs its own tests through the Angular CLI.
const exclude = ['apps/web/**', '**/node_modules/**'];

export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      {
        test: {
          name: 'unit',
          include: ['{apps,packages}/*/src/**/*.test.ts'],
          exclude: [...exclude, 'apps/server/**'],
        },
      },
      {
        // Server tests run against a throwaway PostgreSQL in Docker (testcontainers).
        test: {
          name: 'server',
          include: ['apps/server/src/**/*.test.ts'],
          exclude,
          globalSetup: ['packages/testing/src/postgres-global-setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
