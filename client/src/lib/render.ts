/**
 * Single source of truth for rendering screenshots + annotations + crop.
 *
 * Both the document view (DocImage, via `renderFittedToCanvas`) and the screenshot editor modal
 * (which calls `drawScene` with `showFull: true`) go through `drawScene`, so pixelation, arrow
 * heads, text metrics, fills and stroke handling are guaranteed to be identical everywhere.
 *
 * Everything is drawn non-destructively from the original image + JSON; nothing is ever baked in.
 */
import type { Annotation, Crop, Rect } from '../types';

export const FONT_FAMILY = 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_WEIGHT = 600;
export const LINE_HEIGHT = 1.3;
/** Fill opacity used when a rect/ellipse carries an optional `fill` hex color. */
const FILL_ALPHA = 0.2;
const CROP_SCRIM = 'rgba(15, 18, 30, 0.55)';

export function annotationFont(fontSize: number): string {
  return `${FONT_WEIGHT} ${fontSize}px ${FONT_FAMILY}`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Normalises a rect so w/h are non-negative. */
export function normalizeRect(rect: Rect): Rect {
  const x = rect.w < 0 ? rect.x + rect.w : rect.x;
  const y = rect.h < 0 ? rect.y + rect.h : rect.y;
  return { x, y, w: Math.abs(rect.w), h: Math.abs(rect.h) };
}

/** Normalises and clamps a rect to the image bounds. */
export function clampRect(rect: Rect, imageWidth: number, imageHeight: number): Rect {
  const n = normalizeRect(rect);
  const x1 = clamp(Math.round(n.x), 0, imageWidth);
  const y1 = clamp(Math.round(n.y), 0, imageHeight);
  const x2 = clamp(Math.round(n.x + n.w), 0, imageWidth);
  const y2 = clamp(Math.round(n.y + n.h), 0, imageHeight);
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

/** The visible region of the original image after crop is applied ("post-crop space"). */
export function getViewport(crop: Crop, imageWidth: number, imageHeight: number): Rect {
  if (!crop) return { x: 0, y: 0, w: imageWidth, h: imageHeight };
  const x = clamp(crop.x, 0, imageWidth - 1);
  const y = clamp(crop.y, 0, imageHeight - 1);
  const w = clamp(crop.w, 1, imageWidth - x);
  const h = clamp(crop.h, 1, imageHeight - y);
  return { x, y, w, h };
}

export type SceneOptions = {
  /**
   * Editor mode: draw the whole original image and dim the area outside `crop` instead of
   * cropping, so annotations and the crop rectangle stay adjustable.
   */
  showFull?: boolean;
};

/**
 * Draws the scene (image + annotations + crop) into `ctx`.
 *
 * The caller sets a transform that maps original-image pixel coordinates to device pixels.
 * Rendering order: base image, then annotations (each offset against the crop origin via the
 * context translation), then — in `showFull` mode — the crop scrim.
 */
export function drawScene(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  imageWidth: number,
  imageHeight: number,
  annotations: Annotation[],
  crop: Crop,
  options: SceneOptions = {},
): void {
  const showFull = options.showFull === true;
  const viewport = showFull ? { x: 0, y: 0, w: imageWidth, h: imageHeight } : getViewport(crop, imageWidth, imageHeight);

  ctx.save();
  ctx.translate(-viewport.x, -viewport.y);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, imageWidth, imageHeight);

  for (const annotation of annotations) {
    drawAnnotation(ctx, image, imageWidth, imageHeight, annotation);
  }
  ctx.restore();

  if (showFull && crop) {
    const c = getViewport(crop, imageWidth, imageHeight);
    ctx.save();
    ctx.fillStyle = CROP_SCRIM;
    ctx.beginPath();
    ctx.rect(0, 0, imageWidth, imageHeight);
    ctx.rect(c.x, c.y, c.w, c.h);
    ctx.fill('evenodd');
    ctx.restore();
  }
}

/** Draws one annotation in original-image pixel-space (ctx is already translated by the crop origin). */
function drawAnnotation(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  imageWidth: number,
  imageHeight: number,
  annotation: Annotation,
): void {
  switch (annotation.type) {
    case 'rect': {
      const r = normalizeRect(annotation);
      if (annotation.fill) {
        ctx.save();
        ctx.globalAlpha = FILL_ALPHA;
        ctx.fillStyle = annotation.fill;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.restore();
      }
      ctx.save();
      ctx.strokeStyle = annotation.color;
      ctx.lineWidth = annotation.strokeWidth;
      ctx.lineJoin = 'round';
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.restore();
      break;
    }
    case 'ellipse': {
      const r = normalizeRect(annotation);
      const cx = r.x + r.w / 2;
      const cy = r.y + r.h / 2;
      const rx = r.w / 2;
      const ry = r.h / 2;
      if (rx <= 0 || ry <= 0) break;
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      if (annotation.fill) {
        ctx.globalAlpha = FILL_ALPHA;
        ctx.fillStyle = annotation.fill;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = annotation.color;
      ctx.lineWidth = annotation.strokeWidth;
      ctx.stroke();
      ctx.restore();
      break;
    }
    case 'arrow': {
      const dx = annotation.x2 - annotation.x1;
      const dy = annotation.y2 - annotation.y1;
      const length = Math.hypot(dx, dy);
      if (length < 0.5) break;
      const ux = dx / length;
      const uy = dy / length;
      const headLength = Math.min(Math.max(14, annotation.strokeWidth * 4.4), length * 0.6);
      const headWidth = headLength * 0.92;
      const baseX = annotation.x2 - ux * headLength;
      const baseY = annotation.y2 - uy * headLength;
      const px = -uy;
      const py = ux;

      ctx.save();
      ctx.strokeStyle = annotation.color;
      ctx.fillStyle = annotation.color;
      ctx.lineWidth = annotation.strokeWidth;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(annotation.x1, annotation.y1);
      ctx.lineTo(annotation.x2 - ux * headLength * 0.72, annotation.y2 - uy * headLength * 0.72);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(annotation.x2, annotation.y2);
      ctx.lineTo(baseX + px * (headWidth / 2), baseY + py * (headWidth / 2));
      ctx.lineTo(baseX - px * (headWidth / 2), baseY - py * (headWidth / 2));
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      break;
    }
    case 'text': {
      const lines = annotation.text.split('\n');
      const lineHeight = annotation.fontSize * LINE_HEIGHT;
      ctx.save();
      ctx.font = annotationFont(annotation.fontSize);
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.fillStyle = annotation.color;
      ctx.shadowColor = 'rgba(15, 23, 42, 0.28)';
      ctx.shadowBlur = annotation.fontSize * 0.1;
      ctx.shadowOffsetY = annotation.fontSize * 0.035;
      lines.forEach((line, index) => {
        ctx.fillText(line, annotation.x, annotation.y + index * lineHeight);
      });
      ctx.restore();
      break;
    }
    case 'blur': {
      const r = clampRect(annotation, imageWidth, imageHeight);
      if (r.w < 1 || r.h < 1) break;
      // `intensity` (1..30) is a pixel radius; each mosaic cell is twice that, in original px.
      const cell = Math.max(2, Math.round(annotation.intensity * 2));
      const cols = Math.max(1, Math.ceil(r.w / cell));
      const rows = Math.max(1, Math.ceil(r.h / cell));
      const { canvas, width, height } = pixelate(image, r.x, r.y, r.w, r.h, cols, rows);
      if (width === 0 || height === 0) break;
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(canvas, 0, 0, width, height, r.x, r.y, r.w, r.h);
      ctx.restore();
      break;
    }
  }
}

/* ------------------------------------------------------------------------------------------------
 * Mosaic (privacy blur) helper.
 * Downscales the source region step by step (box-average-ish, no skipped pixels), then upscales
 * with `imageSmoothingEnabled = false` so the result is crisp pixel blocks that destroy legibility.
 * ---------------------------------------------------------------------------------------------- */

let scratchA: HTMLCanvasElement | null = null;
let scratchB: HTMLCanvasElement | null = null;

function scratchCanvases(): [HTMLCanvasElement, HTMLCanvasElement] {
  if (!scratchA) scratchA = document.createElement('canvas');
  if (!scratchB) scratchB = document.createElement('canvas');
  return [scratchA, scratchB];
}

function pixelate(
  image: CanvasImageSource,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  cols: number,
  rows: number,
): { canvas: HTMLCanvasElement; width: number; height: number } {
  const [first, second] = scratchCanvases();
  let current = first;
  let target = second;
  let source: CanvasImageSource = image;
  let sourceX = sx;
  let sourceY = sy;
  let sourceW = sw;
  let sourceH = sh;

  for (let guard = 0; guard < 10 && sourceW >= cols * 2 && sourceH >= rows * 2; guard += 1) {
    const nextW = Math.max(cols, Math.floor(sourceW / 2));
    const nextH = Math.max(rows, Math.floor(sourceH / 2));
    current.width = nextW;
    current.height = nextH;
    const ctx = current.getContext('2d');
    if (!ctx) return { canvas: current, width: 0, height: 0 };
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, sourceX, sourceY, sourceW, sourceH, 0, 0, nextW, nextH);
    source = current;
    sourceX = 0;
    sourceY = 0;
    sourceW = nextW;
    sourceH = nextH;
    const swap = current;
    current = target;
    target = swap;
  }

  current.width = cols;
  current.height = rows;
  const ctx = current.getContext('2d');
  if (!ctx) return { canvas: current, width: 0, height: 0 };
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sourceX, sourceY, sourceW, sourceH, 0, 0, cols, rows);
  return { canvas: current, width: cols, height: rows };
}

/* ------------------------------------------------------------------------------------------------
 * Document-view renderer.
 * ---------------------------------------------------------------------------------------------- */

/**
 * Fits the scene into `canvas` at `cssWidth` CSS px (height follows the viewport aspect ratio)
 * and draws it at device-pixel resolution. Used by DocImage so document overlays match the modal.
 */
export function renderFittedToCanvas(
  canvas: HTMLCanvasElement,
  image: CanvasImageSource,
  imageWidth: number,
  imageHeight: number,
  annotations: Annotation[],
  crop: Crop,
  cssWidth: number,
  pixelRatio: number,
): void {
  const viewport = getViewport(crop, imageWidth, imageHeight);
  const width = Math.max(1, Math.round(cssWidth));
  const height = Math.max(1, Math.round((width * viewport.h) / viewport.w));
  const dpr = clamp(pixelRatio || 1, 1, 2);
  const backingWidth = Math.max(1, Math.round(width * dpr));
  const backingHeight = Math.max(1, Math.round(height * dpr));

  if (canvas.width !== backingWidth) canvas.width = backingWidth;
  if (canvas.height !== backingHeight) canvas.height = backingHeight;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, backingWidth, backingHeight);
  const scale = backingWidth / viewport.w;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  drawScene(ctx, image, imageWidth, imageHeight, annotations, crop);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}
