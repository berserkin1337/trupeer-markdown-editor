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

test('stale updates are rejected instead of overwriting newer saves', async (t) => {
  const { store } = fixture(t);
  const app = createApp(store);
  const created = await responseJson(await app.request('/api/docs', json('POST', { title: 'Notes', markdown: '# v1' })), 201);
  assert.equal(created.version, 1);
  const saved = await responseJson(await app.request(`/api/docs/${created.id}`, json('PUT', { markdown: '# v2' })));
  assert.equal(saved.version, 2);

  // A tab that last saw version 1 must not silently clobber the newer version 2.
  const stale = await app.request(`/api/docs/${created.id}`, json('PUT', {
    markdown: '# stale tab', expectedVersion: 1,
  }));
  assert.deepEqual(await responseJson(stale, 409), {
    error: 'This document was changed by another edit. Reload it to compare versions.',
  });
  const untouched = await responseJson(await app.request(`/api/docs/${created.id}`));
  assert.equal(untouched.markdown, '# v2');
  assert.equal(untouched.version, 2);

  // Sending the version the caller last saw succeeds and advances the counter.
  const fresh = await responseJson(await app.request(`/api/docs/${created.id}`, json('PUT', {
    markdown: '# v3', expectedVersion: 2,
  })));
  assert.equal(fresh.version, 3);

  // Writes without the token keep working (backwards compatible).
  const legacy = await responseJson(await app.request(`/api/docs/${created.id}`, json('PUT', { markdown: '# v4' })));
  assert.equal(legacy.markdown, '# v4');
  assert.equal(legacy.version, 4);
});

test('version history restores a snapshot as a new save and preserves the replaced version', async (t) => {
  const database = fixture(t);
  const app = createApp(database.store);
  const doc = await responseJson(await app.request('/api/docs', json('POST', { title: 'Original', markdown: '# First' })), 201);
  const docUrl = `/api/docs/${doc.id}`;
  const history = `${docUrl}/versions`;
  const updated = await responseJson(await app.request(docUrl, json('PUT', { title: 'Updated', markdown: '# Second', expectedVersion: 1 })));
  assert.deepEqual(await responseJson(await app.request(history)), {
    items: [
      { version: 2, title: 'Updated', updatedAt: updated.updatedAt, restoredFromVersion: null },
      { version: 1, title: 'Original', updatedAt: doc.updatedAt, restoredFromVersion: null },
    ],
    nextBefore: null,
  });
  const original = await responseJson(await app.request(`${history}/1`));
  assert.equal(original.markdown, '# First');
  assert.equal((await app.request(`${history}/3/restore`, json('POST', { expectedVersion: 2 }))).status, 404);
  assert.equal((await app.request(`${history}/1/restore`, json('POST', {}))).status, 400);
  assert.equal((await app.request(`${history}/1/restore`, json('POST', { expectedVersion: 1 }))).status, 409);
  assert.deepEqual(await responseJson(await app.request(docUrl)), updated);

  const restored = await responseJson(await app.request(`${history}/1/restore`, json('POST', { expectedVersion: 2 })));
  assert.equal(restored.version, 3);
  assert.equal(restored.title, doc.title);
  assert.equal(restored.markdown, doc.markdown);
  const restarted = database.restart();
  const afterRestart = await responseJson(await restarted.request(history));
  assert.deepEqual(afterRestart.items.map(({ version, restoredFromVersion }) => [version, restoredFromVersion]), [[3, 1], [2, null], [1, null]]);
  assert.equal((await responseJson(await restarted.request(`${history}/2`))).markdown, '# Second');
  assert.deepEqual(await responseJson(await restarted.request(docUrl)), restored);

  assert.equal((await restarted.request(docUrl, { method: 'DELETE' })).status, 204);
  assert.equal((await restarted.request(history)).status, 404);
  assert.equal((await restarted.request(`${history}/1`)).status, 404);
});

test('history backfills existing documents and paginates from an exclusive version cursor', async (t) => {
  const database = fixture(t);
  const doc = database.store.createDoc({ title: 'Migrated', markdown: 'Existing content' });
  const legacy = new Database(join(database.directory, 'folio.sqlite'));
  legacy.exec('DROP TABLE document_versions; UPDATE documents SET version = 12;');
  legacy.close();

  const app = database.restart();
  const history = `/api/docs/${doc.id}/versions`;
  assert.deepEqual((await responseJson(await app.request(history))).items.map(({ version }) => version), [12]);
  assert.equal((await responseJson(await app.request(`${history}/12`))).markdown, 'Existing content');
  for (let version = 13; version <= 45; version++) {
    database.store.updateDoc(doc.id, { markdown: `Revision ${version}` });
  }
  assert.equal((await app.request(`${history}?before=0`)).status, 400);
  const first = await responseJson(await app.request(history));
  assert.deepEqual(first.items.map(({ version }) => version), Array.from({ length: 30 }, (_, i) => 45 - i));
  assert.equal(first.nextBefore, 16);
  const second = await responseJson(await app.request(`${history}?before=${first.nextBefore}`));
  assert.deepEqual(second.items.map(({ version }) => version), [15, 14, 13, 12]);
  assert.equal(second.nextBefore, null);
});

test('restoring a version restores its screenshot edits and keeps the replaced ones', async (t) => {
  const { store } = fixture(t);
  const app = createApp(store);
  const image = store.createImage(readOriginalImage(screenshot, 'capture.png'));
  const metaUrl = `/api/images/${image.id}/meta`;
  const blur = { annotations: [{ id: 'b', type: 'blur', x: 1, y: 2, w: 30, h: 40, intensity: 9 }], crop: { x: 0, y: 0, w: 100, h: 90 } };
  const plain = { annotations: [], crop: null };
  const markdown = `![Log](/api/images/${image.id})`;
  const edits = async () => {
    const { annotations, crop } = await responseJson(await app.request(metaUrl));
    return { annotations, crop };
  };

  await responseJson(await app.request(metaUrl, json('PUT', blur)));
  const { id } = store.createDoc({ title: 'Doc', markdown });
  const history = `/api/docs/${id}/versions`;
  const save = (expectedVersion) => app.request(`/api/docs/${id}`, json('PUT', { markdown, expectedVersion }));

  // The screenshot edits differ, so these quick saves must not be merged.
  await responseJson(await app.request(metaUrl, json('PUT', plain)));
  await responseJson(await save(1));
  await responseJson(await app.request(metaUrl, json('PUT', blur)));
  await responseJson(await save(2));
  await responseJson(await app.request(metaUrl, json('PUT', plain)));
  await responseJson(await save(3));
  const images = [];
  for (const version of [1, 2, 3, 4]) images.push((await responseJson(await app.request(`${history}/${version}`))).images[image.id]);
  assert.deepEqual(images, [blur, plain, blur, plain]);

  assert.equal((await app.request(`${history}/1/restore`, json('POST', { expectedVersion: 3 }))).status, 409);
  assert.deepEqual(await edits(), plain);
  assert.equal((await responseJson(await app.request(`${history}/1/restore`, json('POST', { expectedVersion: 4 })))).version, 5);
  assert.deepEqual(await edits(), blur);

  // An edit that no save has recorded yet gets its own version before it is replaced.
  const unsaved = { annotations: [], crop: { x: 5, y: 5, w: 50, h: 50 } };
  await responseJson(await app.request(metaUrl, json('PUT', unsaved)));
  assert.equal((await responseJson(await app.request(`${history}/2/restore`, json('POST', { expectedVersion: 5 })))).version, 7);
  assert.deepEqual(await edits(), plain);
  assert.deepEqual((await responseJson(await app.request(`${history}/6`))).images[image.id], unsaved);
});

test('versions saved before screenshot edits were recorded keep the current ones on restore', async (t) => {
  const database = fixture(t);
  const image = database.store.createImage(readOriginalImage(screenshot, 'capture.png'));
  const { id } = database.store.createDoc({ title: 'Doc', markdown: `![Log](/api/images/${image.id})` });
  const legacy = new Database(join(database.directory, 'folio.sqlite'));
  legacy.exec('ALTER TABLE document_versions DROP COLUMN images');
  legacy.close();
  database.restart();
  const { store } = database;
  assert.equal(store.getDocVersion(id, 1).images, null);
  const crop = { x: 1, y: 1, w: 10, h: 10 };
  store.updateImage(image.id, { annotations: [], crop });
  assert.equal(store.updateDoc(id, { markdown: 'No image' }).version, 2);
  assert.equal(store.restoreDocVersion(id, 1, 2).version, 3);
  assert.deepEqual(JSON.parse(store.getImage(image.id).crop), crop);
});

test('frequent autosaves share a history entry without losing useful restore points', (t) => {
  const { store, directory } = fixture(t);
  const connection = new Database(join(directory, 'folio.sqlite'));
  t.after(() => connection.close());
  const { id } = store.createDoc({ title: 'Doc', markdown: '1' });
  const age = (seconds) => {
    for (const { version, updated_at } of connection.prepare('SELECT version, updated_at FROM document_versions WHERE document_id = ?').all(id)) {
      connection.prepare('UPDATE document_versions SET updated_at = ? WHERE document_id = ? AND version = ?')
        .run(new Date(Date.parse(updated_at) - seconds * 1000).toISOString(), id, version);
    }
  };
  const save = (options) => {
    const { version } = store.getDoc(id);
    store.updateDoc(id, { markdown: String(version + 1), expectedVersion: version, ...options });
  };
  const versions = () => store.listDocVersions(id, null).items.map(({ version }) => version);

  save(); save(); save();
  assert.deepEqual(versions(), [4, 1]);
  // Continuous editing still leaves a restore point once five minutes have passed.
  age(200); save(); age(200); save();
  assert.deepEqual(versions(), [6, 1]);
  save();
  assert.deepEqual(versions(), [7, 6, 1]);
  // The last save before a break is kept.
  save(); age(3600); save();
  assert.deepEqual(versions(), [9, 8, 6, 1]);
  // So is work replaced while resolving a conflict, or by a client that sends no version.
  save({ keepPrevious: true });
  assert.deepEqual(versions(), [10, 9, 8, 6, 1]);
  save({ expectedVersion: undefined });
  assert.deepEqual(versions(), [11, 10, 9, 8, 6, 1]);
  assert.equal(store.restoreDocVersion(id, 1, 11).version, 12);
  save();
  assert.deepEqual(versions(), [13, 12, 11, 10, 9, 8, 6, 1]);
});

test('a configured password protects everything except the health check', async (t) => {
  const { store } = fixture(t);
  const app = createApp(store, undefined, 'secret');
  const signIn = (password) => ({ headers: { Authorization: `Basic ${btoa(`folio:${password}`)}` } });
  await responseJson(await app.request('/api/health'));
  for (const path of ['/', '/api/docs', '/api/exports']) {
    const denied = await app.request(path);
    assert.match(denied.headers.get('WWW-Authenticate') ?? '', /^Basic/);
    await responseJson(denied, 401);
  }
  await responseJson(await app.request('/api/docs', signIn('wrong')), 401);
  await responseJson(await app.request('/api/docs', signIn('secret')));
});
