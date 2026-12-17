import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { createApp } from '../dist/app.js';
import { openStore } from '../dist/db.js';
import { readOriginalImage } from '../dist/image.js';
import { readSamples } from '../dist/seed.js';

const samples = fileURLToPath(new URL('../../samples', import.meta.url));
const screenshot = readFileSync(join(samples, '02-webhook-delivery-runbook/images/delivery-logs-4k.png'));

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'folio-api-'));
  let store = openStore(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    directory,
    get store() { return store; },
    restart() {
      store.close();
      store = openStore(directory);
      return createApp(store);
    },
  };
}

function json(method, value) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) };
}

async function responseJson(response, status = 200) {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
}

test('bundled samples are seeded once with valid image references', async (t) => {
  const database = fixture(t);
  database.store.seedIfNeeded(() => readSamples(samples));
  const app = createApp(database.store);
  const docs = await responseJson(await app.request('/api/docs'));
  assert.deepEqual(docs.map(({ title }) => title), ['SSO Onboarding Guide', 'Webhook Delivery Runbook', 'Checkout Visual Audit']);
  const imageIds = new Set();
  for (const summary of docs) {
    const doc = await responseJson(await app.request(`/api/docs/${summary.id}`));
    for (const [, imageId] of doc.markdown.matchAll(/\]\(\/api\/images\/([\w-]+)\)/g)) {
      imageIds.add(imageId);
      const meta = await responseJson(await app.request(`/api/images/${imageId}/meta`));
      const image = await app.request(meta.url);
      assert.equal(image.status, 200);
      assert.equal(image.headers.get('content-type'), meta.mime);
      assert.ok((await image.arrayBuffer()).byteLength > 0);
    }
    assert.equal((await app.request(`/api/docs/${doc.id}`, { method: 'DELETE' })).status, 204);
  }
  assert.equal(imageIds.size, 10);
  const restarted = database.restart();
  database.store.seedIfNeeded(() => readSamples(samples));
  assert.deepEqual(await responseJson(await restarted.request('/api/docs')), []);
});

test('documents, immutable image bytes, annotations and crops survive restart', async (t) => {
  const database = fixture(t);
  const app = createApp(database.store);
  assert.deepEqual(await responseJson(await app.request('/api/health')), { ok: true });
  const form = new FormData();
  form.append('file', new Blob([screenshot], { type: 'image/jpeg' }), 'capture.png');
  const image = await responseJson(await app.request('/api/images', { method: 'POST', body: form }), 201);
  assert.deepEqual(image, {
    id: image.id, url: `/api/images/${image.id}/file`, filename: 'capture.png',
    mime: 'image/png', width: 3840, height: 2160,
  });

  const doc = await responseJson(await app.request('/api/docs', json('POST', { title: 'Runbook' })), 201);
  const markdown = `# Runbook\n\n![Log capture](/api/images/${image.id})`;
  const updated = await responseJson(await app.request(`/api/docs/${doc.id}`, json('PUT', { markdown })));
  assert.equal(updated.title, doc.title);
  assert.equal(updated.createdAt, doc.createdAt);

  const edits = {
    annotations: [
      { id: 'rect', type: 'rect', x: 400, y: 300, w: 60, h: 30, color: '#ef4444', strokeWidth: 3, fill: '#fff' },
      { id: 'ellipse', type: 'ellipse', x: 450, y: 350, w: 50, h: 25, color: '#123456', strokeWidth: 4 },
      { id: 'arrow', type: 'arrow', x1: 500, y1: 300, x2: 530, y2: 310, color: '#ef4444', strokeWidth: 4 },
      { id: 'text', type: 'text', x: 450, y: 400, text: 'Check this', fontSize: 28, color: '#000' },
      { id: 'blur', type: 'blur', x: 420, y: 380, w: 50, h: 12, intensity: 9 },
    ],
    crop: { x: 300, y: 200, w: 640, h: 480 },
  };
  const metaUrl = `/api/images/${image.id}/meta`;
  assert.deepEqual(await responseJson(await app.request(metaUrl, json('PUT', edits))), { ...image, ...edits });

  // Simulate a process exit between moving a file aside and committing its deletion.
  const path = database.store.imagePath(image.id);
  renameSync(path, join(database.directory, 'uploads', `.deleting-${image.id}`));
  writeFileSync(join(database.directory, 'uploads', `img_${'z'.repeat(22)}`), screenshot);
  const restarted = database.restart();
  assert.deepEqual(readdirSync(join(database.directory, 'uploads')), [image.id]);
  assert.deepEqual(await responseJson(await restarted.request(`/api/docs/${doc.id}`)), updated);
  assert.deepEqual(await responseJson(await restarted.request(metaUrl)), { ...image, ...edits });
  const download = await restarted.request(image.url);
  const etag = download.headers.get('etag');
  assert.ok(etag);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), screenshot);
  assert.equal((await restarted.request(image.url, { headers: { 'If-None-Match': etag } })).status, 304);

  const connection = new Database(join(database.directory, 'folio.sqlite'), { readonly: true });
  assert.equal(connection.prepare('SELECT doc_id FROM images WHERE id = ?').get(image.id).doc_id, doc.id);
  connection.close();

  assert.equal((await restarted.request(`/api/images/${image.id}`, { method: 'DELETE' })).status, 204);
  assert.deepEqual(readdirSync(join(database.directory, 'uploads')), []);
  assert.equal((await restarted.request(image.url, { headers: { 'If-None-Match': etag } })).status, 404);
  assert.equal((await restarted.request(metaUrl)).status, 404);
});

test('rejects malformed requests, rolls back failed seeding, and accepts concurrent writes', async (t) => {
  const { store, directory } = fixture(t);
  assert.throws(() => store.seedIfNeeded(() => [{
    title: 'Interrupted import',
    markdown(upload) {
      upload(readOriginalImage(screenshot, 'capture.png'));
      throw new Error('seeding interrupted');
    },
  }]), /seeding interrupted/);
  assert.deepEqual(readdirSync(join(directory, 'uploads')), []);
  assert.deepEqual(store.listDocs(), []);

  const app = createApp(store);
  assert.equal((await app.request('/api/docs', { method: 'POST', body: '{' })).status, 400);
  assert.equal((await app.request('/api/docs', json('POST', { title: 4 }))).status, 400);
  const tooLarge = await app.request('/api/docs', {
    method: 'POST', headers: { 'Content-Length': String(9 * 1024 * 1024) }, body: '{}',
  });
  assert.deepEqual(await responseJson(tooLarge, 413), { error: 'Request body exceeds 8 MiB.' });
  assert.equal((await app.request('/api/docs/missing', json('PUT', { markdown: 'text' }))).status, 404);
  assert.deepEqual(await responseJson(await app.request('/api/unknown'), 404), { error: 'API endpoint not found.' });

  const invalid = new FormData();
  invalid.append('file', new Blob(['invalid image'], { type: 'image/png' }), 'broken.png');
  assert.equal((await app.request('/api/images', { method: 'POST', body: invalid })).status, 400);
  assert.deepEqual(readdirSync(join(directory, 'uploads')), []);

  const row = store.createImage(readOriginalImage(screenshot, 'capture.png'));
  const metaUrl = `/api/images/${row.id}/meta`;
  assert.equal((await app.request(metaUrl, json('PUT', { annotations: [{ type: 'unknown' }], crop: null }))).status, 400);
  assert.equal((await app.request(metaUrl, json('PUT', { annotations: [], crop: { x: 1, y: 0, w: 3840, h: 25 } }))).status, 400);
  const unmodified = await responseJson(await app.request(metaUrl));
  assert.deepEqual(unmodified.annotations, []);
  assert.equal(unmodified.crop, null);

  const writes = await Promise.all(Array.from({ length: 16 }, (_, index) =>
    app.request('/api/docs', json('POST', { title: `Document ${index}`, markdown: `# Document ${index}` }))));
  assert.ok(writes.every(({ status }) => status === 201));
  assert.equal((await responseJson(await app.request('/api/docs'))).length, 16);
});
