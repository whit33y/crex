import { serve } from '@hono/node-server';
import { createDb, pingDb } from '@crex/db';
import { createApp } from './app';
import type { ServerEnv } from './env';

export interface RunningServer {
  close: () => Promise<void>;
}

export async function startServer(env: ServerEnv, version: string): Promise<RunningServer> {
  const db = createDb(env.DATABASE_URL);
  const app = createApp({ version, checkReady: () => pingDb(db), webDir: env.CREX_WEB_DIR });

  const server = serve(
    { fetch: app.fetch, hostname: env.CREX_HOST, port: env.CREX_PORT },
    (info) => {
      console.log(`CRex ${version} listening on http://${info.address}:${info.port}`);
    },
  );

  return {
    close: async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      await db.$disconnect();
    },
  };
}
