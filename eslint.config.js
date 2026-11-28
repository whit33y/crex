import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['**/node_modules/**', '**/dist/**', '**/.angular/**', 'packages/db/src/generated/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Spec 4.1: core depends only on its own ports, never on adapters or infrastructure.
    files: ['packages/core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@crex/*', 'ai', '@ai-sdk/*', '@prisma/*', 'hono', 'hono/*', 'pg-boss'],
              message: 'packages/core must not depend on adapters or infrastructure (spec 4.1).',
            },
          ],
        },
      ],
    },
  },
  prettier,
);
