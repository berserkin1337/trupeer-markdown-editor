import { readFile, rm, writeFile, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser } from 'playwright';
import { openStore } from './db.js';
import { renderPdf } from './exports/print.js';

const serverDirectory = fileURLToPath(new URL('..', import.meta.url));
const renderer = await readFile(resolve(serverDirectory, 'dist/print-renderer.js'), 'utf8');
const fonts = await readFile(resolve(serverDirectory, 'dist/print-fonts.css'), 'utf8');
const store = openStore(resolve(process.env.FOLIO_DATA_DIR ?? resolve(serverDirectory, 'data')));
const queue = store.exportQueue;
let stopped = false;
let browser: Browser | undefined;

function shutdown(): void {
  stopped = true;
  void browser?.close().catch(() => {});
}

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
process.once('disconnect', shutdown);

try {
  while (!stopped) {
    const job = queue.claim();
    if (!job) {
      await delay(300);
      continue;
    }
    const { id, token, snapshot } = job;
    const folder = queue.folder(id);
    const temporary = join(folder, `${token}.partial`);
    const result = join(folder, `${token}.pdf`);
    let published = false;
    const heartbeat = setInterval(() => {
      try {
        if (!queue.renew(id, token)) void browser?.close().catch(() => {});
      } catch (error) {
        console.error('Could not renew the PDF job lease', error);
      }
    }, 10_000);
    try {
      if (!browser?.isConnected()) {
        browser = await chromium.launch({ executablePath: process.env.FOLIO_CHROMIUM_PATH });
      }
      if (stopped) continue;
      const pdf = await renderPdf(browser, snapshot, folder, renderer, fonts);
      if (stopped) continue;
      await writeFile(temporary, pdf, { flag: 'wx', flush: true });
      await rename(temporary, result);
      published = queue.complete(id, token);
    } catch (error) {
      if (!stopped) {
        console.error(`PDF export ${id} failed`, error);
        queue.fail(id, token, 'PDF rendering failed. You can retry the export.');
      }
    } finally {
      clearInterval(heartbeat);
      if (stopped && !published) queue.release(id, token);
      if (!published) await Promise.all([rm(temporary, { force: true }), rm(result, { force: true })]);
    }
  }
} finally {
  await browser?.close().catch(() => {});
  store.close();
  if (process.connected) process.disconnect?.();
}
