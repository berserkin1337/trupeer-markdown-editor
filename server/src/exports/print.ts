import { join } from 'node:path';
import type { Browser } from 'playwright';
import type { Annotation, Crop, ImageMeta } from '../contract.js';
import { renderExportMarkup } from './markup.js';
import type { ExportSnapshot } from './queue.js';

const ORIGIN = 'https://folio-export.invalid';
const styles = `
  @page { size: A4; margin: 17mm 16mm; }
  body { margin: 0; font: 10.5pt/1.5 Arial, sans-serif; color: #171827; }
  .document-title { font-size: 22pt; margin: 0 0 7mm; }
  h1, h2, h3, h4, h5, h6 { line-height: 1.2; break-after: avoid; margin: 1.25em 0 .45em; }
  h1 { font-size: 17pt; }
  h2 { font-size: 14pt; }
  h3 { font-size: 12pt; }
  p, ul, ol, dl, blockquote, pre, table { margin: .65em 0; }
  p, li { orphans: 2; widows: 2; }
  a { color: #4338ca; }
  code { font: .9em monospace; background: #f1f1f5; }
  pre { padding: 8pt; background: #f1f1f5; white-space: pre-wrap; overflow-wrap: anywhere; }
  pre code { background: none; }
  blockquote { border-left: 2pt solid #6366f1; padding: 1pt 0 1pt 9pt; }
  table { border-collapse: collapse; width: 100%; font-size: 9pt; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; }
  th, td { border: 1px solid #dddde7; padding: 5pt; text-align: left; overflow-wrap: anywhere; }
  th { background: #f1f1f5; }
  .export-screenshot, p:has(> .export-screenshot:only-child) { break-inside: avoid; }
  .export-screenshot { display: block; width: auto; height: auto; max-width: 100%; max-height: 230mm; margin: .65em auto; }
`;

type CanvasRenderer = {
  getViewport(crop: Crop, width: number, height: number): { w: number; h: number };
  drawScene(ctx: CanvasRenderingContext2D, image: HTMLImageElement, width: number, height: number, annotations: Annotation[], crop: Crop): void;
};

export async function renderPdf(browser: Browser, snapshot: ExportSnapshot, folder: string, renderer: string): Promise<Buffer> {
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
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html lang="en"><meta charset="utf-8"><style>${styles}</style><body><header></header><main>${html}</main></body></html>` });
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
        image.src = `/images/${meta.id}`;
        await image.decode();
        const { w, h } = paint.getViewport(meta.crop, meta.width, meta.height);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(w));
        canvas.height = Math.max(1, Math.round(h));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Could not initialize the screenshot renderer.');
        ctx.scale(canvas.width / w, canvas.height / h);
        paint.drawScene(ctx, image, meta.width, meta.height, meta.annotations, meta.crop);
        target.src = canvas.toDataURL('image/png');
        if (target.src === 'data:,') throw new Error('Screenshot exceeds the renderer canvas size.');
        target.className = 'export-screenshot';
        await target.decode();
      }
      await document.fonts.ready;
    }, { title, images: snapshot.images });
    return await page.pdf({ preferCSSPageSize: true, printBackground: true });
  } finally {
    clearTimeout(timeout);
    await context.close();
  }
}
