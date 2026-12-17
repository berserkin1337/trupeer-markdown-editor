/**
 * Pure geometry helpers for the screenshot editor: measurement, move/resize math and
 * default style scales. Everything works in original-image pixel coordinates.
 */
import type { Annotation, AnnotationType, BlurAnnotation, EllipseAnnotation, Point, Rect, RectAnnotation, TextAnnotation } from '../types';
import { LINE_HEIGHT, annotationFont, clamp, clampRect, normalizeRect } from './render.ts';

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
 * Move / resize math
 * ---------------------------------------------------------------------------------------------- */

function round(value: number): number {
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

/** Which sides of a box follow the pointer during a resize; the others stay where they were. */
export type MovingSides = { left: boolean; top: boolean };

/** Scales a label by its font size, keeping the corner opposite the dragged one in place. */
export function scaleText(annotation: TextAnnotation, ratio: number, start: Rect, moving: MovingSides): TextAnnotation {
  const fontSize = round(clamp(annotation.fontSize * ratio, 8, 400));
  const size = measureText(annotation.text, fontSize);
  return {
    ...annotation,
    fontSize,
    x: round(moving.left ? start.x + start.w - size.width : start.x),
    y: round(moving.top ? start.y + start.h - size.height : start.y),
  };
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

export function moveCropRect(rect: Rect, dx: number, dy: number, imageWidth: number, imageHeight: number): Rect {
  const x = round(clamp(rect.x + dx, 0, Math.max(0, imageWidth - rect.w)));
  const y = round(clamp(rect.y + dy, 0, Math.max(0, imageHeight - rect.h)));
  return { x, y, w: rect.w, h: rect.h };
}
