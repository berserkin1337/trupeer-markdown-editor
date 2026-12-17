import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Store } from './db.js';
import { documentRoutes } from './routes/docs.js';
import { imageRoutes } from './routes/images.js';
import { exportRoutes } from './routes/exports.js';

export function createApp(store: Store, clientDirectory?: string) {
  const app = new Hono();

  app.onError((error, context) => {
    if (error instanceof HTTPException) return context.json({ error: error.message }, error.status);
    if ('code' in error) {
      if (error.code === 'SQLITE_BUSY' || error.code === 'SQLITE_LOCKED') {
        context.header('Retry-After', '1');
        return context.json({ error: 'Storage is busy. Try again shortly.' }, 503);
      }
      if (error.code === 'SQLITE_FULL' || error.code === 'ENOSPC' || error.code === 'EDQUOT') {
        return context.json({ error: 'Server storage is full.' }, 507);
      }
    }
    console.error(error);
    return context.json({ error: 'An unexpected server error occurred.' }, 500);
  });

  app.get('/api/health', (context) => context.json({ ok: true }));
  app.route('/api/docs', documentRoutes(store));
  app.route('/api/images', imageRoutes(store));
  app.route('/api', exportRoutes(store));
  app.all('/api/*', (context) => context.json({ error: 'API endpoint not found.' }, 404));

  if (clientDirectory && existsSync(join(clientDirectory, 'index.html'))) {
    app.get('*', serveStatic({ root: clientDirectory }));
  }
  app.notFound((context) => context.json({ error: 'Not found.' }, 404));
  return app;
}
