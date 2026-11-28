import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/** Location of prisma.config.ts: next to the schema in the repo, overridden in the Docker image. */
function prismaConfigPath(env: NodeJS.ProcessEnv): string {
  return (
    env.CREX_PRISMA_CONFIG ??
    fileURLToPath(new URL('../../../packages/db/prisma.config.ts', import.meta.url))
  );
}

export class MigrationError extends Error {
  override readonly name = 'MigrationError';
}

/** Applies pending migrations with `prisma migrate deploy` (never creates new ones). */
export async function runMigrations(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
  const args = [prismaCli, 'migrate', 'deploy', '--config', prismaConfigPath(env)];

  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit', env });
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0
        ? resolve()
        : reject(
            new MigrationError(`Database migration failed (prisma exited with code ${code}).`),
          ),
    );
  });
}
