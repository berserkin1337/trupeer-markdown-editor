import { existsSync, createReadStream } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { notFound } from '../contract.js';
import type { Store } from '../db.js';
import type { ExportSnapshot, Job } from '../exports/queue.js';

function summary(job: Pick<Job, 'id' | 'status' | 'error'> & { title: string }) {
  const { id, status, error, title } = job;
  return { id, status, error, title, downloadUrl: status === 'ready' ? `/api/exports/${id}/file` : null };
}

function jobSummary(job: Job) {
  const { title } = JSON.parse(job.snapshot) as ExportSnapshot;
  return summary({ ...job, title });
}

export function exportRoutes(store: Store) {
  const app = new Hono();
  const queue = store.exportQueue;

  app.post('/docs/:id/exports', (context) => {
    const job = store.createExport(context.req.param('id'));
    if (!job) notFound('Document not found.');
    return context.json(jobSummary(job), 202);
  });

  app.get('/exports', (context) => context.json(queue.list().map(summary)));

  app.get('/exports/:id', (context) => {
    const job = queue.get(context.req.param('id'));
    if (!job) notFound('Export not found.');
    return context.json(jobSummary(job));
  });

  app.post('/exports/:id/retry', (context) => {
    const id = context.req.param('id');
    const job = queue.retry(id);
    if (job) return context.json(jobSummary(job), 202);
    if (!queue.get(id)) notFound('Export not found.');
    return context.json({ error: 'Only failed exports can be retried.' }, 409);
  });

  app.get('/exports/:id/file', (context) => {
    const job = queue.get(context.req.param('id'));
    if (!job) notFound('Export not found.');
    if (job.status !== 'ready' || !job.result) {
      return context.json({ error: 'The PDF is not ready.' }, 409);
    }
    const path = join(queue.folder(job.id), job.result);
    if (!existsSync(path)) notFound('Exported PDF not found.');
    const { title } = JSON.parse(job.snapshot) as ExportSnapshot;
    const name = title.trim().replace(/[^\p{L}\p{N} ._-]/gu, '-').slice(0, 80) || 'document';
    const filename = encodeURIComponent(Buffer.from(`${name}.pdf`).toString());
    context.header('Content-Type', 'application/pdf');
    context.header('Content-Disposition', `attachment; filename="document.pdf"; filename*=UTF-8''${filename}`);
    context.header('Cache-Control', 'private, no-store');
    return context.body(Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>);
  });

  return app;
}
