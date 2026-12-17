import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { serve } from '@hono/node-server';
import { chromium, firefox, webkit } from 'playwright';
import { createApp } from '../dist/app.js';
import { openStore } from '../dist/db.js';
import { renderPdf } from '../dist/exports/print.js';
import { readOriginalImage } from '../dist/image.js';

const clientDirectory = fileURLToPath(new URL('../../client/dist', import.meta.url));

/** Set FOLIO_TEST_BROWSER to firefox or webkit to run these checks there. */
function launchBrowser() {
  const name = process.env.FOLIO_TEST_BROWSER ?? 'chromium';
  if (name === 'chromium') return chromium.launch({ executablePath: process.env.FOLIO_CHROMIUM_PATH });
  const type = { firefox, webkit }[name];
  if (!type) throw new Error(`Unknown FOLIO_TEST_BROWSER: ${name}`);
  return type.launch();
}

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
  browser = await launchBrowser();
  const page = await (await browser.newContext()).newPage();
  await page.goto(base);
  const editor = page.locator('.tiptap.ProseMirror');
  await editor.waitFor();
  return { page, editor, doc, store, base };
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

test('a save whose response was lost is not reported as a conflict', { timeout: 20_000 }, async (t) => {
  const { page, editor, doc, store } = await fixture(t);
  let loseResponse = true;
  await page.route(`**/api/docs/${doc.id}`, async (route) => {
    if (!loseResponse || route.request().method() !== 'PUT') return route.continue();
    loseResponse = false;
    await route.fetch();
    await route.abort();
  });
  await edit(editor, 'Stored without a response');
  await page.locator('.save-indicator.is-error').waitFor();
  assert.equal(store.getDoc(doc.id).markdown, 'Stored without a response');
  await edit(editor, 'A newer edit');
  await waitForSave(page, doc.id, 'A newer edit');
  assert.equal(await page.getByRole('region', { name: 'Recovered draft' }).count(), 0);
});

test('a conflict offers the server copy only after a fresh one has loaded', { timeout: 20_000 }, async (t) => {
  const { page, editor, doc, store } = await fixture(t);
  await edit(editor, 'First autosave');
  await waitForSave(page, doc.id, 'First autosave');
  let blockReads = true;
  await page.route(`**/api/docs/${doc.id}`, (route) => (
    blockReads && route.request().method() === 'GET' ? route.abort() : route.continue()
  ));
  store.updateDoc(doc.id, { markdown: 'Edited in another tab' });
  await edit(editor, 'My conflicting edit');
  const useServer = page.getByRole('button', { name: 'Use server copy' });
  await useServer.waitFor();
  assert.equal(await useServer.isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Save draft' }).isDisabled(), true);
  blockReads = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await useServer.click();
  assert.equal(await editor.innerText(), 'Edited in another tab');
});

test('the toolbar follows the selection and toggled inline code covers all typed text', { timeout: 20_000 }, async (t) => {
  const { page, editor, doc, store } = await fixture(t);
  const link = page.getByRole('button', { name: /^(Add |Insert |Edit )?link/i }).first();
  assert.equal(await link.isDisabled(), true);
  await editor.evaluate((element) => element.editor.commands.setTextSelection({ from: 1, to: 6 }));
  await page.waitForFunction((button) => !button.disabled, await link.elementHandle());
  await edit(editor, 'Run');
  await editor.locator('p').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' ');
  await page.keyboard.press('ControlOrMeta+e');
  await page.keyboard.type('abc');
  await page.keyboard.press('ControlOrMeta+e');
  await page.keyboard.type(' now');
  let saved = '';
  for (let attempt = 0; attempt < 50 && !saved.endsWith('now'); attempt++) {
    await page.waitForTimeout(100);
    saved = store.getDoc(doc.id).markdown;
  }
  assert.match(saved, /^Run `abc` now$/);
});

test('a failed status check does not fail a PDF export', { timeout: 20_000 }, async (t) => {
  const { page } = await fixture(t);
  let checks = 0;
  const job = { id: 'exp_test', status: 'queued', title: 'Reload check', error: null, downloadUrl: null };
  await page.route('**/api/docs/*/exports', (route) => route.fulfill({ status: 202, json: job }));
  await page.route('**/api/exports', (route) => {
    checks += 1;
    return checks <= 3 ? route.abort() : route.fulfill({ json: [{ ...job, status: 'ready', downloadUrl: '/api/exports/exp_test/file' }] });
  });
  await page.getByRole('button', { name: 'Export PDF' }).click();
  await page.getByText('PDF downloaded.').waitFor();
  assert.equal(await page.getByText("Couldn't export the PDF").count(), 0);
});

test('PDF export embeds an annotated screenshot at its saved crop size', { timeout: 20_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'folio-pdf-test-'));
  const store = openStore(directory);
  let browser;
  t.after(async () => {
    await browser?.close();
    store.close();
    await rm(directory, { recursive: true, force: true });
  });

  const bytes = readFileSync(new URL('../../samples/03-checkout-visual-audit/images/payment-state-diagram.png', import.meta.url));
  const image = store.createImage(readOriginalImage(bytes, 'payment.png'));
  const doc = store.createDoc({ title: 'PDF check', markdown: `![Payment](/api/images/${image.id})` });
  store.updateImage(image.id, {
    crop: { x: 30, y: 40, w: 101, h: 119 },
    annotations: [{ id: 'box', type: 'rect', x: 45, y: 55, w: 40, h: 60, strokeWidth: 3, color: '#f00000' }],
  });
  const job = store.createExport(doc.id);
  const renderer = readFileSync(new URL('../dist/print-renderer.js', import.meta.url), 'utf8');
  const fonts = readFileSync(new URL('../dist/print-fonts.css', import.meta.url), 'utf8');
  browser = await chromium.launch({ executablePath: process.env.FOLIO_CHROMIUM_PATH });

  const pdf = await renderPdf(browser, JSON.parse(job.snapshot), store.exportQueue.folder(job.id), renderer, fonts);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  // Chromium leaves image dictionaries readable even when it compresses the pixel stream.
  assert.match(pdf.toString('latin1'), /\/Subtype \/Image\b[^>]*\/Width 101\s*\/Height 119\b/);
  assert.match(pdf.toString('latin1'), /\/BaseFont \/\w+\+Inter/);
  assert.doesNotMatch(pdf.toString('latin1'), /\/Subtype \/Type3\b/);
});

test('a screenshot edit becomes a version that can be previewed and restored', { timeout: 30_000 }, async (t) => {
  const { page, doc, store } = await fixture(t);
  const file = new URL('../../samples/03-checkout-visual-audit/images/payment-state-diagram.png', import.meta.url);
  const image = store.createImage(readOriginalImage(readFileSync(file), 'payment.png'));
  store.updateDoc(doc.id, { markdown: `![Payment](/api/images/${image.id})` });
  await page.reload();
  const pixels = (selector) => page.locator(selector).evaluate((canvas) => {
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    let red = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] > 200 && data[i + 1] < 100 && data[i + 2] < 100) red += 1;
    return red;
  });
  await page.waitForSelector('.doc-image-canvas');
  const before = await pixels('.doc-image-canvas');

  await page.locator('.doc-image').hover();
  await page.getByRole('button', { name: 'Edit screenshot' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /^Rectangle/ }).click();
  const box = await dialog.locator('canvas').first().boundingBox();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 5 });
  await page.mouse.up();
  await dialog.getByRole('button', { name: /^Save/ }).click();
  await dialog.waitFor({ state: 'detached' });
  for (let attempt = 0; attempt < 50 && store.getDoc(doc.id).version < 3; attempt++) await page.waitForTimeout(100);
  assert.equal(store.getDoc(doc.id).version, 3);
  assert.equal(store.getDocVersion(doc.id, 2).images[image.id].annotations.length, 0);
  assert.equal(store.getDocVersion(doc.id, 3).images[image.id].annotations.length, 1);
  assert.ok(await pixels('main .doc-image-canvas') > before);

  await page.getByRole('button', { name: 'Version history' }).click();
  await page.getByRole('button', { name: /^Version 2/ }).click();
  await page.getByText('Screenshot edits are restored as shown.').waitFor();
  await page.waitForSelector('.version-preview .doc-image-canvas');
  await page.waitForTimeout(200);
  const previewed = await pixels('.version-preview .doc-image-canvas');
  await page.getByRole('button', { name: /^Version 3/ }).click();
  await page.waitForSelector('.version-preview .doc-image-canvas');
  await page.waitForTimeout(200);
  assert.ok(await pixels('.version-preview .doc-image-canvas') > previewed);
  await page.getByRole('button', { name: /^Version 2/ }).click();
  await page.getByRole('button', { name: 'Restore this version' }).click();
  await page.getByText('Version restored.').waitFor();
  assert.equal(store.getImage(image.id).annotations, '[]');
});

test('screenshot annotations can be typed, selected, moved and resized on the canvas', { timeout: 30_000 }, async (t) => {
  const { page, doc, store } = await fixture(t);
  const file = new URL('../../samples/03-checkout-visual-audit/images/payment-state-diagram.png', import.meta.url);
  const image = store.createImage(readOriginalImage(readFileSync(file), 'payment.png'));
  store.updateDoc(doc.id, { markdown: `![Payment](/api/images/${image.id})` });
  await page.reload();
  await page.waitForSelector('.doc-image-canvas');
  await page.locator('.doc-image').hover();
  await page.getByRole('button', { name: 'Edit screenshot' }).click();
  const dialog = page.getByRole('dialog');
  const box = await dialog.locator('canvas').first().boundingBox();
  const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
  const drag = async (from, to) => {
    await page.mouse.move(...at(...from));
    await page.mouse.down();
    await page.mouse.move(...at(...to), { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(100);
  };
  await page.keyboard.press('r');
  await drag([0.2, 0.2], [0.4, 0.4]);
  await drag([0.3, 0.3], [0.4, 0.4]);
  await drag([0.5, 0.5], [0.6, 0.7]);
  // Escape gives up a resize, and the rest of that drag does nothing.
  await page.mouse.move(...at(0.6, 0.7));
  await page.mouse.down();
  await page.mouse.move(...at(0.8, 0.8), { steps: 5 });
  await page.keyboard.press('Escape');
  await page.mouse.move(...at(0.9, 0.9), { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press('t');
  await page.mouse.click(...at(0.1, 0.8));
  await page.keyboard.type('Label');
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: /^Save/ }).click();
  await dialog.waitFor({ state: 'detached' });

  const [rect, text] = JSON.parse(store.getImage(image.id).annotations);
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 4, `${actual} is not close to ${expected}`);
  near(rect.x, image.width * 0.3);
  near(rect.y, image.height * 0.3);
  near(rect.w, image.width * 0.3);
  near(rect.h, image.height * 0.4);
  assert.equal(text.text, 'Label');
});

test('the screenshot editor loads on demand, and a failed download is reported', { timeout: 30_000 }, async (t) => {
  const { page, doc, store } = await fixture(t);
  const file = new URL('../../samples/03-checkout-visual-audit/images/payment-state-diagram.png', import.meta.url);
  const image = store.createImage(readOriginalImage(readFileSync(file), 'payment.png'));
  store.updateDoc(doc.id, { markdown: `![Payment](/api/images/${image.id})` });
  let requested = 0;
  await page.route('**/assets/ScreenshotEditor-*.js', (route) => { requested += 1; return route.abort(); });
  await page.reload();
  await page.waitForSelector('.doc-image-canvas');
  assert.equal(requested, 0);
  await page.locator('.doc-image').hover();
  await page.getByRole('button', { name: 'Edit screenshot' }).click();
  await page.getByText('load the screenshot editor').waitFor();
  assert.ok(requested > 0);
  assert.equal(await page.getByRole('dialog').count(), 0);
});

test('on a touch screen, a small label can still be moved and edited while it is selected', { timeout: 30_000 }, async (t) => {
  const { page: desktop, doc, store, base } = await fixture(t);
  const page = await (await desktop.context().browser().newContext({ hasTouch: true, viewport: { width: 390, height: 760 } })).newPage();
  const file = new URL('../../samples/03-checkout-visual-audit/images/payment-state-diagram.png', import.meta.url);
  const image = store.createImage(readOriginalImage(readFileSync(file), 'payment.png'));
  store.updateDoc(doc.id, { markdown: `![Payment](/api/images/${image.id})` });
  const label = { id: 'label', type: 'text', x: 400, y: 400, text: 'Hi', fontSize: 60, color: '#ef4444' };
  await page.request.put(`${base}/api/images/${image.id}/meta`, { data: { annotations: [label], crop: null } });
  await page.goto(base);
  await page.waitForSelector('.doc-image-canvas');
  await page.getByRole('button', { name: 'Edit screenshot' }).click();
  const dialog = page.getByRole('dialog', { name: 'Screenshot editor' });
  const box = await dialog.locator('canvas').first().boundingBox();
  const scale = box.width / image.width;
  const at = (x, y) => [box.x + x * scale, box.y + y * scale];
  await page.mouse.click(...at(427, 439));
  await page.mouse.move(...at(427, 439));
  await page.mouse.down();
  await page.mouse.move(...at(527, 539), { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  await page.mouse.dblclick(...at(527, 539));
  await page.keyboard.type('!');
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: /^Save/ }).click();
  await dialog.waitFor({ state: 'detached' });
  const [saved] = JSON.parse(store.getImage(image.id).annotations);
  assert.equal(saved.text, 'Hi!');
  assert.equal(saved.fontSize, 60);
  assert.ok(Math.abs(saved.x - 500) <= 8 && Math.abs(saved.y - 500) <= 8, `moved to ${saved.x}, ${saved.y}`);
});

async function secondTab(page, base) {
  const other = await page.context().newPage();
  await other.goto(base);
  const editor = other.locator('.tiptap.ProseMirror');
  await editor.waitFor();
  return { other, editor };
}

const banner = (page) => page.getByRole('region', { name: 'Recovered draft' });

test('an idle tab follows saves, renames and deletions from another tab', { timeout: 30_000 }, async (t) => {
  const { page, editor, doc, store, base } = await fixture(t);
  const { other, editor: otherEditor } = await secondTab(page, base);
  await otherEditor.locator('p').click();
  await other.keyboard.press('End');
  await editor.evaluate((element) => element.editor.commands.insertContentAt(0, '<p>Added above</p>'));
  await page.getByLabel('Document title').fill('Renamed');
  await otherEditor.getByText('Added above').waitFor();
  await other.waitForFunction(() => document.querySelector('.doc-title').value === 'Renamed');
  await waitForSave(page, doc.id, 'Added above\n\nSaved original');
  await other.waitForTimeout(300);
  const { version } = store.getDoc(doc.id);

  // The caret stayed where it was, and the other tab continues from the new version.
  await other.keyboard.type('!');
  await editor.getByText('Saved original!').waitFor();
  assert.equal(store.getDoc(doc.id).version, version + 1);
  // Undo reverts this tab's own typing, not the other tab's work.
  await other.keyboard.press('ControlOrMeta+z');
  await waitForSave(other, doc.id, 'Added above\n\nSaved original');
  assert.equal(await banner(page).count() + await banner(other).count(), 0);

  store.createDoc({ title: 'Remaining', markdown: 'Still here' });
  await page.evaluate((id) => fetch(`/api/docs/${id}`, { method: 'DELETE' }), doc.id);
  await other.evaluate(() => window.dispatchEvent(new Event('focus')));
  await other.getByText('This document was deleted in another tab.').waitFor();
  await otherEditor.getByText('Still here').waitFor();
});

test('a tab with unsaved edits keeps them and reports the conflict at once', { timeout: 30_000 }, async (t) => {
  const { page, editor, doc, store, base } = await fixture(t);
  const { other, editor: otherEditor } = await secondTab(page, base);
  let offline = true;
  await other.route(`**/api/docs/${doc.id}`, (route) => (
    offline && route.request().method() === 'PUT' ? route.abort() : route.continue()
  ));
  await edit(otherEditor, 'Unsaved here');
  await other.locator('.save-indicator.is-error').waitFor();
  offline = false;
  await edit(editor, 'Saved first');
  await banner(other).waitFor();
  assert.equal(await otherEditor.innerText(), 'Unsaved here');

  // The banner offers the newest copy, even when that changes while it is open.
  await edit(editor, 'Saved second');
  await waitForSave(page, doc.id, 'Saved second');
  await other.waitForTimeout(300);
  await other.getByRole('button', { name: 'Save draft' }).click();
  await editor.getByText('Unsaved here').waitFor();
  assert.equal(store.getDoc(doc.id).markdown, 'Unsaved here');
  assert.equal(await banner(page).count(), 0);
  assert.ok(store.listDocVersions(doc.id, null).items.some(({ version }) => store.getDocVersion(doc.id, version).markdown === 'Saved second'));
});

test('a tab picks up changes from another device when it regains focus', { timeout: 20_000 }, async (t) => {
  const { page, editor, doc, store } = await fixture(t);
  store.updateDoc(doc.id, { markdown: 'Edited elsewhere' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await editor.getByText('Edited elsewhere').waitFor();
  assert.equal(store.getDoc(doc.id).version, 2);
});

test('screenshot edits reach other tabs, and an open dialog delays document changes', { timeout: 30_000 }, async (t) => {
  const { page, editor, doc, store, base } = await fixture(t);
  const file = new URL('../../samples/03-checkout-visual-audit/images/payment-state-diagram.png', import.meta.url);
  const image = store.createImage(readOriginalImage(readFileSync(file), 'payment.png'));
  store.updateDoc(doc.id, { markdown: `![Payment](/api/images/${image.id})` });
  await page.reload();
  await editor.locator('canvas').waitFor();
  const { other, editor: otherEditor } = await secondTab(page, base);
  await otherEditor.locator('canvas').waitFor();

  const openEditor = async () => {
    await page.locator('.doc-image').hover();
    await page.getByRole('button', { name: 'Edit screenshot' }).click();
    await page.getByRole('dialog').waitFor();
  };
  await openEditor();
  // While the dialog is open, the other tab changes the document.
  await otherEditor.evaluate((element) => element.editor.commands.insertContentAt(0, '<p>From the other tab</p>'));
  await other.locator('.save-indicator.is-saved').waitFor();
  await page.waitForTimeout(1200);
  assert.equal(await page.getByRole('dialog').count(), 1);
  assert.equal(await editor.getByText('From the other tab').count(), 0);

  const ratio = () => otherEditor.locator('canvas').evaluate((canvas) => canvas.style.aspectRatio);
  const before = await ratio();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /^Crop/ }).click();
  const box = await dialog.locator('canvas').first().boundingBox();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: /^Save/ }).click();
  await dialog.waitFor({ state: 'detached' });
  await editor.getByText('From the other tab').waitFor();
  for (let attempt = 0; attempt < 30 && await ratio() === before; attempt++) await other.waitForTimeout(100);
  assert.notEqual(await ratio(), before);
  await page.locator('.save-indicator.is-saved').waitFor();
  assert.match(store.getDoc(doc.id).markdown, /^From the other tab\n\n!\[Payment\]/);
  assert.equal(await banner(page).count() + await banner(other).count(), 0);
});

test('typed links and tables convert and are saved as Markdown', { timeout: 30_000 }, async (t) => {
  const { page, editor, doc, store } = await fixture(t);
  const type = async (markdown) => {
    await editor.evaluate((element) => element.editor.chain().clearContent().focus().run());
    for (const [index, line] of markdown.split('\n').entries()) {
      if (index) await page.keyboard.press('Enter');
      await page.keyboard.type(line);
    }
  };
  const saved = async (expected) => {
    try {
      await page.waitForFunction(async ({ id, expected }) =>
        (await (await fetch(`/api/docs/${id}`)).json()).markdown.trim() === expected, { id: doc.id, expected }, { timeout: 4_000 });
    } catch {
      assert.equal(store.getDoc(doc.id).markdown.trim(), expected);
    }
  };

  await type('See [the site](https://example.com) now');
  await saved('See [the site](https://example.com) now');
  await type('[**bold** site](example.com/a_(b)) after');
  await saved('[**bold** site](https://example.com/a_(b)) after');
  await type('![not a link](https://example.com)');
  assert.equal(await editor.locator('a').count(), 0);
  await type('[run](javascript:alert) x');
  assert.equal(await editor.locator('a[href^="javascript:"]').count(), 0);

  await type('| **Name** | Count |\n| --- | ---: |');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Apples');
  await page.keyboard.press('Tab');
  await page.keyboard.type('3');
  assert.deepEqual(await editor.locator('th, td').allInnerTexts(), ['Name', 'Count', 'Apples', '3']);
  assert.equal(await editor.locator('th strong').count(), 1);
  await page.locator('.save-indicator.is-saved').waitFor();
  await page.reload();
  await editor.locator('table').waitFor();
  assert.deepEqual(await editor.locator('th, td').allInnerTexts(), ['Name', 'Count', 'Apples', '3']);

  await type('| only | a line |');
  await page.keyboard.press('Enter');
  assert.equal(await editor.locator('table').count(), 0);
});

test('adding a table row or column moves the caret into it', { timeout: 20_000 }, async (t) => {
  const { page, editor } = await fixture(t);
  const actions = page.getByRole('group', { name: 'Table actions' });
  const add = (name) => actions.getByRole('button', { name, exact: true }).click();
  const cells = () => editor.locator('tr').evaluateAll((rows) => rows.map((row) => [...row.cells].map((cell) => cell.innerText.trim())));
  await editor.evaluate((element) => element.editor.commands.setContent(
    '<p>Before</p><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>', true));

  // From the middle of the table, and from its last column.
  await editor.locator('td', { hasText: '2' }).click();
  await add('Row');
  await page.keyboard.type('new row');
  assert.deepEqual(await cells(), [['A', 'B'], ['1', '2'], ['new row', ''], ['3', '4']]);
  await editor.locator('td', { hasText: '4' }).click();
  await add('Column');
  await page.keyboard.type('new column');
  assert.deepEqual(await cells(), [['A', 'B', ''], ['1', '2', ''], ['new row', '', ''], ['3', '4', 'new column']]);

  // From the header, and from the last row.
  await editor.locator('th', { hasText: 'A' }).click();
  await add('Column');
  await page.keyboard.type('header');
  assert.deepEqual((await cells())[0], ['A', 'header', 'B', '']);
  await editor.locator('td', { hasText: '3' }).click();
  await add('Row');
  await page.keyboard.type('last');
  assert.deepEqual((await cells()).at(-1), ['last', '', '', '']);

  // Several selected rows: the new one goes below the selection. One undo removes it.
  await editor.locator('td', { hasText: '1' }).dragTo(editor.locator('td', { hasText: 'new row' }));
  const before = await cells();
  await add('Row');
  assert.deepEqual((await cells())[3], ['', '', '', '']);
  await page.keyboard.press('ControlOrMeta+z');
  assert.deepEqual(await cells(), before);
});

test('screenshot labels are redrawn once their font has loaded, and match the PDF', { timeout: 30_000 }, async (t) => {
  const { page, editor, doc, store } = await fixture(t);
  const bytes = readFileSync(new URL('../../samples/03-checkout-visual-audit/images/payment-state-diagram.png', import.meta.url));
  const image = store.createImage(readOriginalImage(bytes, 'payment.png'));
  // The Cyrillic letters are in a font file that nothing else on the page loads.
  store.updateImage(image.id, { crop: null, annotations: [{ id: 'label', type: 'text', x: 100, y: 100, text: 'Label Привет', fontSize: 160, color: '#f00000' }] });
  store.updateDoc(doc.id, { markdown: `![Payment](/api/images/${image.id})` });

  const pixels = () => editor.locator('canvas').evaluate((canvas) => canvas.toDataURL());
  let allowFonts;
  const fontsAllowed = new Promise((done) => { allowFonts = done; });
  await page.route('**/*.woff2', async (route) => { await fontsAllowed; await route.continue(); });
  await page.reload();
  // Wait until the label has been drawn with the fallback font.
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.tiptap canvas');
    const data = canvas?.width ? canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height / 2).data : [];
    return data.some((value, index) => index % 4 === 0 && value > 200 && data[index + 1] < 20 && data[index + 2] < 20 && data[index + 3] > 200);
  });
  const fallback = await pixels();
  allowFonts();
  await page.waitForFunction((before) => document.querySelector('.tiptap canvas').toDataURL() !== before, fallback);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const loaded = await pixels();

  // The PDF export draws with this same script, on a page of its own.
  await page.addScriptTag({ content: readFileSync(new URL('../dist/print-renderer.js', import.meta.url), 'utf8') });
  const expected = await editor.locator('canvas').evaluate(async (shown, id) => {
    const { url, width, height, annotations, crop } = await (await fetch(`/api/images/${id}/meta`)).json();
    const original = new Image();
    original.src = url;
    await original.decode();
    const canvas = document.createElement('canvas');
    document.body.append(canvas); // For the app's font smoothing, which only changes the edges of letters.
    globalThis.FolioImageRenderer.renderFittedToCanvas(canvas, original, width, height, annotations, crop, shown.clientWidth, devicePixelRatio);
    canvas.remove();
    return canvas.toDataURL();
  }, image.id);
  assert.ok(loaded === expected, 'the label in the document differs from the one in the PDF');

  // With the fonts already there, the first drawing is the final one.
  const width = await editor.locator('canvas').evaluate((canvas) => canvas.clientWidth);
  await page.setViewportSize({ width: 700, height: 720 });
  await page.waitForFunction((before) => document.querySelector('.tiptap canvas').clientWidth !== before, width);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForFunction((expected) => document.querySelector('.tiptap canvas').toDataURL() === expected, loaded);
});

test('opening a document with screenshots makes no failing requests', { timeout: 20_000 }, async (t) => {
  const { page, editor, store } = await fixture(t);
  const bytes = readFileSync(new URL('../../samples/03-checkout-visual-audit/images/payment-state-diagram.png', import.meta.url));
  const image = store.createImage(readOriginalImage(bytes, 'diagram.png'));
  const markdown = `Text\n\n![Diagram](/api/images/${image.id})`;
  const withImage = store.createDoc({ title: 'With screenshot', markdown });
  const failures = [];
  page.on('response', (response) => response.status() >= 400 && failures.push(response.url()));
  await page.reload();
  await page.getByText('With screenshot').first().click();
  await editor.locator('.doc-image canvas').waitFor();
  await page.waitForLoadState('networkidle');
  assert.deepEqual(failures, []);

  // Copied HTML points at the file, and pasting it back keeps the stored reference.
  const copied = await editor.evaluate((element) => {
    const html = element.editor.getHTML();
    element.editor.commands.setContent(html, { emitUpdate: false });
    return { html, markdown: element.editor.getMarkdown() };
  });
  assert.match(copied.html, new RegExp(`src="/api/images/${image.id}/file"`));
  assert.equal(copied.markdown, store.getDoc(withImage.id).markdown);
});
