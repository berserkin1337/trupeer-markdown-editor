/** Zoom, pan and the size of the visible canvas. */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type WheelEvent } from 'react';
import type { Point } from '../../types';
import { clamp } from '../../lib/render';

const PAD_X = 64;
const PAD_TOP = 28;
const PAD_BOTTOM = 56;
const MAX_ZOOM = 2.5;
const ZOOM_STEP = 1.5;

/** The canvas is at most as large as the stage; the offset is the scroll position inside the image. */
export type CanvasView = {
  cssWidth: number;
  cssHeight: number;
  /** CSS pixels per image pixel. */
  scale: number;
  offsetX: number;
  offsetY: number;
};

type Size = { width: number; height: number };
type PointerPosition = { pointerId: number; clientX: number; clientY: number };

/** `isLocked` is true while something is being dragged or typed, when the view must not move. */
export function useCanvasView({ width, height }: Size, isLocked: () => boolean) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState<Size>({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | null>(null);
  const [center, setCenter] = useState<Point>({ x: width / 2, y: height / 2 });
  const [panMode, setPanMode] = useState(false);
  const panDrag = useRef<{ pointerId: number; start: Point; center: Point } | null>(null);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => setStageSize({ width: stage.clientWidth, height: stage.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  const availWidth = Math.max(40, stageSize.width - PAD_X);
  const availHeight = Math.max(40, stageSize.height - PAD_TOP - PAD_BOTTOM);
  const fitScale = Math.min(availWidth / width, availHeight / height, MAX_ZOOM);
  const scale = Math.max(zoom ?? fitScale, fitScale);
  const measured = stageSize.width >= 10 && stageSize.height >= 10;
  const view = useMemo<CanvasView | null>(() => {
    if (!measured) return null;
    const cssWidth = Math.max(1, Math.floor(Math.min(availWidth, width * scale)));
    const cssHeight = Math.max(1, Math.floor(Math.min(availHeight, height * scale)));
    return {
      cssWidth,
      cssHeight,
      scale,
      offsetX: clamp(Math.round(center.x * scale - cssWidth / 2), 0, Math.max(0, width * scale - cssWidth)),
      offsetY: clamp(Math.round(center.y * scale - cssHeight / 2), 0, Math.max(0, height * scale - cssHeight)),
    };
  }, [measured, width, height, availWidth, availHeight, scale, center]);

  const canPan = scale > fitScale;
  const panning = panMode && canPan;

  /** Keeps the visible area inside the image. */
  function limit(point: Point): Point {
    if (!view) return point;
    const marginX = Math.min(width / 2, view.cssWidth / (scale * 2));
    const marginY = Math.min(height / 2, view.cssHeight / (scale * 2));
    return { x: clamp(point.x, marginX, width - marginX), y: clamp(point.y, marginY, height - marginY) };
  }

  function panBy(dx: number, dy: number): void {
    if (!canPan || panDrag.current || isLocked()) return;
    setCenter((previous) => {
      const from = limit(previous);
      return limit({ x: from.x + dx / scale, y: from.y + dy / scale });
    });
  }

  function stopPanning(): void {
    panDrag.current = null;
    setPanMode(false);
  }

  function fit(): void {
    if (panDrag.current || isLocked()) return;
    setZoom(null);
    setCenter({ x: width / 2, y: height / 2 });
    setPanMode(false);
  }

  function zoomBy(factor: number): void {
    if (panDrag.current || isLocked()) return;
    const next = clamp(scale * factor, fitScale, MAX_ZOOM);
    if (next === fitScale) fit();
    else setZoom(next);
  }

  return {
    view,
    stageRef,
    canPan,
    canZoomIn: scale < MAX_ZOOM,
    panning,
    togglePanning: () => setPanMode(!panMode),
    stopPanning,
    fit,
    zoomIn: () => zoomBy(ZOOM_STEP),
    zoomOut: () => zoomBy(1 / ZOOM_STEP),

    /** Scrolls to a point in the image when it is out of sight. */
    reveal({ x, y }: Point): void {
      if (!view) return;
      const left = x * scale - view.offsetX;
      const top = y * scale - view.offsetY;
      if (left < 0 || left >= view.cssWidth || top < 0 || top >= view.cssHeight) setCenter(limit({ x, y }));
    },

    startPan(event: PointerPosition): void {
      if (!view) return;
      panDrag.current = {
        pointerId: event.pointerId,
        start: { x: event.clientX, y: event.clientY },
        center: { x: (view.offsetX + view.cssWidth / 2) / scale, y: (view.offsetY + view.cssHeight / 2) / scale },
      };
    },
    movePan(event: PointerPosition): void {
      const drag = panDrag.current;
      if (drag?.pointerId !== event.pointerId) return;
      setCenter(limit({
        x: drag.center.x - (event.clientX - drag.start.x) / scale,
        y: drag.center.y - (event.clientY - drag.start.y) / scale,
      }));
    },
    endPan(event: PointerPosition): void {
      if (panDrag.current?.pointerId === event.pointerId) panDrag.current = null;
    },

    handleWheel(event: WheelEvent): void {
      if (event.ctrlKey || event.metaKey) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (view?.cssHeight ?? 1) : 1;
      const horizontal = event.shiftKey && event.deltaX === 0;
      panBy((horizontal ? event.deltaY : event.deltaX) * unit, horizontal ? 0 : event.deltaY * unit);
    },
    handleArrowKeys(event: KeyboardEvent): void {
      if (event.target !== event.currentTarget || !canPan || event.metaKey || event.ctrlKey || event.altKey) return;
      const step = event.shiftKey ? 240 : 56;
      const x = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
      const y = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
      if (!x && !y) return;
      event.preventDefault();
      panBy(x, y);
    },
  };
}
