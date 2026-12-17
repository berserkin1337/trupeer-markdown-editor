import { Hono } from 'hono';
import { limitRequest, notFound, parseJson, readCreateDoc, readUpdateDoc } from '../contract.js';
import type { Store } from '../db.js';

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
    const doc = store.updateDoc(context.req.param('id'), input);
    if (!doc) notFound('Document not found.');
    return context.json(doc);
  });

  app.delete('/:id', (context) => {
    if (!store.deleteDoc(context.req.param('id'))) notFound('Document not found.');
    return context.body(null, 204);
  });

  return app;
}
