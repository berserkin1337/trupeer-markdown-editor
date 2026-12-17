import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { serve } from '@hono/node-server';
import { chromium } from 'playwright';
import { createApp } from '../dist/app.js';
import { openStore } from '../dist/db.js';

const clientDirectory = fileURLToPath(new URL('../../client/dist', import.meta.url));

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'folio-reload-test-'));
  const store = openStore(directory);
  let server;
  let browser;
  t.after(async () => {
    await browser?.close();
    if (server) await new Promise((done) => server.close(done));
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const doc = store.createDoc({ title: 'Reload check', markdown: 'Saved original' });
  const base = await new Promise((done, reject) => {
    const app = createApp(store, clientDirectory);
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, ({ port }) => done(`http://127.0.0.1:${port}`));
    server.once('error', reject);
  });
  browser = await chromium.launch({ executablePath: process.env.FOLIO_CHROMIUM_PATH });
  const page = await browser.newPage();
  await page.goto(base);
  const editor = page.locator('.tiptap.ProseMirror');
  await editor.waitFor();
  return { page, editor, doc, store };
}

async function edit(editor, text) {
  await editor.evaluate((element, text) => element.editor.commands.setContent(`<p>${text}</p>`, true), text);
}

async function waitForSave(page, id, text) {
  await page.waitForFunction(async ({ id, text }) => {
    const doc = await (await fetch(`/api/docs/${id}`)).json();
    return doc.markdown === text;
  }, { id, text });
  await page.locator('.save-indicator.is-saved').waitFor();
}

test('reload restores the latest edit when a save is interrupted', { timeout: 20_000 }, async (t) => {
  const { page, editor, doc, store } = await fixture(t);
  let blockWrites = true;
  await page.route(`**/api/docs/${doc.id}`, (route) => {
    if (blockWrites && route.request().method() === 'PUT') return route.abort();
    return route.continue();
  });
  await edit(editor, 'Recover this change');
  await page.reload();
  assert.equal(await editor.innerText(), 'Recover this change');
  assert.equal(store.getDoc(doc.id).markdown, 'Saved original');
  blockWrites = false;
  await page.keyboard.press('Control+s');
  await waitForSave(page, doc.id, 'Recover this change');
});

test('a reload recovers an edit made while the previous save was being acknowledged', { timeout: 20_000 }, async (t) => {
  const { page, editor, doc, store } = await fixture(t);
  let holdFirstWrite = true;
  let acknowledge;
  const releaseResponse = new Promise((done) => { acknowledge = done; });
  let sent;
  const completedWrite = new Promise((done) => { sent = done; });
  t.after(acknowledge);
  await page.route(`**/api/docs/${doc.id}`, async (route) => {
    if (!holdFirstWrite || route.request().method() !== 'PUT') return route.continue();
    holdFirstWrite = false;
    const response = await route.fetch();
    sent();
    await releaseResponse;
    await route.fulfill({ response }).catch(() => {});
  });
  await edit(editor, 'First save reached the server');
  await page.keyboard.press('Control+s');
  await completedWrite;
  assert.equal(store.getDoc(doc.id).markdown, 'First save reached the server');

  await edit(editor, 'A newer edit made before reload');
  await page.reload();
  acknowledge();
  assert.equal(await editor.innerText(), 'A newer edit made before reload');
  assert.equal(await page.getByRole('region', { name: 'Recovered draft' }).count(), 0);
  await waitForSave(page, doc.id, 'A newer edit made before reload');
});

test('a conflicting server revision survives another reload until the user picks a copy', { timeout: 20_000 }, async (t) => {
  const { page, editor, doc, store } = await fixture(t);
  await page.route(`**/api/docs/${doc.id}`, (route) => (
    route.request().method() === 'PUT' ? route.abort() : route.continue()
  ));
  await edit(editor, 'The local draft');
  store.updateDoc(doc.id, { markdown: 'A newer server copy' });

  for (let reload = 0; reload < 2; reload++) {
    await page.reload();
    await page.getByRole('region', { name: 'Recovered draft' }).waitFor();
    assert.equal(await editor.innerText(), 'The local draft');
    assert.equal(store.getDoc(doc.id).markdown, 'A newer server copy');
  }
  await page.getByRole('button', { name: 'Use server copy' }).click();
  assert.equal(await editor.innerText(), 'A newer server copy');
  await page.reload();
  await editor.waitFor();
  assert.equal(await page.getByRole('region', { name: 'Recovered draft' }).count(), 0);
});
