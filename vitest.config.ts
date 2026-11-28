import { defineConfig } from 'vitest/config';

// The Angular app (apps/web) runs its own tests through the Angular CLI.
export default defineConfig({
  test: {
    include: ['{apps,packages}/*/src/**/*.test.ts'],
    exclude: ['apps/web/**', '**/node_modules/**'],
    passWithNoTests: true,
  },
});
