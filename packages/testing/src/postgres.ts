import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { beforeAll, inject } from 'vitest';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Admin connection string of the PostgreSQL container started by the global setup. */
    crexPostgresUrl: string;
  }
}

/** The database the global setup migrates once and every test file copies. */
export const TEMPLATE_DATABASE = 'crex_template';

/**
 * A database of its own for the enclosing test file, copied from the migrated template, so test
 * files never see each other's rows. Needs `postgres-global-setup.ts` as a Vitest global setup.
 * Returns a getter, because the database exists only once `beforeAll` has run.
 */
export function useTestDatabase(): () => string {
  let url: string | undefined;
  beforeAll(async () => {
    url = await createTestDatabase();
  });
  return () => {
    if (!url) throw new Error('The test database exists only inside tests and hooks.');
    return url;
  };
}

/** Creates a fresh, migrated database and returns its connection string. */
export async function createTestDatabase(): Promise<string> {
  const adminUrl = inject('crexPostgresUrl');
  const name = `crex_test_${randomUUID().replaceAll('-', '')}`;
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(`CREATE DATABASE "${name}" TEMPLATE "${TEMPLATE_DATABASE}"`);
  } finally {
    await client.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.href;
}
