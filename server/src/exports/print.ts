import { join } from 'node:path';
import type { Browser } from 'playwright';
import type { Annotation, Crop, ImageMeta } from '../contract.js';
import { renderExportMarkup } from './markup.js';
import type { ExportSnapshot } from './queue.js';

const ORIGIN = 'https://folio-export.invalid';
const styles = `
  @page { size: A4; margin: 17mm 16mm; }
  body { margin: 0; font: 10.5pt/1.5 'Inter', Arial, sans-serif; color: #171717; }
  h1, h2, h3, h4, h5, h6 { font-weight: 600; line-height: 1.25; letter-spacing: -.02em; break-after: avoid; margin: 1.25em 0 .45em; }
  h1 { font-size: 17.5pt; font-weight: 700; }
  h2 { font-size: 14.5pt; }
  h3 { font-size: 12.5pt; }
  .document-title { font-size: 23pt; font-weight: 700; line-height: 1.2; letter-spacing: -.025em; margin: 0 0 6mm; padding-bottom: 5mm; border-bottom: 1px solid #e8e8e8; }
  p, ul, ol, dl, blockquote, pre, table { margin: .65em 0; }
  p, li { orphans: 2; widows: 2; }
  li.task { position: relative; list-style: none; }
  li.task::before { content: ''; position: absolute; left: -15pt; top: 2.6pt; box-sizing: border-box; width: 9.5pt; height: 9.5pt; border: 1pt solid #a3a3a3; border-radius: 2.5pt; }
  li.task.done { color: #696969; text-decoration: line-through; }
  li.task.done::before { border-color: #2563eb; background: #2563eb; }
  li.task.done::after { content: ''; position: absolute; left: -11.8pt; top: 4.3pt; width: 2.2pt; height: 4.4pt; border: solid #fff; border-width: 0 1.2pt 1.2pt 0; transform: rotate(45deg); }
  a { color: #2563eb; }
  code { font: .9em monospace; background: #f3f3f3; }
  pre { padding: 8pt; background: #f3f3f3; white-space: pre-wrap; overflow-wrap: anywhere; }
  pre code { background: none; }
  blockquote { border: 1px solid #d6e3fb; border-radius: 9pt; background: #eff4fd; color: #1d4ed8; padding: 5pt 12pt; }
  table { border-collapse: collapse; width: 100%; font-size: 9pt; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; }
  th, td { border: 1px solid #e0e0e0; padding: 5pt; text-align: left; overflow-wrap: anywhere; }
  th { background: #f3f3f3; }
  table:not(.too-wide) th { overflow-wrap: break-word; }
  .export-screenshot, p:has(> .export-screenshot:only-child) { break-inside: avoid; }
  .export-screenshot { display: block; width: auto; height: auto; max-width: 100%; max-height: 230mm; margin: .65em auto; }
`;

type CanvasRenderer = {
  loadLabelFonts(annotations: Annotation[]): Promise<void>;
  getViewport(crop: Crop, width: number, height: number): NonNullable<Crop>;
  drawScene(ctx: CanvasRenderingContext2D, image: HTMLImageElement, width: number, height: number, annotations: Annotation[], viewport: NonNullable<Crop>): void;
};

export async function renderPdf(browser: Browser, snapshot: ExportSnapshot, folder: string, renderer: string, fonts: string): Promise<Buffer> {
  const { html } = renderExportMarkup(snapshot.markdown);
  const title = snapshot.title.trim();
  const images = new Map(snapshot.images.map((image) => [image.id, image]));
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  // The watchdog aborts runaway renders, but the budget must scale with the document: every
  // screenshot is decoded, rasterized at full resolution and converted to a PNG data URL, so a
  // large document can legitimately take far longer than a small one.
  const budgetMs = Math.min(600_000, 60_000 + 30_000 * snapshot.images.length);
  const timeout = setTimeout(() => { void context.close().catch(() => {}); }, budgetMs);
  try {
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === ORIGIN && url.pathname === '/') {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html lang="en"><meta charset="utf-8"><style>${fonts}${styles}</style><body><header></header><main>${html}</main></body></html>` });
      }
      const id = url.origin === ORIGIN ? /^\/images\/([\w-]+)$/.exec(url.pathname)?.[1] : undefined;
      const image = id && images.get(id);
      if (image) return route.fulfill({ path: join(folder, image.id), contentType: image.mime });
      return route.abort();
    });

    const page = await context.newPage();
    await page.goto(ORIGIN);
    await page.addScriptTag({ content: renderer });
    await page.evaluate(async ({ title, images }: { title: string; images: ImageMeta[] }) => {
      if (title) {
        document.title = title;
        const heading = document.createElement('h1');
        heading.className = 'document-title';
        heading.textContent = title;
        document.querySelector('header')?.append(heading);
      }
      const { FolioImageRenderer: paint } = window as typeof window & { FolioImageRenderer: CanvasRenderer };
      const byId = new Map(images.map((image) => [image.id, image]));
      for (const target of document.querySelectorAll<HTMLImageElement>('img[data-image-id]')) {
        const meta = byId.get(target.dataset.imageId ?? '');
        if (!meta) throw new Error('A screenshot is missing from the export snapshot.');
        const image = new Image();
        // Wait for load, not decode(): decode() keeps every bitmap in memory, so it fails on small
        // servers once a document has several screenshots. Drawing and printing decode as needed.
        await new Promise((resolve, reject) => {
          image.onload = resolve;
          image.onerror = () => reject(new Error('Could not load a screenshot.'));
          image.src = `/images/${meta.id}`;
        });
        await paint.loadLabelFonts(meta.annotations);
        const viewport = paint.getViewport(meta.crop, meta.width, meta.height);
        const { w, h } = viewport;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(w));
        canvas.height = Math.max(1, Math.round(h));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Could not initialize the screenshot renderer.');
        ctx.scale(canvas.width / w, canvas.height / h);
        paint.drawScene(ctx, image, meta.width, meta.height, meta.annotations, viewport);
        const rendered = canvas.toDataURL('image/png');
        if (rendered === 'data:,') throw new Error('Screenshot exceeds the renderer canvas size.');
        target.className = 'export-screenshot';
        await new Promise((resolve, reject) => {
          target.onload = resolve;
          target.onerror = () => reject(new Error('Could not load a rendered screenshot.'));
          target.src = rendered;
        });
      }
      await document.fonts.ready;
      // Keep header words whole unless that would push the table past the printable width
      // (A4 less the @page margins).
      const main = document.querySelector('main')!;
      main.style.width = '178mm';
      for (const table of main.querySelectorAll('table')) {
        if (table.offsetWidth > table.parentElement!.clientWidth + 1) table.classList.add('too-wide');
      }
      main.style.width = '';
    }, { title, images: snapshot.images });
    return await page.pdf({ preferCSSPageSize: true, printBackground: true });
  } finally {
    clearTimeout(timeout);
    await context.close();
  }
}
