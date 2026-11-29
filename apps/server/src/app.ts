import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';

export interface AppDeps {
  version: string;
  /** Throws when a dependency (e.g. the database) is not reachable. */
  checkReady: () => Promise<void>;
  webDir?: string | undefined;
  /** Webhook endpoints, mounted at `/webhooks`. */
  webhooks?: Hono | undefined;
}

function createApi(deps: AppDeps) {
  return new Hono().get('/meta', (c) => c.json({ name: 'CRex', version: deps.version }));
}

/** Route types consumed by the Angular client through Hono RPC (`hc<ApiType>`). */
export type ApiType = ReturnType<typeof createApi>;

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();

  app.get('/healthz', (c) => c.json({ status: 'ok' }));
  app.get('/readyz', async (c) => {
    try {
      await deps.checkReady();
      return c.json({ status: 'ready' });
    } catch {
      return c.json({ status: 'unavailable' }, 503);
    }
  });

  if (deps.webhooks) app.route('/webhooks', deps.webhooks);
  app.route('/api/v1', createApi(deps));
  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

  if (deps.webDir) {
    app.use('/*', serveStatic({ root: deps.webDir }));
    // SPA fallback: client-side routes resolve to index.html.
    app.get('*', serveStatic({ root: deps.webDir, path: 'index.html' }));
  }

  return app;
}
