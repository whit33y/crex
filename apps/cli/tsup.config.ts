import { defineConfig } from 'tsup';

// Workspace packages and pure-JS libraries are bundled into one file. Packages listed in
// `dependencies` (Prisma runtime and CLI) stay external and are installed in the Docker image.
export default defineConfig({
  entry: { crex: 'src/main.ts' },
  format: 'esm',
  platform: 'node',
  target: 'node26',
  outDir: 'dist',
  clean: true,
  noExternal: [/^@crex\//, 'hono', /^@hono\//, 'zod'],
});
