import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from './app';

const ready = async () => {};
const down = async () => {
  throw new Error('connection refused');
};

describe('createApp', () => {
  it('reports liveness without touching dependencies', async () => {
    const res = await createApp({ version: '1.2.3', checkReady: down }).request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('reports readiness from the dependency check', async () => {
    expect((await createApp({ version: '1', checkReady: ready }).request('/readyz')).status).toBe(
      200,
    );
    expect((await createApp({ version: '1', checkReady: down }).request('/readyz')).status).toBe(
      503,
    );
  });

  it('serves API metadata', async () => {
    const res = await createApp({ version: '1.2.3', checkReady: ready }).request('/api/v1/meta');
    expect(await res.json()).toEqual({ name: 'CRex', version: '1.2.3' });
  });

  it('returns JSON 404 for unknown API routes even when the SPA is served', async () => {
    const webDir = await mkdtemp(join(tmpdir(), 'crex-web-'));
    await writeFile(join(webDir, 'index.html'), '<app-root></app-root>');
    const res = await createApp({ version: '1', checkReady: ready, webDir }).request(
      '/api/v1/nope',
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });

  it('falls back to index.html for client-side routes', async () => {
    const webDir = await mkdtemp(join(tmpdir(), 'crex-web-'));
    await writeFile(join(webDir, 'index.html'), '<app-root></app-root>');
    const res = await createApp({ version: '1', checkReady: ready, webDir }).request(
      '/repositories/42',
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<app-root>');
  });
});
