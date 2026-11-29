import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { TEMPLATE_DATABASE } from './postgres';

/**
 * Vitest global setup for tests that need PostgreSQL: one throwaway container per test run,
 * with every Prisma migration applied to a template database. Each test file then copies the
 * template into a database of its own (`useTestDatabase`), which takes milliseconds.
 *
 * It runs in the main Vitest process, outside the test files, so msw in a test file never sees
 * the Docker API traffic.
 */
export default async function setup(project: TestProject) {
  const container = await new PostgreSqlContainer('postgres:18-alpine').start();
  const adminUrl = container.getConnectionUri();

  await query(adminUrl, `CREATE DATABASE "${TEMPLATE_DATABASE}"`);
  await migrate(withDatabase(adminUrl, TEMPLATE_DATABASE));

  project.provide('crexPostgresUrl', adminUrl);
  return async () => {
    await container.stop();
  };
}

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.href;
}

async function query(url: string, sql: string) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** Applies the Prisma migrations of @crex/db, as `crex migrate` does. */
async function migrate(databaseUrl: string) {
  const dbPackage = fileURLToPath(new URL('../../db/', import.meta.url));
  const prismaCli = createRequire(`${dbPackage}package.json`).resolve('prisma/build/index.js');
  const args = [prismaCli, 'migrate', 'deploy', '--config', `${dbPackage}prisma.config.ts`];
  const output: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: dbPackage,
      env: { ...process.env, DATABASE_URL: databaseUrl },
    });
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => output.push(chunk));
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`prisma migrate deploy failed:\n${Buffer.concat(output).toString()}`)),
    );
  });
}
