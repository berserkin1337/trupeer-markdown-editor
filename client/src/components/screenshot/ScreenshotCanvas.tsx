/**
 * Konva scene for the screenshot editor. Konva provides dragging, resizing and hit detection.
 *
 * Annotations are painted by `drawAnnotation` from lib/render.ts, not by Konva's own shapes, because
 * the document view and the PDF export use that same code and must look identical.
 */
import { useEffect, useLayoutEffect, useRef, type Ref } from 'react';
// Only the parts in use; the main entry points pull in every Konva shape and filter.
import Konva from 'konva/lib/Core';
import 'konva/lib/shapes/Circle';
import 'konva/lib/shapes/Rect';
import 'konva/lib/shapes/Transformer';
import type { Rect as RectNode } from 'konva/lib/shapes/Rect';
import type { Transformer as KonvaTransformer, Box } from 'konva/lib/shapes/Transformer';
import { Circle, Layer, Rect as KonvaRect, Shape, Stage, Transformer, type KonvaNodeEvents } from 'react-konva/lib/ReactKonvaCore';
import type { Annotation, ArrowAnnotation, Rect } from '../../types';
import { annotationSpan, getAnnotationBounds, moveCropRect, scaleText, translateAnnotation } from '../../lib/geometry';
import { clamp, drawAnnotation, getViewport } from '../../lib/render';
import type { AnnotationStore } from './useAnnotations';
import type { CanvasView } from './useCanvasView';
import { minimumCropSize } from './useDrawing';

const ACCENT = '#2563eb';
const CROP_SCRIM = 'rgba(15, 18, 30, 0.55)';
const CROP_ID = 'crop';
const HANDLE_SIZE = 9;
/** How far from an annotation or a handle a press still counts, in CSS pixels. */
const ANNOTATION_REACH = 9;
const HANDLE_REACH = 12;

// More than 2x costs memory without a visible gain.
Konva.pixelRatio = clamp(window.devicePixelRatio || 1, 1, 2);
Konva.dragButtons = [0];

type Props = {
  stageRef: Ref<Konva.Stage>;
  image: HTMLImageElement;
  imageWidth: number;
  imageHeight: number;
  view: CanvasView;
  store: AnnotationStore;
  /** False while panning or typing, when nothing on the canvas reacts to the pointer. */
  interactive: boolean;
  /** The annotation whose text is being typed; its handles are hidden. */
  editingId: string | null;
  /** A press that did not land on an annotation, a handle or a movable crop area. */
  onBackgroundPress: (event: PointerEvent) => void;
  onEditText: (id: string) => void;
};

export default function ScreenshotCanvas(props: Props) {
  const { stageRef, image, imageWidth, imageHeight, view, store, interactive, editingId, onBackgroundPress, onEditText } = props;
  const { gesture, state, selected } = store;
  const { annotations, crop, tool } = state;
  const selecting = tool === 'select';
  const cropActive = crop !== null && (tool === 'crop' || (selecting && !selected));
  const canDrag = interactive && selecting;

  /** The annotation or crop as it was when the current drag or resize began. */
  const origin = useRef<{ annotation?: Annotation; crop?: Rect }>({});
  const begin = (start: typeof origin.current) => {
    origin.current = start;
    gesture.begin();
  };

  const contentRef = useRef<HTMLElement | null>(null);
  const setCursor = (cursor: string) => {
    if (contentRef.current) contentRef.current.style.cursor = cursor;
  };
  // A node that disappears under the pointer does not report that the pointer left it.
  useEffect(() => setCursor(''), [canDrag, annotations.length]);
  const hover = {
    onMouseEnter: (event: Konva.KonvaEventObject<MouseEvent>) => {
      contentRef.current = event.target.getStage()?.content ?? null;
      setCursor('move');
    },
    onMouseLeave: () => setCursor(''),
  };

  function dragAnnotation(node: Konva.Node): void {
    const start = origin.current.annotation;
    if (!start || !gesture.isActive()) return;
    const from = positionOf(start);
    const moved = translateAnnotation(start, node.x() - from.x, node.y() - from.y, imageWidth, imageHeight);
    node.position(positionOf(moved));
    gesture.previewAnnotation(moved);
  }

  function dragCrop(node: Konva.Node): void {
    const start = origin.current.crop;
    if (!start || !gesture.isActive()) return;
    const moved = moveCropRect(start, node.x() - start.x, node.y() - start.y, imageWidth, imageHeight);
    node.position(moved);
    gesture.preview({ crop: moved });
  }

  function resizeAnnotation(node: Konva.Node, anchor: string): void {
    const start = origin.current.annotation;
    if (!start || start.type === 'arrow' || !gesture.isActive()) return;
    const resized = start.type === 'text'
      ? scaleText(start, (node.width() * node.scaleX()) / getAnnotationBounds(start).w, getAnnotationBounds(start), {
        left: anchor.includes('left'),
        top: anchor.includes('top'),
      })
      : { ...start, ...takeResizedRect(node) };
    settle(node, getAnnotationBounds(resized));
    gesture.previewAnnotation(resized);
  }

  function resizeCrop(node: Konva.Node): void {
    if (!gesture.isActive()) return;
    const resized = takeResizedRect(node);
    settle(node, resized);
    gesture.preview({ crop: resized });
  }

  const bounds = { view, imageWidth, imageHeight };
  const resizable = interactive && selecting && selected && selected.type !== 'arrow' && selected.id !== editingId ? selected : null;

  return (
    <Stage
      ref={stageRef}
      width={view.cssWidth}
      height={view.cssHeight}
      x={-view.offsetX}
      y={-view.offsetY}
      scaleX={view.scale}
      scaleY={view.scale}
      onPointerDown={(event) => {
        if (event.target === event.target.getStage()) onBackgroundPress(event.evt);
      }}
    >
      <Layer>
        <Shape
          listening={false}
          sceneFunc={({ _context: ctx }) => {
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(image, 0, 0, imageWidth, imageHeight);
          }}
        />
        {cropActive && (
          <KonvaRect
            id={CROP_ID}
            x={crop.x}
            y={crop.y}
            width={crop.w}
            height={crop.h}
            listening={canDrag}
            draggable={canDrag}
            {...hover}
            onDragStart={() => begin({ crop })}
            onDragMove={(event) => dragCrop(event.target)}
            onDragEnd={() => gesture.commit()}
          />
        )}
        {annotations.map((annotation) => (
          <Shape
            key={annotation.id}
            id={annotation.id}
            {...positionOf(annotation)}
            width={getAnnotationBounds(annotation).w}
            height={getAnnotationBounds(annotation).h}
            listening={canDrag}
            draggable={canDrag}
            sceneFunc={({ _context: ctx }) => {
              const { x, y } = positionOf(annotation);
              ctx.translate(-x, -y);
              drawAnnotation(ctx, image, imageWidth, imageHeight, annotation);
            }}
            hitFunc={(ctx, shape) => {
              const { x, y } = positionOf(annotation);
              ctx.translate(-x, -y);
              traceHitArea(ctx, annotation, ANNOTATION_REACH / view.scale);
              ctx.fillShape(shape);
            }}
            {...hover}
            onPointerDown={(event) => {
              if (event.evt.button === 0) store.select(annotation.id);
            }}
            onDragStart={() => begin({ annotation })}
            onDragMove={(event) => dragAnnotation(event.target)}
            onDragEnd={() => gesture.commit()}
            onDblClick={() => onEditText(annotation.id)}
            onDblTap={() => onEditText(annotation.id)}
          />
        ))}
        {crop && (
          <Shape
            listening={false}
            sceneFunc={({ _context: ctx }) => {
              const visible = getViewport(crop, imageWidth, imageHeight);
              ctx.fillStyle = CROP_SCRIM;
              ctx.beginPath();
              ctx.rect(0, 0, imageWidth, imageHeight);
              ctx.rect(visible.x, visible.y, visible.w, visible.h);
              ctx.fill('evenodd');
            }}
          />
        )}
      </Layer>

      <Layer listening={interactive}>
        {cropActive && (
          <ResizeFrame
            nodeId={CROP_ID}
            size={crop}
            minSize={minimumCropSize(view.scale)}
            {...bounds}
            onStart={() => begin({ crop })}
            onResize={resizeCrop}
            onEnd={() => gesture.commit()}
          />
        )}
        {resizable && (
          <ResizeFrame
            key={resizable.id}
            nodeId={resizable.id}
            size={getAnnotationBounds(resizable)}
            minSize={Math.max(4, 5 / view.scale)}
            proportional={resizable.type === 'text'}
            {...bounds}
            onStart={() => begin({ annotation: resizable })}
            onResize={resizeAnnotation}
            onEnd={() => gesture.commit()}
            onDoubleClick={() => onEditText(resizable.id)}
          />
        )}
        {selecting && selected?.type === 'arrow' && (
          <ArrowEnds
            arrow={selected}
            {...bounds}
            hover={hover}
            onStart={() => begin({ annotation: selected })}
            onMove={(arrow) => gesture.previewAnnotation(arrow)}
            onEnd={() => gesture.commit()}
          />
        )}
      </Layer>
    </Stage>
  );
}

type Bounds = { view: CanvasView; imageWidth: number; imageHeight: number };

type ResizeFrameProps = Bounds & {
  /** The id of the node being resized. */
  nodeId: string;
  /** The current and smallest size, in image pixels. */
  size: { w: number; h: number };
  minSize: number;
  proportional?: boolean;
  onStart: () => void;
  onResize: (node: Konva.Node, anchor: string) => void;
  onEnd: () => void;
  /** A double click on a handle, which can cover part of a small shape. */
  onDoubleClick?: () => void;
};

/** Konva's resize handles, kept inside the image and above a minimum size. */
function ResizeFrame({ nodeId, size, minSize, proportional = false, view, imageWidth, imageHeight, onStart, onResize, onEnd, onDoubleClick }: ResizeFrameProps) {
  const ref = useRef<KonvaTransformer>(null);
  useLayoutEffect(() => {
    const node = ref.current?.getStage()?.findOne((candidate: Konva.Node) => candidate.id() === nodeId);
    ref.current?.nodes(node ? [node] : []);
  }, [nodeId]);

  /** On small shapes the handles leave the middle free, so that the shape can still be moved. */
  function limitReach(anchor: RectNode): void {
    const inX = Math.min(HANDLE_REACH, (size.w * view.scale) / 4);
    const inY = Math.min(HANDLE_REACH, (size.h * view.scale) / 4);
    // Anchors are named after their position, such as "top-left" or "middle-right".
    const reach = (side: string, inward: number) => (anchor.name().includes(side) ? HANDLE_REACH : inward);
    const left = reach('left', inX);
    const right = reach('right', inX);
    const up = reach('top', inY);
    const down = reach('bottom', inY);
    anchor.hitFunc((ctx, shape) => {
      ctx.beginPath();
      ctx.rect(HANDLE_SIZE / 2 - left, HANDLE_SIZE / 2 - up, left + right, up + down);
      ctx.fillShape(shape);
    });
  }

  // Konva passes boxes in CSS pixels relative to the canvas.
  function limit(previous: Box, next: Box): Box {
    const left = Math.max(next.x, -view.offsetX);
    const top = Math.max(next.y, -view.offsetY);
    const right = Math.min(next.x + next.width, imageWidth * view.scale - view.offsetX);
    const bottom = Math.min(next.y + next.height, imageHeight * view.scale - view.offsetY);
    const limited = { ...next, x: left, y: top, width: right - left, height: bottom - top };
    const clipped = limited.width < next.width - 0.5 || limited.height < next.height - 0.5;
    const tooSmall = limited.width < minSize * view.scale || limited.height < minSize * view.scale;
    return tooSmall || (proportional && clipped) ? previous : limited;
  }

  return (
    <Transformer
      ref={ref}
      rotateEnabled={false}
      flipEnabled={false}
      ignoreStroke
      keepRatio={proportional}
      {...(proportional ? { enabledAnchors: ['top-left', 'top-right', 'bottom-left', 'bottom-right'] } : {})}
      boundBoxFunc={limit}
      anchorStyleFunc={limitReach}
      borderStroke={ACCENT}
      borderStrokeWidth={1.5}
      anchorSize={HANDLE_SIZE}
      anchorCornerRadius={2}
      anchorStroke={ACCENT}
      anchorStrokeWidth={1.6}
      onTransformStart={onStart}
      onTransform={() => {
        const node = ref.current?.nodes()[0];
        if (node) onResize(node, ref.current?.getActiveAnchor() ?? '');
      }}
      onTransformEnd={onEnd}
      onDblClick={onDoubleClick}
      onDblTap={onDoubleClick}
    />
  );
}

type ArrowEndsProps = Bounds & {
  arrow: ArrowAnnotation;
  hover: Pick<KonvaNodeEvents, 'onMouseEnter' | 'onMouseLeave'>;
  onStart: () => void;
  onMove: (arrow: ArrowAnnotation) => void;
  onEnd: () => void;
};

function ArrowEnds({ arrow, hover, view, imageWidth, imageHeight, onStart, onMove, onEnd }: ArrowEndsProps) {
  const latest = useRef(arrow);
  latest.current = arrow;
  const minimum = Math.max(6, 8 / view.scale);
  const ends = [
    { key: 'start', x: arrow.x1, y: arrow.y1, moveTo: (x: number, y: number) => ({ ...latest.current, x1: x, y1: y }) },
    { key: 'end', x: arrow.x2, y: arrow.y2, moveTo: (x: number, y: number) => ({ ...latest.current, x2: x, y2: y }) },
  ];
  return ends.map(({ key, x, y, moveTo }) => (
    <Circle
      key={key}
      x={x}
      y={y}
      // The stage is scaled; handles are not.
      scaleX={1 / view.scale}
      scaleY={1 / view.scale}
      radius={HANDLE_SIZE / 2 + 0.5}
      fill="#ffffff"
      stroke={ACCENT}
      strokeWidth={1.6}
      hitFunc={(ctx, shape) => {
        ctx.beginPath();
        ctx.arc(0, 0, Math.min(HANDLE_REACH, (annotationSpan(arrow) * view.scale) / 2), 0, Math.PI * 2);
        ctx.fillShape(shape);
      }}
      {...hover}
      draggable
      onDragStart={onStart}
      onDragMove={({ target }) => {
        const next = moveTo(Math.round(clamp(target.x(), 0, imageWidth)), Math.round(clamp(target.y(), 0, imageHeight)));
        if (annotationSpan(next) >= minimum) onMove(next);
      }}
      onDragEnd={onEnd}
    />
  ));
}

/** Where an annotation's node sits; everything it draws is relative to this point. */
function positionOf(annotation: Annotation): { x: number; y: number } {
  return annotation.type === 'arrow' ? { x: annotation.x1, y: annotation.y1 } : { x: annotation.x, y: annotation.y };
}

/** Konva resizes by scaling. Reads the result as a rectangle of whole pixels. */
function takeResizedRect(node: Konva.Node): Rect {
  const x = Math.round(node.x());
  const y = Math.round(node.y());
  const right = Math.round(node.x() + node.width() * node.scaleX());
  const bottom = Math.round(node.y() + node.height() * node.scaleY());
  return { x, y, w: right - x, h: bottom - y };
}

/** Turns the scale left by a resize into a real size, so that strokes are not stretched. */
function settle(node: Konva.Node, { x, y, w, h }: Rect): void {
  node.setAttrs({ x, y, width: w, height: h, scaleX: 1, scaleY: 1 });
}

/** Traces the pressable area of an annotation, `reach` image pixels larger than what is drawn. */
function traceHitArea(ctx: Konva.Context, annotation: Annotation, reach: number): void {
  const bounds = getAnnotationBounds(annotation);
  ctx.beginPath();
  switch (annotation.type) {
    case 'ellipse':
      ctx.ellipse(bounds.x + bounds.w / 2, bounds.y + bounds.h / 2, bounds.w / 2 + reach, bounds.h / 2 + reach, 0, 0, Math.PI * 2);
      break;
    case 'arrow': {
      // A capsule around the line.
      const angle = Math.atan2(annotation.y2 - annotation.y1, annotation.x2 - annotation.x1);
      const radius = annotation.strokeWidth / 2 + reach;
      ctx.arc(annotation.x1, annotation.y1, radius, angle + Math.PI / 2, angle - Math.PI / 2);
      ctx.arc(annotation.x2, annotation.y2, radius, angle - Math.PI / 2, angle + Math.PI / 2);
      break;
    }
    default: {
      const pad = annotation.type === 'text' ? Math.max(reach, annotation.fontSize * 0.12) : reach;
      ctx.rect(bounds.x - pad, bounds.y - pad, bounds.w + pad * 2, bounds.h + pad * 2);
    }
  }
  ctx.closePath();
}
