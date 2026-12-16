/**
 * Pure geometry helpers for the screenshot editor: measurement, hit-testing, move/resize math and
 * default style scales. Everything works in original-image pixel coordinates.
 */
import type { Annotation, AnnotationType, BlurAnnotation, EllipseAnnotation, Point, Rect, RectAnnotation, TextAnnotation } from '../types';
import { LINE_HEIGHT, annotationFont, clamp, clampRect, normalizeRect } from './render';

/* ------------------------------------------------------------------------------------------------
 * Text measurement (must match render.ts's font settings).
 * ---------------------------------------------------------------------------------------------- */

let measureCtx: CanvasRenderingContext2D | null = null;

export type TextMetrics = { width: number; height: number; lines: string[] };

export function measureText(text: string, fontSize: number): TextMetrics {
  const lines = text.split('\n');
  if (!measureCtx && typeof document !== 'undefined') {
    measureCtx = document.createElement('canvas').getContext('2d');
  }
  let maxWidth = 0;
  if (measureCtx) {
    measureCtx.font = annotationFont(fontSize);
    for (const line of lines) maxWidth = Math.max(maxWidth, measureCtx.measureText(line).width);
  } else {
    for (const line of lines) maxWidth = Math.max(maxWidth, line.length * fontSize * 0.58);
  }
  return {
    width: Math.max(maxWidth, fontSize * 0.4),
    height: lines.length * fontSize * LINE_HEIGHT,
    lines,
  };
}

/** Bounding box of any annotation in original-image pixels. */
export function getAnnotationBounds(annotation: Annotation): Rect {
  switch (annotation.type) {
    case 'arrow':
      return {
        x: Math.min(annotation.x1, annotation.x2),
        y: Math.min(annotation.y1, annotation.y2),
        w: Math.abs(annotation.x2 - annotation.x1),
        h: Math.abs(annotation.y2 - annotation.y1),
      };
    case 'text': {
      const m = measureText(annotation.text, annotation.fontSize);
      return { x: annotation.x, y: annotation.y, w: m.width, h: m.height };
    }
    default:
      return normalizeRect(annotation);
  }
}

/* ------------------------------------------------------------------------------------------------
 * Handles
 * ---------------------------------------------------------------------------------------------- */

export type HandleId = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
type ArrowHandleId = 'start' | 'end';
export type AnnotationHandleId = HandleId | ArrowHandleId;

export const BOX_HANDLE_IDS: HandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export function rectHandlePoint(rect: Rect, id: HandleId): Point {
  const midX = rect.x + rect.w / 2;
  const midY = rect.y + rect.h / 2;
  switch (id) {
    case 'nw':
      return { x: rect.x, y: rect.y };
    case 'n':
      return { x: midX, y: rect.y };
    case 'ne':
      return { x: rect.x + rect.w, y: rect.y };
    case 'e':
      return { x: rect.x + rect.w, y: midY };
    case 'se':
      return { x: rect.x + rect.w, y: rect.y + rect.h };
    case 's':
      return { x: midX, y: rect.y + rect.h };
    case 'sw':
      return { x: rect.x, y: rect.y + rect.h };
    case 'w':
      return { x: rect.x, y: midY };
  }
}

function rectHandlePoints(rect: Rect, ids: HandleId[] = BOX_HANDLE_IDS): { id: HandleId; point: Point }[] {
  return ids.map((id) => ({ id, point: rectHandlePoint(rect, id) }));
}

type HandlePoint = { id: AnnotationHandleId; point: Point };

/** 8 handles for rect/ellipse/blur/text; the two endpoints for arrows. */
export function annotationHandlePoints(annotation: Annotation): HandlePoint[] {
  if (annotation.type === 'arrow') {
    return [
      { id: 'start', point: { x: annotation.x1, y: annotation.y1 } },
      { id: 'end', point: { x: annotation.x2, y: annotation.y2 } },
    ];
  }
  return rectHandlePoints(getAnnotationBounds(annotation));
}

export function hitTestHandle(annotation: Annotation, pt: Point, radius: number): AnnotationHandleId | null {
  let best: AnnotationHandleId | null = null;
  let bestDistance = radius;
  for (const { id, point } of annotationHandlePoints(annotation)) {
    const distance = Math.hypot(point.x - pt.x, point.y - pt.y);
    if (distance <= bestDistance) {
      best = id;
      bestDistance = distance;
    }
  }
  return best;
}

/* ------------------------------------------------------------------------------------------------
 * Hit-testing
 * ---------------------------------------------------------------------------------------------- */

function pointInRect(pt: Point, rect: Rect, pad = 0): boolean {
  return pt.x >= rect.x - pad && pt.x <= rect.x + rect.w + pad && pt.y >= rect.y - pad && pt.y <= rect.y + rect.h + pad;
}

function distanceToSegment(pt: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(pt.x - a.x, pt.y - a.y);
  const t = clamp(((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lengthSq, 0, 1);
  return Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
}

function hitTestAnnotation(annotation: Annotation, pt: Point, tolerance: number): boolean {
  switch (annotation.type) {
    case 'rect':
    case 'blur':
      return pointInRect(pt, normalizeRect(annotation), tolerance);
    case 'ellipse': {
      const r = normalizeRect(annotation);
      const rx = r.w / 2 + tolerance;
      const ry = r.h / 2 + tolerance;
      if (rx <= 0 || ry <= 0) return false;
      const nx = (pt.x - (r.x + r.w / 2)) / rx;
      const ny = (pt.y - (r.y + r.h / 2)) / ry;
      return nx * nx + ny * ny <= 1;
    }
    case 'text': {
      const bounds = getAnnotationBounds(annotation);
      return pointInRect(pt, bounds, Math.max(tolerance, annotation.fontSize * 0.12));
    }
    case 'arrow':
      return (
        distanceToSegment(pt, { x: annotation.x1, y: annotation.y1 }, { x: annotation.x2, y: annotation.y2 }) <=
        annotation.strokeWidth / 2 + tolerance
      );
  }
}

/** Topmost annotation under the point (last drawn wins). */
export function hitTestAnnotations(annotations: Annotation[], pt: Point, tolerance: number): Annotation | null {
  for (let i = annotations.length - 1; i >= 0; i -= 1) {
    const annotation = annotations[i]!;
    if (hitTestAnnotation(annotation, pt, tolerance)) return annotation;
  }
  return null;
}

export function pointInCrop(crop: Rect, pt: Point): boolean {
  return pointInRect(pt, crop);
}

export function hitTestCropHandle(crop: Rect, pt: Point, radius: number): HandleId | null {
  let best: HandleId | null = null;
  let bestDistance = radius;
  for (const { id, point } of rectHandlePoints(crop)) {
    const distance = Math.hypot(point.x - pt.x, point.y - pt.y);
    if (distance <= bestDistance) {
      best = id;
      bestDistance = distance;
    }
  }
  return best;
}

/* ------------------------------------------------------------------------------------------------
 * Move / resize math
 * ---------------------------------------------------------------------------------------------- */

export function round(value: number): number {
  return Math.round(value);
}

function clampPoint(pt: Point, imageWidth: number, imageHeight: number): Point {
  return { x: round(clamp(pt.x, 0, imageWidth)), y: round(clamp(pt.y, 0, imageHeight)) };
}

/** Moves an annotation by (dx, dy) while keeping its bounding box inside the image. */
export function translateAnnotation(annotation: Annotation, dx: number, dy: number, imageWidth: number, imageHeight: number): Annotation {
  if (annotation.type === 'arrow') {
    const minDx = -Math.min(annotation.x1, annotation.x2);
    const maxDx = imageWidth - Math.max(annotation.x1, annotation.x2);
    const minDy = -Math.min(annotation.y1, annotation.y2);
    const maxDy = imageHeight - Math.max(annotation.y1, annotation.y2);
    const cdx = round(clamp(dx, minDx, maxDx));
    const cdy = round(clamp(dy, minDy, maxDy));
    return { ...annotation, x1: annotation.x1 + cdx, y1: annotation.y1 + cdy, x2: annotation.x2 + cdx, y2: annotation.y2 + cdy };
  }

  const bounds = getAnnotationBounds(annotation);
  const cdx = round(clamp(dx, -bounds.x, Math.max(-bounds.x, imageWidth - (bounds.x + bounds.w))));
  const cdy = round(clamp(dy, -bounds.y, Math.max(-bounds.y, imageHeight - (bounds.y + bounds.h))));

  if (annotation.type === 'text') {
    return { ...annotation, x: annotation.x + cdx, y: annotation.y + cdy };
  }
  return { ...annotation, x: annotation.x + cdx, y: annotation.y + cdy };
}

/** Scales a text annotation from a handle, keeping the opposite edge anchored. */
function resizeText(annotation: TextAnnotation, handle: HandleId, dx: number, dy: number, imageWidth: number, imageHeight: number): Annotation {
  const metrics = measureText(annotation.text, annotation.fontSize);
  const bounds: Rect = { x: annotation.x, y: annotation.y, w: metrics.width, h: metrics.height };
  const vertical = handle.includes('n') || handle.includes('s');
  let ratio = 1;

  if (vertical) {
    ratio = handle.includes('s') ? (bounds.h + dy) / bounds.h : (bounds.h - dy) / bounds.h;
  } else {
    ratio = handle === 'e' ? (bounds.w + dx) / bounds.w : (bounds.w - dx) / bounds.w;
  }

  const newFontSize = Math.round(clamp(annotation.fontSize * ratio, 8, 400));
  const next = measureText(annotation.text, newFontSize);
  let x = annotation.x;
  let y = annotation.y;

  if (vertical) {
    if (handle.includes('n')) y = bounds.y + bounds.h - next.height;
  } else if (handle === 'w') {
    x = bounds.x + bounds.w - next.width;
  }

  x = Math.round(clamp(x, 0, Math.max(0, imageWidth - next.width)));
  y = Math.round(clamp(y, 0, Math.max(0, imageHeight - next.height)));
  return { ...annotation, x, y, fontSize: newFontSize };
}

/**
 * Resizes an annotation from `handle`. `start`/`current` are pointer positions (original px);
 * deltas are applied to the annotation as it was when the drag began.
 */
export function resizeAnnotation(
  annotation: Annotation,
  handle: AnnotationHandleId,
  start: Point,
  current: Point,
  imageWidth: number,
  imageHeight: number,
): Annotation {
  const dx = current.x - start.x;
  const dy = current.y - start.y;

  if (annotation.type === 'arrow') {
    if (handle === 'start') {
      return {
        ...annotation,
        x1: round(clamp(annotation.x1 + dx, 0, imageWidth)),
        y1: round(clamp(annotation.y1 + dy, 0, imageHeight)),
      };
    }
    if (handle === 'end') {
      return {
        ...annotation,
        x2: round(clamp(annotation.x2 + dx, 0, imageWidth)),
        y2: round(clamp(annotation.y2 + dy, 0, imageHeight)),
      };
    }
    return annotation;
  }

  const boxHandle = handle as HandleId;
  if (annotation.type === 'text') {
    return resizeText(annotation, boxHandle, dx, dy, imageWidth, imageHeight);
  }

  const bounds = normalizeRect(annotation);
  let left = bounds.x;
  let top = bounds.y;
  let right = bounds.x + bounds.w;
  let bottom = bounds.y + bounds.h;
  if (boxHandle.includes('w')) left = clamp(bounds.x + dx, 0, imageWidth);
  if (boxHandle.includes('e')) right = clamp(bounds.x + bounds.w + dx, 0, imageWidth);
  if (boxHandle.includes('n')) top = clamp(bounds.y + dy, 0, imageHeight);
  if (boxHandle.includes('s')) bottom = clamp(bounds.y + bounds.h + dy, 0, imageHeight);

  const rect = normalizeRect({ x: left, y: top, w: right - left, h: bottom - top });
  return { ...annotation, x: round(rect.x), y: round(rect.y), w: round(rect.w), h: round(rect.h) };
}

/** Mean stroke/edge length, used to reject accidental micro-drags. */
export function annotationSpan(annotation: Annotation): number {
  if (annotation.type === 'arrow') return Math.hypot(annotation.x2 - annotation.x1, annotation.y2 - annotation.y1);
  const bounds = getAnnotationBounds(annotation);
  return Math.max(bounds.w, bounds.h);
}

/* ------------------------------------------------------------------------------------------------
 * Defaults & drafts
 * ---------------------------------------------------------------------------------------------- */

export type StyleDefaults = {
  color: string;
  strokeWidth: number;
  fill: string | null;
  fontSize: number;
  blurIntensity: number;
};

export type StyleScale = {
  strokeWidths: number[];
  fontSizes: number[];
  blurLevels: number[];
};

function uniqueSorted(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

function scaleTriple(base: number, min: number, max: number): number[] {
  const b = clamp(Math.round(base), min, max);
  const low = clamp(Math.round(b * 0.55), min, b);
  const high = clamp(Math.round(b * 1.75), b, max);
  return uniqueSorted([low, b, high]);
}

/** Style presets sized relative to the image so annotations look right on 800px and 4K screenshots alike. */
export function createStyleScale(imageWidth: number, imageHeight: number): { scale: StyleScale; defaults: StyleDefaults } {
  const unit = Math.min(imageWidth, imageHeight);
  const strokeWidths = scaleTriple(unit * 0.0055, 2, 40);
  const fontSizes = scaleTriple(unit * 0.032, 14, 160);
  const blurLevels = scaleTriple(unit * 0.0085, 2, 30);
  const middle = (values: number[]) => values[Math.floor((values.length - 1) / 2)] ?? values[0]!;
  return {
    scale: { strokeWidths, fontSizes, blurLevels },
    defaults: {
      color: '#ef4444',
      strokeWidth: middle(strokeWidths),
      fill: null,
      fontSize: middle(fontSizes),
      blurIntensity: middle(blurLevels),
    },
  };
}

export type DraftShapeType = Extract<AnnotationType, 'rect' | 'ellipse' | 'arrow' | 'blur'>;

/** Builds a draft/committed annotation for a drag from `start` to `current`. */
export function buildShapeAnnotation(
  type: DraftShapeType,
  id: string,
  start: Point,
  current: Point,
  defaults: StyleDefaults,
  imageWidth: number,
  imageHeight: number,
): Annotation {
  if (type === 'arrow') {
    const a = clampPoint(start, imageWidth, imageHeight);
    const b = clampPoint(current, imageWidth, imageHeight);
    return { id, type: 'arrow', x1: a.x, y1: a.y, x2: b.x, y2: b.y, color: defaults.color, strokeWidth: defaults.strokeWidth };
  }

  const rect = clampRect({ x: start.x, y: start.y, w: current.x - start.x, h: current.y - start.y }, imageWidth, imageHeight);
  if (type === 'blur') {
    const blur: BlurAnnotation = { id, type: 'blur', ...rect, intensity: defaults.blurIntensity };
    return blur;
  }
  if (type === 'ellipse') {
    const ellipse: EllipseAnnotation = {
      id,
      type: 'ellipse',
      ...rect,
      color: defaults.color,
      strokeWidth: defaults.strokeWidth,
      ...(defaults.fill ? { fill: defaults.fill } : {}),
    };
    return ellipse;
  }
  const box: RectAnnotation = {
    id,
    type: 'rect',
    ...rect,
    color: defaults.color,
    strokeWidth: defaults.strokeWidth,
    ...(defaults.fill ? { fill: defaults.fill } : {}),
  };
  return box;
}

/** Replaces one annotation by id, returning a new array (snapshots stay immutable). */
export function replaceAnnotation(annotations: Annotation[], id: string, next: Annotation): Annotation[] {
  return annotations.map((annotation) => (annotation.id === id ? next : annotation));
}

/** Returns a restyled copy of an annotation (only the fields relevant to its type change). */
export function styleAnnotation(annotation: Annotation, patch: Partial<StyleDefaults>): Annotation {
  switch (annotation.type) {
    case 'rect': {
      const { fill: _previousFill, ...rest } = annotation;
      const fill = patch.fill !== undefined ? patch.fill : annotation.fill;
      return {
        ...rest,
        color: patch.color ?? annotation.color,
        strokeWidth: patch.strokeWidth ?? annotation.strokeWidth,
        ...(fill ? { fill } : {}),
      };
    }
    case 'ellipse': {
      const { fill: _previousFill, ...rest } = annotation;
      const fill = patch.fill !== undefined ? patch.fill : annotation.fill;
      return {
        ...rest,
        color: patch.color ?? annotation.color,
        strokeWidth: patch.strokeWidth ?? annotation.strokeWidth,
        ...(fill ? { fill } : {}),
      };
    }
    case 'arrow':
      return {
        ...annotation,
        color: patch.color ?? annotation.color,
        strokeWidth: patch.strokeWidth ?? annotation.strokeWidth,
      };
    case 'text':
      return {
        ...annotation,
        color: patch.color ?? annotation.color,
        fontSize: patch.fontSize ?? annotation.fontSize,
      };
    case 'blur':
      return { ...annotation, intensity: patch.blurIntensity ?? annotation.intensity };
  }
}

/* ------------------------------------------------------------------------------------------------
 * Crop manipulation
 * ---------------------------------------------------------------------------------------------- */

export function resizeCropRect(rect: Rect, handle: HandleId, dx: number, dy: number, imageWidth: number, imageHeight: number, minSize: number): Rect {
  let left = rect.x;
  let top = rect.y;
  let right = rect.x + rect.w;
  let bottom = rect.y + rect.h;
  if (handle.includes('w')) left = clamp(rect.x + dx, 0, right - minSize);
  if (handle.includes('e')) right = clamp(rect.x + rect.w + dx, left + minSize, imageWidth);
  if (handle.includes('n')) top = clamp(rect.y + dy, 0, bottom - minSize);
  if (handle.includes('s')) bottom = clamp(rect.y + rect.h + dy, top + minSize, imageHeight);
  return { x: round(left), y: round(top), w: round(right - left), h: round(bottom - top) };
}

export function moveCropRect(rect: Rect, dx: number, dy: number, imageWidth: number, imageHeight: number): Rect {
  const x = round(clamp(rect.x + dx, 0, Math.max(0, imageWidth - rect.w)));
  const y = round(clamp(rect.y + dy, 0, Math.max(0, imageHeight - rect.h)));
  return { x, y, w: rect.w, h: rect.h };
}
