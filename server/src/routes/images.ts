import { closeSync, createReadStream, fstatSync, openSync } from 'node:fs';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { badRequest, limitRequest, notFound, parseJson, readImageEdits } from '../contract.js';
import type { Store } from '../db.js';
import { imageMeta, readOriginalImage, uploadResponse } from '../image.js';

function openOriginal(path: string): number {
  try {
    return openSync(path, 'r');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      notFound('Original image not found.');
    }
    throw error;
  }
}

export function imageRoutes(store: Store) {
  const app = new Hono();

  app.post('/', limitRequest(50), async (context) => {
    let form: FormData;
    try {
      form = await context.req.formData();
    } catch {
      badRequest('Expected a multipart form with a file field.');
    }
    const files = form.getAll('file');
    const file = files[0];
    if (files.length !== 1 || !(file instanceof File) || file.size === 0) {
      badRequest('Provide one non-empty image in the file field.');
    }
    const image = readOriginalImage(new Uint8Array(await file.arrayBuffer()), file.name);
    return context.json(uploadResponse(store.createImage(image)), 201);
  });

  app.get('/:id/file', (context) => {
    const image = store.getImage(context.req.param('id'));
    if (!image) notFound('Image not found.');

    const path = store.imagePath(image.id);
    const descriptor = openOriginal(path);
    let streaming = false;
    try {
      const { size } = fstatSync(descriptor);
      const etag = `"${image.id}"`;
      context.header('Cache-Control', 'private, no-cache');
      context.header('ETag', etag);

      const cached = context.req.header('If-None-Match')?.split(',').some((value) => {
        const tag = value.trim().replace(/^W\//, '');
        return tag === etag || tag === '*';
      });
      if (cached) return context.body(null, 304);

      context.header('Content-Type', image.mime);
      context.header('Content-Length', String(size));
      context.header('X-Content-Type-Options', 'nosniff');
      if (context.req.method === 'HEAD') return context.body(null, 200);

      const stream = createReadStream(path, { fd: descriptor });
      streaming = true; // The stream owns and closes the file descriptor.
      return context.body(Readable.toWeb(stream) as ReadableStream<Uint8Array>);
    } finally {
      if (!streaming) closeSync(descriptor);
    }
  });

  app.get('/:id/meta', (context) => {
    const image = store.getImage(context.req.param('id'));
    if (!image) notFound('Image not found.');
    return context.json(imageMeta(image));
  });

  app.put('/:id/meta', limitRequest(8), async (context) => {
    const id = context.req.param('id');
    const current = store.getImage(id);
    if (!current) notFound('Image not found.');
    const edits = readImageEdits(parseJson(await context.req.text()), current);
    const image = store.updateImage(id, edits);
    if (!image) notFound('Image not found.');
    return context.json(imageMeta(image));
  });

  app.delete('/:id', (context) => {
    if (!store.deleteImage(context.req.param('id'))) notFound('Image not found.');
    return context.body(null, 204);
  });

  return app;
}
