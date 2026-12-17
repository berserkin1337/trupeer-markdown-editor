import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { limitRequest, notFound, parseJson, readCreateDoc, readUpdateDoc, readVersionNumber } from '../contract.js';
import type { Store } from '../db.js';

function staleDocument(): never {
  throw new HTTPException(409, { message: 'This document was changed by another edit. Reload it to compare versions.' });
}

export function documentRoutes(store: Store) {
  const app = new Hono();
  const limit = limitRequest(8);

  app.get('/', (context) => context.json(store.listDocs()));

  app.post('/', limit, async (context) => {
    const input = readCreateDoc(parseJson(await context.req.text(), true));
    return context.json(store.createDoc(input), 201);
  });

  app.get('/:id', (context) => {
    const doc = store.getDoc(context.req.param('id'));
    if (!doc) notFound('Document not found.');
    return context.json(doc);
  });

  app.put('/:id', limit, async (context) => {
    const input = readUpdateDoc(parseJson(await context.req.text()));
    const result = store.updateDoc(context.req.param('id'), input);
    if (result === undefined) notFound('Document not found.');
    if (result === 'stale') staleDocument();
    return context.json(result);
  });

  app.get('/:id/versions', (context) => {
    const before = context.req.query('before');
    const page = store.listDocVersions(context.req.param('id'), before === undefined ? null : readVersionNumber(Number(before), 'before'));
    if (!page) notFound('Document not found.');
    return context.json(page);
  });

  app.get('/:id/versions/:version', (context) => {
    const version = readVersionNumber(Number(context.req.param('version')), 'version');
    const snapshot = store.getDocVersion(context.req.param('id'), version);
    if (!snapshot) notFound('Document version not found.');
    return context.json(snapshot);
  });

  app.post('/:id/versions/:version/restore', limitRequest(1), async (context) => {
    const version = readVersionNumber(Number(context.req.param('version')), 'version');
    const { expectedVersion } = parseJson(await context.req.text());
    const result = store.restoreDocVersion(context.req.param('id'), version, readVersionNumber(expectedVersion, 'expectedVersion'));
    if (result === undefined) notFound('Document not found.');
    if (result === 'version-not-found') notFound('Document version not found.');
    if (result === 'stale') staleDocument();
    return context.json(result);
  });

  app.delete('/:id', (context) => {
    if (!store.deleteDoc(context.req.param('id'))) notFound('Document not found.');
    return context.body(null, 204);
  });

  return app;
}
