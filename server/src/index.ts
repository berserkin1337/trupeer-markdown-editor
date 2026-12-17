import { fork } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { openStore } from './db.js';
import { readSamples } from './seed.js';

const serverDirectory = fileURLToPath(new URL('..', import.meta.url));
const port = Number(process.env.PORT ?? '4000');
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}

const host = process.env.HOST ?? '127.0.0.1';
const workerCount = Number(process.env.FOLIO_EXPORT_WORKERS ?? '2');
if (!Number.isSafeInteger(workerCount) || workerCount < 0) {
  throw new Error('FOLIO_EXPORT_WORKERS must be a non-negative integer.');
}
const dataDirectory = resolve(process.env.FOLIO_DATA_DIR ?? resolve(serverDirectory, 'data'));
const store = openStore(dataDirectory);
try {
  store.seedIfNeeded(() => readSamples(resolve(serverDirectory, '../samples')));
} catch (error) {
  store.close();
  throw error;
}

const app = createApp(store, resolve(serverDirectory, '../client/dist'), process.env.FOLIO_PASSWORD);
const workers = new Set<ReturnType<typeof fork>>();
let stopping = false;
let workerRestartDelay = 1_000;

function startWorker(): void {
  if (stopping) return;
  const entry = new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url);
  const worker = fork(fileURLToPath(entry), { env: { ...process.env, FOLIO_DATA_DIR: dataDirectory } });
  const startedAt = Date.now();
  workers.add(worker);
  worker.on('error', (error) => console.error('PDF worker error', error));
  worker.once('exit', (code) => {
    workers.delete(worker);
    if (stopping) return;
    // A worker that dies soon after boot (missing build, bad config) would otherwise crash-loop
    // forever; back off exponentially and reset once a worker has run stably for a while.
    if (code === 0 || Date.now() - startedAt > 15_000) workerRestartDelay = 1_000;
    else workerRestartDelay = Math.min(workerRestartDelay * 2, 30_000);
    setTimeout(startWorker, workerRestartDelay).unref();
  });
}

const server = serve({ fetch: app.fetch, port, hostname: host }, (info) => {
  console.log(`Folio API listening on http://${info.address}:${info.port}`);
  for (let index = 0; index < workerCount; index++) startWorker();
});
function shutdown(): void {
  if (stopping) return;
  stopping = true;
  for (const worker of workers) worker.kill('SIGTERM');
  server.close();
}

server.once('close', () => store.close());
server.on('error', (error) => {
  console.error(error);
  process.exitCode = 1;
  shutdown();
});
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
