/** Drawing new annotations and crops by dragging across the canvas. */
import { useRef } from 'react';
import type { ImageMeta, Point } from '../../types';
import { annotationSpan, buildShapeAnnotation, measureText, type DraftShapeType } from '../../lib/geometry';
import { clamp, clampRect } from '../../lib/render';
import { newAnnotationId } from '../../lib/id';
import type { AnnotationStore } from './useAnnotations';

type Drawing = { tool: DraftShapeType | 'crop'; id: string; pointerId: number; start: Point };

export function useDrawing(store: AnnotationStore, image: ImageMeta, scale: number) {
  const drawing = useRef<Drawing | null>(null);
  const { gesture, defaults } = store;

  return {
    start(tool: Drawing['tool'], pointerId: number, start: Point): void {
      drawing.current = { tool, id: newAnnotationId(), pointerId, start };
      gesture.begin();
    },

    move(pointerId: number, point: Point): void {
      const current = drawing.current;
      if (current?.pointerId !== pointerId) return;
      const { tool, id, start } = current;
      if (tool === 'crop') {
        const crop = clampRect({ ...start, w: point.x - start.x, h: point.y - start.y }, image.width, image.height);
        if (crop.w >= 2 && crop.h >= 2) gesture.preview({ crop });
      } else {
        gesture.previewAnnotation(buildShapeAnnotation(tool, id, start, point, defaults, image.width, image.height));
      }
    },

    /** Keeps the drawing unless it is so small that it was probably an accidental click. */
    end(pointerId: number): void {
      const current = drawing.current;
      if (current?.pointerId !== pointerId) return;
      drawing.current = null;
      const { annotations, crop } = store.snapshot();
      if (current.tool === 'crop') {
        const minimum = minimumCropSize(scale);
        if (crop && crop.w >= minimum && crop.h >= minimum) gesture.commit({ selectedId: null, tool: 'select' });
        else gesture.cancel();
        return;
      }
      const drawn = annotations.find(({ id }) => id === current.id);
      const minimum = current.tool === 'arrow' ? Math.max(8, 10 / scale) : Math.max(6, 8 / scale);
      if (drawn && annotationSpan(drawn) >= minimum) gesture.commit({ selectedId: drawn.id, tool: 'select' });
      else gesture.cancel();
    },

    cancel(): void {
      drawing.current = null;
    },
  };
}

/** In image pixels, for a canvas showing `scale` CSS pixels per image pixel. */
export function minimumCropSize(scale: number): number {
  return Math.max(12, 16 / scale);
}

/** A new label at `point`, moved if needed so that it fits inside the image. */
export function createLabel(point: Point, { defaults }: AnnotationStore, image: ImageMeta) {
  const text = 'Text';
  const size = measureText(text, defaults.fontSize);
  return {
    id: newAnnotationId(),
    type: 'text' as const,
    x: Math.round(clamp(point.x, 0, Math.max(0, image.width - size.width))),
    y: Math.round(clamp(point.y, 0, Math.max(0, image.height - size.height))),
    text,
    fontSize: defaults.fontSize,
    color: defaults.color,
  };
}
