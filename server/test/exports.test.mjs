import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../dist/app.js';
import { openStore } from '../dist/db.js';
import { readOriginalImage } from '../dist/image.js';

const screenshot = readFileSync(new URL('../../samples/03-checkout-visual-audit/images/payment-state-diagram.png', import.meta.url));

test('export snapshots and queued work survive restart and a stale worker cannot publish', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'folio-exports-test-'));
  let api = openStore(directory);
  let worker;
  try {
    const image = api.createImage(readOriginalImage(screenshot, 'payment.png'));
    const markdown = `# Initial\n\n![Payment](/api/images/${image.id})`;
    const doc = api.createDoc({ title: 'Snapshot', markdown });
    const crop = { x: 20, y: 20, w: 100, h: 100 };
    api.updateImage(image.id, { crop, annotations: [] });

    const accepted = await createApp(api).request(`/api/docs/${doc.id}/exports`, { method: 'POST' });
    assert.equal(accepted.status, 202);
    const job = await accepted.json();
    assert.equal(job.status, 'queued');
    assert.equal((await createApp(api).request(`/api/exports/${job.id}/file`)).status, 409);
    api.updateDoc(doc.id, { markdown: '# Changed' });
    api.deleteImage(image.id);
    api.close();

    api = openStore(directory);
    worker = openStore(directory);
    const first = api.exportQueue.claim(0);
    assert.equal(first.id, job.id);
    assert.equal(first.snapshot.markdown, markdown);
    assert.deepEqual(first.snapshot.images[0].crop, crop);
    assert.deepEqual(readFileSync(join(api.exportQueue.folder(job.id), image.id)), screenshot);
    assert.equal(worker.exportQueue.claim(20), undefined);
    assert.equal(api.exportQueue.renew(job.id, first.token, 40), true);
    assert.equal(worker.exportQueue.claim(90_020), undefined);

    const recovered = worker.exportQueue.claim(90_050);
    assert.equal(recovered.id, job.id);
    assert.notEqual(recovered.token, first.token);
    assert.equal(api.exportQueue.complete(job.id, first.token, 90_051), false);
    assert.equal(worker.exportQueue.fail(job.id, recovered.token, 'Test failure', 90_052), true);
    const retried = await createApp(api).request(`/api/exports/${job.id}/retry`, { method: 'POST' });
    assert.equal(retried.status, 202);
    const newClaim = api.exportQueue.claim(90_053);
    assert.deepEqual(newClaim.snapshot, first.snapshot);
    assert.equal(api.exportQueue.complete(job.id, newClaim.token, 90_054), true);
    assert.equal((await (await createApp(worker).request(`/api/exports/${job.id}`)).json()).status, 'ready');
  } finally {
    worker?.close();
    api.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('opening the store keeps files of an export that another worker is rendering', () => {
  const directory = mkdtempSync(join(tmpdir(), 'folio-exports-test-'));
  const worker = openStore(directory);
  try {
    const doc = worker.createDoc({ title: 'Busy', markdown: 'Text' });
    const { id } = worker.createExport(doc.id);
    const { token } = worker.exportQueue.claim();
    const partial = join(worker.exportQueue.folder(id), `${token}.partial`);
    writeFileSync(partial, 'pdf');
    openStore(directory).close();
    assert.equal(existsSync(partial), true);

    assert.equal(worker.exportQueue.fail(id, token, 'Stopped'), true);
    openStore(directory).close();
    assert.equal(existsSync(partial), false);
  } finally {
    worker.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
