import {
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  Check,
  Circle,
  Crop as CropIcon,
  EyeOff,
  Hand,
  ImageOff,
  Loader2,
  Minus,
  MousePointer2,
  Pencil,
  Plus,
  Redo2,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Trash2,
  Type,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import * as api from '../api';
import { useModalFocus } from '../lib/useModalFocus';
import { errorMessage, type Annotation, type ArrowAnnotation, type ImageMeta, type Point, type Rect, type TextAnnotation } from '../types';
import {
  annotationHandlePoints,
  annotationSpan,
  buildShapeAnnotation,
  createStyleScale,
  getAnnotationBounds,
  hitTestAnnotations,
  hitTestCropHandle,
  hitTestHandle,
  measureText,
  moveCropRect,
  pointInCrop,
  rectHandlePoint,
  replaceAnnotation,
  resizeAnnotation,
  resizeCropRect,
  round,
  styleAnnotation,
  translateAnnotation,
  BOX_HANDLE_IDS,
  type AnnotationHandleId,
  type DraftShapeType,
  type HandleId,
  type StyleDefaults,
} from '../lib/geometry';
import { FONT_FAMILY, LINE_HEIGHT, clamp, clampRect, drawScene } from '../lib/render';
import { createEditorState, editorReducer, snapshotOf, type Snapshot, type Tool } from '../lib/editorState';
import { modShortcut } from '../lib/platform';
import { newAnnotationId } from '../lib/id';
import { toast } from '../lib/toast';
import ConfirmDialog from './ConfirmDialog';

const ACCENT = '#4f46e5';
const HANDLE_SIZE = 9;
const PAD_X = 64;
const PAD_TOP = 28;
const PAD_BOTTOM = 56;
const MAX_ZOOM = 2.5;

const COLORS: { value: string; name: string }[] = [
  { value: '#ef4444', name: 'Red' },
  { value: '#f97316', name: 'Orange' },
  { value: '#eab308', name: 'Yellow' },
  { value: '#22c55e', name: 'Green' },
  { value: '#3b82f6', name: 'Blue' },
  { value: '#8b5cf6', name: 'Violet' },
  { value: '#111827', name: 'Charcoal' },
  { value: '#ffffff', name: 'White' },
];

const TOOL_DEFS: { id: Tool; label: string; shortcut: string; icon: LucideIcon }[] = [
  { id: 'select', label: 'Select & move', shortcut: 'v', icon: MousePointer2 },
  { id: 'rect', label: 'Rectangle', shortcut: 'r', icon: Square },
  { id: 'ellipse', label: 'Ellipse', shortcut: 'o', icon: Circle },
  { id: 'arrow', label: 'Arrow', shortcut: 'a', icon: ArrowUpRight },
  { id: 'text', label: 'Text', shortcut: 't', icon: Type },
  { id: 'blur', label: 'Blur / redact', shortcut: 'b', icon: EyeOff },
  { id: 'crop', label: 'Crop', shortcut: 'c', icon: CropIcon },
];

const TOOL_LABELS: Record<Tool, string> = {
  select: 'Select',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  arrow: 'Arrow',
  text: 'Text',
  blur: 'Blur / redact',
  crop: 'Crop',
};

const ANNOTATION_LABELS: Record<Annotation['type'], string> = {
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  arrow: 'Arrow',
  text: 'Text',
  blur: 'Blur / redact',
};

const TOOL_HINTS: Record<Tool, string> = {
  select: '',
  rect: 'Drag on the screenshot to draw a rectangle',
  ellipse: 'Drag on the screenshot to draw an ellipse',
  arrow: 'Drag from the tail to the tip to draw an arrow',
  text: 'Click anywhere to place a text label',
  blur: 'Drag over sensitive information to pixelate it',
  crop: 'Drag a rectangle to crop — drag its handles to fine-tune',
};

const TOOL_SHORTCUTS: Record<string, Tool> = {
  v: 'select',
  r: 'rect',
  o: 'ellipse',
  a: 'arrow',
  t: 'text',
  b: 'blur',
  c: 'crop',
};

const STROKE_LABELS = ['Thin', 'Medium', 'Thick', 'Heavier'];
const FONT_LABELS = ['Small', 'Medium', 'Large', 'Huge'];
const BLUR_LABELS = ['Light', 'Medium', 'Strong', 'Maximum'];

type Drag =
  | { kind: 'create'; tool: DraftShapeType; id: string; start: Point; baseline: Snapshot; pointerId: number }
  | { kind: 'crop-create'; start: Point; baseline: Snapshot; pointerId: number }
  | { kind: 'crop-resize'; handle: HandleId; start: Point; startRect: Rect; baseline: Snapshot; pointerId: number }
  | { kind: 'crop-move'; start: Point; startRect: Rect; baseline: Snapshot; pointerId: number }
  | { kind: 'move'; id: string; orig: Annotation; start: Point; baseline: Snapshot; pointerId: number; moved: boolean }
  | { kind: 'resize'; id: string; handle: HandleId; orig: Annotation; start: Point; baseline: Snapshot; pointerId: number }
  | { kind: 'arrow-endpoint'; id: string; end: 'start' | 'end'; orig: ArrowAnnotation; start: Point; baseline: Snapshot; pointerId: number };

type TextEdit = {
  id: string;
  isNew: boolean;
  originalText: string;
  baseline: Snapshot;
};

type CanvasView = {
  cssWidth: number;
  cssHeight: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  dpr: number;
  backingWidth: number;
  backingHeight: number;
};

type Props = {
  meta: ImageMeta;
  onClose: () => void;
  onSaved: (meta: ImageMeta) => void;
};

function cursorForHandle(handle: AnnotationHandleId): string {
  switch (handle) {
    case 'n':
    case 's':
      return 'ns-resize';
    case 'e':
    case 'w':
      return 'ew-resize';
    case 'nw':
    case 'se':
      return 'nwse-resize';
    case 'ne':
    case 'sw':
      return 'nesw-resize';
    default:
      return 'move';
  }
}

function withCurrent(values: number[], current: number): number[] {
  return values.includes(current) ? values : [...values, current].sort((a, b) => a - b);
}

function presetOptions(values: number[], current: number | undefined, labels: string[]): { value: number; label: string }[] {
  const all = current !== undefined ? withCurrent(values, current) : values;
  return all.map((value, index) => ({ value, label: labels[index] ?? `${value}` }));
}

/** Pure result of a drag at pointer position `pt` (working state, not yet committed to history). */
function computeDragWorking(
  drag: Drag,
  pt: Point,
  imageWidth: number,
  imageHeight: number,
  defaults: StyleDefaults,
  pxPerCss: number,
): Snapshot {
  const dx = pt.x - drag.start.x;
  const dy = pt.y - drag.start.y;
  switch (drag.kind) {
    case 'create': {
      const draft = buildShapeAnnotation(drag.tool, drag.id, drag.start, pt, defaults, imageWidth, imageHeight);
      return { annotations: [...drag.baseline.annotations, draft], crop: drag.baseline.crop };
    }
    case 'crop-create': {
      const rect = clampRect({ x: drag.start.x, y: drag.start.y, w: dx, h: dy }, imageWidth, imageHeight);
      return { annotations: drag.baseline.annotations, crop: rect.w >= 2 && rect.h >= 2 ? rect : drag.baseline.crop };
    }
    case 'crop-resize':
      return {
        annotations: drag.baseline.annotations,
        crop: resizeCropRect(drag.startRect, drag.handle, dx, dy, imageWidth, imageHeight, Math.max(12, 16 * pxPerCss)),
      };
    case 'crop-move':
      return { annotations: drag.baseline.annotations, crop: moveCropRect(drag.startRect, dx, dy, imageWidth, imageHeight) };
    case 'move':
      return {
        annotations: replaceAnnotation(drag.baseline.annotations, drag.id, translateAnnotation(drag.orig, dx, dy, imageWidth, imageHeight)),
        crop: drag.baseline.crop,
      };
    case 'resize':
      return {
        annotations: replaceAnnotation(
          drag.baseline.annotations,
          drag.id,
          resizeAnnotation(drag.orig, drag.handle, drag.start, pt, imageWidth, imageHeight),
        ),
        crop: drag.baseline.crop,
      };
    case 'arrow-endpoint':
      return {
        annotations: replaceAnnotation(
          drag.baseline.annotations,
          drag.id,
          resizeAnnotation(drag.orig, drag.end, drag.start, pt, imageWidth, imageHeight),
        ),
        crop: drag.baseline.crop,
      };
  }
}

export default function ScreenshotEditor({ meta, onClose, onSaved }: Props) {
  const initialSnapshot = useMemo<Snapshot>(() => ({ annotations: meta.annotations, crop: meta.crop }), [meta]);
  const { scale, defaults: initialDefaults } = useMemo(() => createStyleScale(meta.width, meta.height), [meta.width, meta.height]);

  const [state, dispatch] = useReducer(editorReducer, initialSnapshot, createEditorState);
  const [defaults, setDefaults] = useState<StyleDefaults>(initialDefaults);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [textEdit, setTextEdit] = useState<TextEdit | null>(null);
  const [cursor, setCursor] = useState('default');
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [zoom, setZoom] = useState<number | null>(null);
  const [viewCenter, setViewCenter] = useState<Point>({ x: meta.width / 2, y: meta.height / 2 });
  const [panMode, setPanMode] = useState(false);

  const stateRef = useRef(state);
  stateRef.current = state;
  const textEditRef = useRef<TextEdit | null>(textEdit);
  textEditRef.current = textEdit;
  const defaultsRef = useRef(defaults);
  defaultsRef.current = defaults;
  const dragRef = useRef<Drag | null>(null);
  const panDragRef = useRef<{ pointerId: number; start: Point; center: Point } | null>(null);
  const savingRef = useRef(false);

  const shellRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const sceneCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  useModalFocus(modalRef);

  const dirty = useMemo(
    () => JSON.stringify(snapshotOf(state)) !== JSON.stringify(initialSnapshot),
    [state.annotations, state.crop, initialSnapshot],
  );
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  /* -------------------------------------------------------------------------------------------- *
   * Mount lifecycle: lock scroll, load original image, measure the stage
   * ------------------------------------------------------------------------------------------ */

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.body.classList.add('modal-open');
    return () => {
      document.body.style.overflow = previousOverflow;
      document.body.classList.remove('modal-open');
    };
  }, []);

  useEffect(() => {
    const url = meta.url || api.getImageFileUrl(meta.id);
    if (!url) {
      setImageError('This screenshot is no longer available.');
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (!cancelled) setImage(img);
    };
    img.onerror = () => {
      if (!cancelled) setImageError('The screenshot could not be loaded. Try closing and reopening the editor.');
    };
    img.src = url;
    return () => {
      cancelled = true;
    };
  }, [meta]);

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
  const fitScale = Math.min(availWidth / meta.width, availHeight / meta.height, MAX_ZOOM);
  const viewScale = Math.max(zoom ?? fitScale, fitScale);
  const view = useMemo<CanvasView | null>(() => {
    if (!image || stageSize.width < 10 || stageSize.height < 10) return null;
    // Keep the canvases at viewport size, even when inspecting a large screenshot at full resolution.
    const cssWidth = Math.max(1, Math.floor(Math.min(availWidth, meta.width * viewScale)));
    const cssHeight = Math.max(1, Math.floor(Math.min(availHeight, meta.height * viewScale)));
    const dpr = clamp(window.devicePixelRatio || 1, 1, 2);
    return {
      cssWidth,
      cssHeight,
      scale: viewScale,
      offsetX: clamp(Math.round(viewCenter.x * viewScale - cssWidth / 2), 0, Math.max(0, meta.width * viewScale - cssWidth)),
      offsetY: clamp(Math.round(viewCenter.y * viewScale - cssHeight / 2), 0, Math.max(0, meta.height * viewScale - cssHeight)),
      dpr,
      backingWidth: Math.max(1, Math.round(cssWidth * dpr)),
      backingHeight: Math.max(1, Math.round(cssHeight * dpr)),
    };
  }, [image, meta.width, meta.height, stageSize.width, stageSize.height, availWidth, availHeight, viewScale, viewCenter]);

  const canPan = viewScale > fitScale;
  const pxPerCss = () => 1 / viewScale;

  function fitImage(): void {
    if (dragRef.current || panDragRef.current) return;
    setZoom(null);
    setViewCenter({ x: meta.width / 2, y: meta.height / 2 });
    setPanMode(false);
  }

  function changeZoom(multiplier: number): void {
    if (dragRef.current || panDragRef.current) return;
    const next = clamp(viewScale * multiplier, fitScale, MAX_ZOOM);
    if (next === fitScale) fitImage();
    else setZoom(next);
  }

  function limitViewCenter(center: Point, current: CanvasView): Point {
    const marginX = Math.min(meta.width / 2, current.cssWidth / (current.scale * 2));
    const marginY = Math.min(meta.height / 2, current.cssHeight / (current.scale * 2));
    return { x: clamp(center.x, marginX, meta.width - marginX), y: clamp(center.y, marginY, meta.height - marginY) };
  }

  function panBy(dx: number, dy: number): void {
    if (!view || !canPan || dragRef.current || panDragRef.current || textEditRef.current) return;
    setViewCenter((previous) => {
      const center = limitViewCenter(previous, view);
      return limitViewCenter({ x: center.x + dx / view.scale, y: center.y + dy / view.scale }, view);
    });
  }

  function handleWheel(event: ReactWheelEvent<HTMLDivElement>): void {
    if (event.ctrlKey || event.metaKey) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (view?.cssHeight ?? 1) : 1;
    const horizontal = event.shiftKey && event.deltaX === 0;
    panBy((horizontal ? event.deltaY : event.deltaX) * unit, horizontal ? 0 : event.deltaY * unit);
  }

  /* -------------------------------------------------------------------------------------------- *
   * Canvas rendering: scene (shared renderer) + overlay (selection / crop handles)
   * ------------------------------------------------------------------------------------------ */

  useEffect(() => {
    const canvas = sceneCanvasRef.current;
    if (!canvas || !image || !view) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const unit = view.scale * view.dpr;
    ctx.setTransform(unit, 0, 0, unit, -view.offsetX * view.dpr, -view.offsetY * view.dpr);
    drawScene(ctx, image, meta.width, meta.height, state.annotations, state.crop, { showFull: true });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }, [image, view, meta.width, meta.height, state.annotations, state.crop]);

  useEffect(() => {
    const canvas = overlayCanvasRef.current;
    if (!canvas || !view) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(view.dpr, 0, 0, view.dpr, -view.offsetX * view.dpr, -view.offsetY * view.dpr);

    const magnification = view.scale;
    const toCss = (point: Point): Point => ({ x: point.x * magnification, y: point.y * magnification });

    const drawHandle = (point: Point, shape: 'square' | 'circle' = 'square') => {
      const { x, y } = toCss(point);
      ctx.save();
      ctx.shadowColor = 'rgba(15, 23, 42, 0.35)';
      ctx.shadowBlur = 3;
      ctx.shadowOffsetY = 1;
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 1.6;
      if (shape === 'circle') {
        ctx.beginPath();
        ctx.arc(x, y, HANDLE_SIZE / 2 + 0.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.roundRect(x - HANDLE_SIZE / 2, y - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE, 2);
        ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.stroke();
      }
      ctx.restore();
    };

    const { crop, tool, selectedId, annotations } = state;
    const selected = selectedId ? annotations.find((annotation) => annotation.id === selectedId) ?? null : null;

    // Crop frame + 8 handles (crop tool, or select tool with nothing selected).
    if (crop && (tool === 'crop' || (tool === 'select' && !selectedId))) {
      const origin = toCss({ x: crop.x, y: crop.y });
      const width = crop.w * magnification;
      const height = crop.h * magnification;
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = 3;
      ctx.strokeRect(origin.x, origin.y, width, height);
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(origin.x, origin.y, width, height);
      ctx.restore();
      for (const id of BOX_HANDLE_IDS) drawHandle(rectHandlePoint(crop, id));
    }

    // Selection outline + handles.
    if (selected && tool === 'select' && textEdit?.id !== selected.id) {
      if (selected.type === 'arrow') {
        drawHandle({ x: selected.x1, y: selected.y1 }, 'circle');
        drawHandle({ x: selected.x2, y: selected.y2 }, 'circle');
      } else {
        const bounds = getAnnotationBounds(selected);
        const pad = 3;
        const x = bounds.x * magnification - pad;
        const y = bounds.y * magnification - pad;
        const width = bounds.w * magnification + pad * 2;
        const height = bounds.h * magnification + pad * 2;
        ctx.save();
        ctx.shadowColor = 'rgba(255, 255, 255, 0.6)';
        ctx.shadowBlur = 0;
        ctx.strokeStyle = ACCENT;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x, y, width, height);
        ctx.restore();
        for (const { point } of annotationHandlePoints(selected)) drawHandle(point);
      }
    }
  }, [state, view, textEdit]);

  /* -------------------------------------------------------------------------------------------- *
   * Editing operations
   * ------------------------------------------------------------------------------------------ */

  function eventPoint(event: { clientX: number; clientY: number }): Point {
    const shell = shellRef.current;
    if (!shell || !view) return { x: 0, y: 0 };
    const rect = shell.getBoundingClientRect();
    const x = (event.clientX - rect.left + view.offsetX) / view.scale;
    const y = (event.clientY - rect.top + view.offsetY) / view.scale;
    return { x: clamp(x, 0, meta.width), y: clamp(y, 0, meta.height) };
  }

  function startNewText(pt: Point, baseline: Snapshot): void {
    const style = defaultsRef.current;
    const content = 'Text';
    const metrics = measureText(content, style.fontSize);
    const x = round(clamp(pt.x, 0, Math.max(0, meta.width - metrics.width)));
    const y = round(clamp(pt.y, 0, Math.max(0, meta.height - metrics.height)));
    const annotation: TextAnnotation = {
      id: newAnnotationId(),
      type: 'text',
      x,
      y,
      text: content,
      fontSize: style.fontSize,
      color: style.color,
    };
    dispatch({
      type: 'preview',
      annotations: [...baseline.annotations, annotation],
      crop: baseline.crop,
    });
    const edit: TextEdit = { id: annotation.id, isNew: true, originalText: content, baseline };
    textEditRef.current = edit;
    setTextEdit(edit);
  }

  function startEditingExisting(annotation: TextAnnotation): void {
    if (textEditRef.current) return;
    setPanMode(false);
    if (view && (annotation.x * view.scale < view.offsetX || annotation.x * view.scale >= view.offsetX + view.cssWidth
      || annotation.y * view.scale < view.offsetY || annotation.y * view.scale >= view.offsetY + view.cssHeight)) {
      setViewCenter(limitViewCenter({ x: annotation.x, y: annotation.y }, view));
    }
    const current = stateRef.current;
    const edit: TextEdit = {
      id: annotation.id,
      isNew: false,
      originalText: annotation.text,
      baseline: snapshotOf(current),
    };
    dispatch({ type: 'select', id: annotation.id });
    textEditRef.current = edit;
    setTextEdit(edit);
  }

  function handleTextChange(value: string): void {
    const edit = textEditRef.current;
    if (!edit) return;
    const current = stateRef.current;
    const target = current.annotations.find((annotation) => annotation.id === edit.id);
    if (!target || target.type !== 'text') return;
    dispatch({
      type: 'preview',
      annotations: replaceAnnotation(current.annotations, edit.id, { ...target, text: value }),
      crop: current.crop,
    });
  }

  function finishTextEdit(mode: 'commit' | 'cancel'): boolean {
    const edit = textEditRef.current;
    if (!edit) return false;
    textEditRef.current = null;
    setTextEdit(null);

    const current = stateRef.current;
    const base = edit.baseline;
    const annotation = current.annotations.find((candidate) => candidate.id === edit.id);
    const revertSelection = edit.isNew ? null : edit.id;

    if (mode === 'cancel' || !annotation || annotation.type !== 'text' || !annotation.text.trim()) {
      dispatch({
        type: 'restore',
        baseline: base,
        selectedId: revertSelection,
        ...(edit.isNew ? { tool: 'select' as Tool } : {}),
      });
      return true;
    }

    if (edit.isNew || annotation.text !== edit.originalText) {
      dispatch({
        type: 'commit',
        baseline: base,
        working: { annotations: current.annotations, crop: current.crop },
        selectedId: edit.id,
        tool: 'select',
      });
    } else {
      dispatch({ type: 'restore', baseline: base, selectedId: edit.id });
    }
    return true;
  }

  function selectTool(tool: Tool): void {
    if (textEditRef.current) finishTextEdit('commit');
    setPanMode(false);
    dispatch({ type: 'tool', tool });
  }

  function applyStyle(patch: Partial<StyleDefaults>): void {
    const current = stateRef.current;
    const selected = current.selectedId
      ? current.annotations.find((annotation) => annotation.id === current.selectedId)
      : undefined;
    if (!selected) {
      setDefaults((previous) => ({ ...previous, ...patch }));
      return;
    }
    const next = styleAnnotation(selected, patch);
    if (JSON.stringify(next) === JSON.stringify(selected)) return;
    dispatch({
      type: 'commit',
      baseline: snapshotOf(current),
      working: { annotations: replaceAnnotation(current.annotations, selected.id, next), crop: current.crop },
      selectedId: selected.id,
    });
  }

  function deleteSelected(): void {
    const current = stateRef.current;
    if (!current.selectedId) return;
    dispatch({
      type: 'commit',
      baseline: snapshotOf(current),
      working: {
        annotations: current.annotations.filter((annotation) => annotation.id !== current.selectedId),
        crop: current.crop,
      },
      selectedId: null,
    });
  }

  function resetCrop(): void {
    const current = stateRef.current;
    if (!current.crop) return;
    dispatch({
      type: 'commit',
      baseline: snapshotOf(current),
      working: { annotations: current.annotations, crop: null },
      selectedId: current.selectedId,
    });
  }

  function requestClose(): void {
    if (savingRef.current) return;
    if (dirtyRef.current) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }

  async function handleSave(): Promise<void> {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const snapshot = snapshotOf(stateRef.current);
      const updated = await api.updateImageMeta(meta.id, { annotations: snapshot.annotations, crop: snapshot.crop });
      toast.success('Screenshot changes saved');
      onSaved(updated);
    } catch (error) {
      savingRef.current = false;
      setSaving(false);
      toast.error(`Couldn't save screenshot: ${errorMessage(error)}`);
    }
  }

  /* -------------------------------------------------------------------------------------------- *
   * Pointer interactions
   * ------------------------------------------------------------------------------------------ */

  function updateCursor(pt: Point): void {
    const current = stateRef.current;
    const unit = pxPerCss();
    if (current.tool === 'text') {
      setCursor('text');
      return;
    }
    if (current.tool !== 'select') {
      setCursor('crosshair');
      return;
    }
    const selected = current.selectedId
      ? current.annotations.find((annotation) => annotation.id === current.selectedId)
      : undefined;
    if (selected) {
      const handle = hitTestHandle(selected, pt, 11 * unit);
      if (handle) {
        setCursor(cursorForHandle(handle));
        return;
      }
    }
    const hit = hitTestAnnotations(current.annotations, pt, 8 * unit);
    if (hit) {
      setCursor('move');
      return;
    }
    if (!current.selectedId && current.crop) {
      const handle = hitTestCropHandle(current.crop, pt, 11 * unit);
      if (handle) {
        setCursor(cursorForHandle(handle));
        return;
      }
      if (pointInCrop(current.crop, pt)) {
        setCursor('move');
        return;
      }
    }
    setCursor('default');
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0 || !view || !image || dragRef.current || panDragRef.current) return;
    // NOTE: no preventDefault here — cancelling pointerdown suppresses the browser's compatibility
    // mouse events, which would kill native dblclick (double-click-to-edit). Text selection and
    // touch scrolling are already handled by user-select/touch-action CSS on .canvas-shell.
    // A click on the canvas while a text label is being edited first commits that label.
    if (textEditRef.current) {
      finishTextEdit('commit');
      return;
    }
    const shell = shellRef.current;
    if (!shell) return;
    if (panMode && canPan) {
      panDragRef.current = {
        pointerId: event.pointerId,
        start: { x: event.clientX, y: event.clientY },
        center: { x: (view.offsetX + view.cssWidth / 2) / view.scale, y: (view.offsetY + view.cssHeight / 2) / view.scale },
      };
      shell.setPointerCapture(event.pointerId);
      return;
    }

    const pt = eventPoint(event);
    const current = stateRef.current;
    const baseline = snapshotOf(current);
    const unit = pxPerCss();
    const pointerId = event.pointerId;

    const begin = (drag: Drag) => {
      dragRef.current = drag;
      shell.setPointerCapture(pointerId);
    };

    if (current.tool === 'text') {
      startNewText(pt, baseline);
      return;
    }

    if (current.tool === 'crop') {
      if (current.crop) {
        const handle = hitTestCropHandle(current.crop, pt, 12 * unit);
        if (handle) {
          begin({ kind: 'crop-resize', handle, start: pt, startRect: current.crop, baseline, pointerId });
          return;
        }
      }
      begin({ kind: 'crop-create', start: pt, baseline, pointerId });
      return;
    }

    if (current.tool === 'select') {
      const selected = current.selectedId
        ? current.annotations.find((annotation) => annotation.id === current.selectedId)
        : undefined;
      if (selected) {
        const handle = hitTestHandle(selected, pt, 12 * unit);
        if (handle) {
          if (selected.type === 'arrow') {
            if (handle === 'start' || handle === 'end') {
              begin({ kind: 'arrow-endpoint', id: selected.id, end: handle, orig: selected, start: pt, baseline, pointerId });
              return;
            }
          } else {
            begin({ kind: 'resize', id: selected.id, handle: handle as HandleId, orig: selected, start: pt, baseline, pointerId });
            return;
          }
        }
      }

      const hit = hitTestAnnotations(current.annotations, pt, 9 * unit);
      if (hit) {
        if (current.selectedId !== hit.id) dispatch({ type: 'select', id: hit.id });
        begin({ kind: 'move', id: hit.id, orig: hit, start: pt, baseline, pointerId, moved: false });
        return;
      }

      if (!current.selectedId && current.crop) {
        const handle = hitTestCropHandle(current.crop, pt, 12 * unit);
        if (handle) {
          begin({ kind: 'crop-resize', handle, start: pt, startRect: current.crop, baseline, pointerId });
          return;
        }
        if (pointInCrop(current.crop, pt)) {
          begin({ kind: 'crop-move', start: pt, startRect: current.crop, baseline, pointerId });
          return;
        }
      }

      if (current.selectedId !== null) dispatch({ type: 'select', id: null });
      return;
    }

    // Drawing tools (rect / ellipse / arrow / blur)
    begin({ kind: 'create', tool: current.tool, id: newAnnotationId(), start: pt, baseline, pointerId });
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!view || !image) return;
    const panDrag = panDragRef.current;
    if (panDrag) {
      if (event.pointerId === panDrag.pointerId) {
        setViewCenter(limitViewCenter({
          x: panDrag.center.x - (event.clientX - panDrag.start.x) / view.scale,
          y: panDrag.center.y - (event.clientY - panDrag.start.y) / view.scale,
        }, view));
      }
      return;
    }
    if (panMode && canPan) return;
    const pt = eventPoint(event);
    const drag = dragRef.current;
    if (!drag) {
      updateCursor(pt);
      return;
    }
    if (drag.pointerId !== event.pointerId) return;
    if (drag.kind === 'move' && !drag.moved) {
      const distance = Math.hypot(pt.x - drag.start.x, pt.y - drag.start.y);
      if (distance >= 2 * pxPerCss()) drag.moved = true;
    }
    const working = computeDragWorking(drag, pt, meta.width, meta.height, defaultsRef.current, pxPerCss());
    dispatch({ type: 'preview', annotations: working.annotations, crop: working.crop });
  }

  function finalizeDrag(drag: Drag, pt: Point): void {
    const unit = pxPerCss();
    const working = computeDragWorking(drag, pt, meta.width, meta.height, defaultsRef.current, unit);
    const changed = drag.baseline.crop !== working.crop
      ? JSON.stringify(working) !== JSON.stringify(drag.baseline)
      : drag.baseline.annotations !== working.annotations && JSON.stringify(working.annotations) !== JSON.stringify(drag.baseline.annotations);

    switch (drag.kind) {
      case 'create': {
        const draft = working.annotations[working.annotations.length - 1];
        const minSpan = drag.tool === 'arrow' ? Math.max(8, 10 * unit) : Math.max(6, 8 * unit);
        if (!draft || annotationSpan(draft) < minSpan) {
          dispatch({ type: 'restore', baseline: drag.baseline });
          return;
        }
        dispatch({ type: 'commit', baseline: drag.baseline, working, selectedId: draft.id, tool: 'select' });
        return;
      }
      case 'crop-create': {
        const crop = working.crop;
        const minSize = Math.max(12, 16 * unit);
        if (!crop || crop === drag.baseline.crop || crop.w < minSize || crop.h < minSize) {
          dispatch({ type: 'restore', baseline: drag.baseline });
          return;
        }
        dispatch({
          type: 'commit',
          baseline: drag.baseline,
          working: { annotations: drag.baseline.annotations, crop },
          selectedId: null,
          tool: 'select',
        });
        return;
      }
      case 'crop-resize':
      case 'crop-move': {
        if (!changed) {
          dispatch({ type: 'restore', baseline: drag.baseline, selectedId: null });
          return;
        }
        dispatch({ type: 'commit', baseline: drag.baseline, working, selectedId: null });
        return;
      }
      case 'move': {
        if (!drag.moved || !changed) {
          dispatch({ type: 'restore', baseline: drag.baseline, selectedId: drag.id });
          return;
        }
        dispatch({ type: 'commit', baseline: drag.baseline, working, selectedId: drag.id });
        return;
      }
      case 'resize':
      case 'arrow-endpoint': {
        const next = working.annotations.find((annotation) => annotation.id === drag.id);
        let tooSmall = false;
        if (next) {
          if (next.type === 'arrow') tooSmall = annotationSpan(next) < Math.max(6, 8 * unit);
          else if (next.type !== 'text') tooSmall = next.w < Math.max(4, 5 * unit) || next.h < Math.max(4, 5 * unit);
        }
        if (!next || !changed || tooSmall) {
          dispatch({ type: 'restore', baseline: drag.baseline, selectedId: drag.id });
          return;
        }
        dispatch({ type: 'commit', baseline: drag.baseline, working, selectedId: drag.id });
        return;
      }
    }
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLDivElement>): void {
    if (panDragRef.current?.pointerId === event.pointerId) {
      panDragRef.current = null;
      return;
    }
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const shell = shellRef.current;
    if (shell?.hasPointerCapture(event.pointerId)) shell.releasePointerCapture(event.pointerId);
    if (!view) return;
    finalizeDrag(drag, eventPoint(event));
  }

  function handlePointerCancel(event: ReactPointerEvent<HTMLDivElement>): void {
    if (panDragRef.current?.pointerId === event.pointerId) {
      panDragRef.current = null;
      return;
    }
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const shell = shellRef.current;
    if (shell?.hasPointerCapture(event.pointerId)) shell.releasePointerCapture(event.pointerId);
    dispatch({ type: 'restore', baseline: drag.baseline });
  }

  function handleDoubleClick(event: ReactMouseEvent<HTMLDivElement>): void {
    if (!view || textEditRef.current || (panMode && canPan)) return;
    const current = stateRef.current;
    if (current.tool !== 'select') return;
    const pt = eventPoint(event);
    const hit = hitTestAnnotations(current.annotations, pt, 9 * pxPerCss());
    if (hit?.type === 'text') startEditingExisting(hit);
  }

  function handleEscape(): void {
    if (panMode && canPan) {
      panDragRef.current = null;
      setPanMode(false);
      return;
    }
    const drag = dragRef.current;
    if (drag) {
      dragRef.current = null;
      dispatch({ type: 'restore', baseline: drag.baseline });
      setCursor('default');
      return;
    }
    const current = stateRef.current;
    if (current.selectedId) {
      dispatch({ type: 'select', id: null });
      return;
    }
    if (current.tool !== 'select') {
      dispatch({ type: 'tool', tool: 'select' });
      return;
    }
    requestClose();
  }

  function handleCanvasKeys(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.target !== event.currentTarget || !canPan || event.metaKey || event.ctrlKey || event.altKey) return;
    const step = event.shiftKey ? 240 : 56;
    const x = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
    const y = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
    if (!x && !y) return;
    event.preventDefault();
    panBy(x, y);
  }

  function handleTextareaKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finishTextEdit('cancel');
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      finishTextEdit('commit');
    }
  }

  /* -------------------------------------------------------------------------------------------- *
   * Global keyboard shortcuts (capture phase so the document editor never sees them while open)
   * ------------------------------------------------------------------------------------------ */

  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (event: KeyboardEvent) => {
    if (confirmDiscard) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();

    if (textEditRef.current) {
      if (mod && key === 's') {
        event.preventDefault();
        event.stopPropagation();
        finishTextEdit('commit');
      }
      return;
    }

    if (mod && key === 's') {
      event.preventDefault();
      event.stopPropagation();
      void handleSave();
      return;
    }
    if (mod && key === 'z') {
      event.preventDefault();
      event.stopPropagation();
      if (!dragRef.current) dispatch({ type: event.shiftKey ? 'redo' : 'undo' });
      return;
    }
    if (mod && key === 'y') {
      event.preventDefault();
      event.stopPropagation();
      if (!dragRef.current) dispatch({ type: 'redo' });
      return;
    }

    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
    if (target?.closest('button') && (event.key === 'Enter' || event.key === ' ')) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      handleEscape();
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (stateRef.current.selectedId && !dragRef.current) {
        event.preventDefault();
        event.stopPropagation();
        deleteSelected();
      }
      return;
    }
    if (event.key === 'Enter') {
      const current = stateRef.current;
      const selected = current.selectedId
        ? current.annotations.find((annotation) => annotation.id === current.selectedId)
        : undefined;
      if (selected?.type === 'text' && current.tool === 'select') {
        event.preventDefault();
        event.stopPropagation();
        startEditingExisting(selected);
      }
      return;
    }
    if (mod || event.altKey || dragRef.current) return;

    const tool = TOOL_SHORTCUTS[key];
    if (tool) {
      event.preventDefault();
      event.stopPropagation();
      selectTool(tool);
    }
  };

  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandlerRef.current(event);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, []);

  /* -------------------------------------------------------------------------------------------- *
   * Focus the inline text editor whenever it opens
   * ------------------------------------------------------------------------------------------ */

  useEffect(() => {
    if (!textEdit) return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus();
    if (textEdit.isNew) textarea.select();
    else textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }, [textEdit]);

  /* -------------------------------------------------------------------------------------------- *
   * Derived UI state
   * ------------------------------------------------------------------------------------------ */

  const selected = state.selectedId
    ? state.annotations.find((annotation) => annotation.id === state.selectedId) ?? null
    : null;
  const canUndo = state.past.length > 0;
  const canRedo = state.future.length > 0;

  let hintText: string;
  if (textEdit) hintText = 'Enter to finish · Shift+Enter for a new line · Esc to cancel';
  else if (panMode && canPan) hintText = 'Drag to pan · Use the arrow keys when the canvas has focus';
  else if (selected) {
    hintText = `Drag to move · Drag handles to resize${selected.type === 'text' ? ' · Double-click to edit text' : ''} · Del to delete`;
  } else if (state.tool === 'select') {
    hintText = state.crop
      ? 'Drag inside the crop area to reposition it · Drag its handles to resize · Click an annotation to edit'
      : 'Click an annotation to select it, or pick a tool on the left to start marking up';
  } else {
    hintText = TOOL_HINTS[state.tool];
  }

  let panelTitle = 'Canvas';
  let panelSubtitle = 'Overview';
  if (selected) {
    panelTitle = ANNOTATION_LABELS[selected.type];
    panelSubtitle = 'Selected annotation';
  } else if (state.tool === 'crop') {
    panelTitle = 'Crop';
    panelSubtitle = 'Frame the visible area';
  } else if (state.tool !== 'select') {
    panelTitle = TOOL_LABELS[state.tool];
    panelSubtitle = 'Style for new annotations';
  }

  /* -------------------------------------------------------------------------------------------- *
   * Inline text editor overlay
   * ------------------------------------------------------------------------------------------ */

  const editingAnnotation = textEdit ? state.annotations.find((annotation) => annotation.id === textEdit.id) : undefined;
  let textOverlay: ReactNode = null;
  if (textEdit && editingAnnotation?.type === 'text' && view) {
    const metrics = measureText(editingAnnotation.text, editingAnnotation.fontSize);
    // The canvas draws each line with textBaseline 'top' at y + i*LINE_HEIGHT; a CSS line box adds
    // ((LINE_HEIGHT - 1) / 2) of half-leading above the glyph em-box, so compensate to align the
    // invisible textarea's caret exactly with the canvas-rendered glyphs.
    const halfLeading = (editingAnnotation.fontSize * view.scale * (LINE_HEIGHT - 1)) / 2;
    const style: CSSProperties = {
      left: editingAnnotation.x * view.scale - view.offsetX,
      top: editingAnnotation.y * view.scale - view.offsetY - halfLeading,
      width: Math.max(metrics.width * view.scale + 24, 72),
      height: Math.max(metrics.height * view.scale + halfLeading * 2, editingAnnotation.fontSize * view.scale * LINE_HEIGHT),
      fontSize: editingAnnotation.fontSize * view.scale,
      lineHeight: LINE_HEIGHT,
      fontFamily: FONT_FAMILY,
      color: 'transparent',
      caretColor: editingAnnotation.color,
    };
    textOverlay = (
      <textarea
        ref={textareaRef}
        className="text-inline-editor"
        style={style}
        value={editingAnnotation.text}
        wrap="off"
        spellCheck={false}
        aria-label="Annotation text"
        onChange={(event) => handleTextChange(event.target.value)}
        onKeyDown={handleTextareaKeyDown}
        onBlur={() => finishTextEdit('commit')}
      />
    );
  }

  /* -------------------------------------------------------------------------------------------- *
   * Render
   * ------------------------------------------------------------------------------------------ */

  const renderColorSection = (value: string, onChange: (color: string) => void) => (
    <PanelSection title="Color">
      <Swatches value={value} onChange={(color) => color && onChange(color)} />
    </PanelSection>
  );

  const renderDefaultsPanel = () => {
    const tool = state.tool;
    if (tool === 'rect' || tool === 'ellipse') {
      return (
        <>
          {renderColorSection(defaults.color, (color) => applyStyle({ color }))}
          <PanelSection title="Fill">
            <Swatches value={defaults.fill} onChange={(fill) => applyStyle({ fill })} allowNone />
          </PanelSection>
          <PanelSection title="Stroke width">
            <Segmented
              label="Stroke width"
              value={defaults.strokeWidth}
              options={presetOptions(scale.strokeWidths, undefined, STROKE_LABELS)}
              onChange={(strokeWidth) => applyStyle({ strokeWidth })}
            />
          </PanelSection>
        </>
      );
    }
    if (tool === 'arrow') {
      return (
        <>
          {renderColorSection(defaults.color, (color) => applyStyle({ color }))}
          <PanelSection title="Stroke width">
            <Segmented
              label="Stroke width"
              value={defaults.strokeWidth}
              options={presetOptions(scale.strokeWidths, undefined, STROKE_LABELS)}
              onChange={(strokeWidth) => applyStyle({ strokeWidth })}
            />
          </PanelSection>
        </>
      );
    }
    if (tool === 'text') {
      return (
        <>
          {renderColorSection(defaults.color, (color) => applyStyle({ color }))}
          <PanelSection title="Font size">
            <Segmented
              label="Font size"
              value={defaults.fontSize}
              options={presetOptions(scale.fontSizes, undefined, FONT_LABELS)}
              onChange={(fontSize) => applyStyle({ fontSize })}
            />
          </PanelSection>
        </>
      );
    }
    return (
      <>
        <PanelSection title="Blur strength">
          <Segmented
            label="Blur strength"
            value={defaults.blurIntensity}
            options={presetOptions(scale.blurLevels, undefined, BLUR_LABELS)}
            onChange={(blurIntensity) => applyStyle({ blurIntensity })}
          />
        </PanelSection>
        <p className="panel-copy">
          Sensitive pixels are replaced by a mosaic computed from the original image. Nothing is baked in — the blur stays
          adjustable and can be removed at any time.
        </p>
      </>
    );
  };

  const renderSelectedPanel = (annotation: Annotation) => {
    if (annotation.type === 'blur') {
      return (
        <>
          <PanelSection title="Blur strength">
            <Segmented
              label="Blur strength"
              value={annotation.intensity}
              options={presetOptions(scale.blurLevels, annotation.intensity, BLUR_LABELS)}
              onChange={(blurIntensity) => applyStyle({ blurIntensity })}
            />
          </PanelSection>
          <p className="panel-copy">Drag the handles to cover more or less of the screenshot. Stronger blur = larger mosaic cells.</p>
        </>
      );
    }
    if (annotation.type === 'text') {
      return (
        <>
          {renderColorSection(annotation.color, (color) => applyStyle({ color }))}
          <PanelSection title="Font size">
            <Segmented
              label="Font size"
              value={annotation.fontSize}
              options={presetOptions(scale.fontSizes, annotation.fontSize, FONT_LABELS)}
              onChange={(fontSize) => applyStyle({ fontSize })}
            />
          </PanelSection>
          <PanelSection title="Content">
            <button type="button" className="btn btn-secondary btn-block" onClick={() => startEditingExisting(annotation)}>
              <Pencil size={14} aria-hidden="true" /> Edit text
            </button>
          </PanelSection>
        </>
      );
    }
    return (
      <>
        {renderColorSection(annotation.color, (color) => applyStyle({ color }))}
        {(annotation.type === 'rect' || annotation.type === 'ellipse') && (
          <PanelSection title="Fill">
            <Swatches value={annotation.fill ?? null} onChange={(fill) => applyStyle({ fill })} allowNone />
          </PanelSection>
        )}
        <PanelSection title="Stroke width">
          <Segmented
            label="Stroke width"
            value={annotation.strokeWidth}
            options={presetOptions(scale.strokeWidths, annotation.strokeWidth, STROKE_LABELS)}
            onChange={(strokeWidth) => applyStyle({ strokeWidth })}
          />
        </PanelSection>
      </>
    );
  };

  const cropRect = state.crop;

  return createPortal(
    <div className="modal-root" role="dialog" aria-modal="true" aria-label="Screenshot editor" ref={modalRef} tabIndex={-1}>
      <div className="editor-shell">
        <header className="editor-header">
          <div className="editor-heading">
            <span className="editor-heading-icon" aria-hidden="true">
              <CropIcon size={17} />
            </span>
            <div className="editor-heading-text">
              <h2>Screenshot editor</h2>
              <p>
                <span className="editor-filename" title={meta.filename}>
                  {meta.filename}
                </span>
                <span className="dot-sep">·</span>
                <span className="editor-dimensions">{meta.width} × {meta.height} px</span>
                {dirty && (
                  <>
                    <span className="dot-sep">·</span>
                    <span className="dirty-flag">Unsaved changes</span>
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="editor-header-actions">
            <div className="history-group" role="group" aria-label="History">
              <button
                type="button"
                className="icon-btn"
                onClick={() => dispatch({ type: 'undo' })}
                disabled={!canUndo || saving}
                title={`Undo (${modShortcut('z')})`}
                aria-label="Undo"
              >
                <Undo2 size={17} />
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => dispatch({ type: 'redo' })}
                disabled={!canRedo || saving}
                title={`Redo (${modShortcut('z', true)})`}
                aria-label="Redo"
              >
                <Redo2 size={17} />
              </button>
            </div>
            <span className="header-divider" aria-hidden="true" />
            <button type="button" className="btn btn-ghost" onClick={requestClose} disabled={saving}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleSave()}
              disabled={saving || !image}
              title={`Save changes (${modShortcut('s')})`}
            >
              {saving ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}
              {saving ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </header>

        <div className="editor-body">
          <nav className="editor-rail" aria-label="Tools">
            {TOOL_DEFS.map((tool) => {
              const Icon = tool.icon;
              const active = state.tool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  className={`rail-btn${active ? ' is-active' : ''}`}
                  onClick={() => selectTool(tool.id)}
                  aria-pressed={active}
                  aria-label={`${tool.label} (${tool.shortcut.toUpperCase()})`}
                  title={`${tool.label} (${tool.shortcut.toUpperCase()})`}
                >
                  <Icon size={19} strokeWidth={1.9} aria-hidden="true" />
                </button>
              );
            })}
            {state.crop && (
              <>
                <span className="rail-divider" aria-hidden="true" />
                <button
                  type="button"
                  className="rail-btn rail-btn-soft"
                  onClick={resetCrop}
                  title="Reset crop"
                  aria-label="Reset crop"
                >
                  <RotateCcw size={18} strokeWidth={1.9} aria-hidden="true" />
                </button>
              </>
            )}
          </nav>

          <div className="editor-stage" ref={stageRef} onWheel={handleWheel}>
            {imageError ? (
              <div className="stage-message" role="alert">
                <span className="stage-message-icon">
                  <ImageOff size={22} />
                </span>
                <p>{imageError}</p>
                <button type="button" className="btn btn-secondary" onClick={onClose}>
                  Close
                </button>
              </div>
            ) : !image || !view ? (
              <div className="stage-message" role="status">
                <Loader2 size={22} className="spin" aria-hidden="true" />
                <p>Loading screenshot…</p>
              </div>
            ) : (
              <div
                className="canvas-shell"
                ref={shellRef}
                style={{ width: view.cssWidth, height: view.cssHeight, cursor: panMode && canPan ? undefined : cursor }}
                data-pan-mode={panMode && canPan}
                tabIndex={canPan ? 0 : undefined}
                role="region"
                aria-label="Screenshot canvas"
                onKeyDown={handleCanvasKeys}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerCancel}
                onDoubleClick={handleDoubleClick}
              >
                <canvas
                  ref={sceneCanvasRef}
                  className="scene-canvas"
                  width={view.backingWidth}
                  height={view.backingHeight}
                  style={{ width: view.cssWidth, height: view.cssHeight }}
                />
                <canvas
                  ref={overlayCanvasRef}
                  className="overlay-canvas"
                  width={view.backingWidth}
                  height={view.backingHeight}
                  style={{ width: view.cssWidth, height: view.cssHeight }}
                />
                {textOverlay}
              </div>
            )}
            {image && !imageError && view && (
              <div className="stage-footer">
                <span className="stage-hint">{hintText}</span>
                <div className="stage-zoom" role="group" aria-label="Zoom and pan">
                  <button type="button" className="icon-btn" aria-label="Pan image" title="Drag to pan" aria-pressed={panMode && canPan} disabled={!canPan} onClick={() => setPanMode(!panMode)}>
                    <Hand size={15} />
                  </button>
                  <button type="button" className="icon-btn" aria-label="Zoom out" title="Zoom out" disabled={!canPan} onClick={() => changeZoom(1 / 1.5)}>
                    <Minus size={15} />
                  </button>
                  <output aria-label="Zoom">{Math.round(view.scale * 100)}%</output>
                  <button type="button" className="icon-btn" aria-label="Zoom in" title="Zoom in" disabled={view.scale >= MAX_ZOOM} onClick={() => changeZoom(1.5)}>
                    <Plus size={15} />
                  </button>
                  <button type="button" className="stage-fit" aria-label="Fit screenshot" aria-pressed={!canPan} onClick={fitImage}>Fit</button>
                </div>
              </div>
            )}
          </div>

          <aside id="screenshot-properties" className={`editor-panel${propertiesOpen ? ' is-open' : ''}`} aria-label="Properties">
            <div className="panel-head">
              <h3>{panelTitle}</h3>
              <p>{panelSubtitle}</p>
            </div>
            <div className="panel-scroll">
              {selected ? (
                renderSelectedPanel(selected)
              ) : state.tool === 'crop' ? (
                <>
                  <PanelSection title="Crop area">
                    {cropRect ? (
                      <div className="info-grid">
                        <div>
                          <span>Width</span>
                          <strong>{cropRect.w} px</strong>
                        </div>
                        <div>
                          <span>Height</span>
                          <strong>{cropRect.h} px</strong>
                        </div>
                        <div>
                          <span>Offset X</span>
                          <strong>{cropRect.x} px</strong>
                        </div>
                        <div>
                          <span>Offset Y</span>
                          <strong>{cropRect.y} px</strong>
                        </div>
                      </div>
                    ) : (
                      <p className="panel-copy">
                        No crop applied. Drag a rectangle over the screenshot to keep just that region — the original image
                        is never modified.
                      </p>
                    )}
                  </PanelSection>
                  <p className="panel-copy">Drag the handles on the crop frame to fine-tune it, or drag anywhere else to draw a new crop.</p>
                </>
              ) : state.tool !== 'select' ? (
                renderDefaultsPanel()
              ) : (
                <>
                  <PanelSection title="Image">
                    <div className="info-grid">
                      <div>
                        <span>Dimensions</span>
                        <strong>
                          {meta.width} × {meta.height}
                        </strong>
                      </div>
                      <div>
                        <span>Annotations</span>
                        <strong>{state.annotations.length}</strong>
                      </div>
                      <div>
                        <span>Crop</span>
                        <strong>{cropRect ? `${cropRect.w} × ${cropRect.h}` : 'Full image'}</strong>
                      </div>
                      <div>
                        <span>Format</span>
                        <strong>{meta.mime.replace('image/', '').toUpperCase()}</strong>
                      </div>
                    </div>
                  </PanelSection>
                  <PanelSection title="Shortcuts">
                    <ul className="shortcut-list">
                      <li>
                        <span>Tools</span>
                        <kbd>V R O A T B C</kbd>
                      </li>
                      <li>
                        <span>Undo / Redo</span>
                        <kbd>
                          {modShortcut('z')} / {modShortcut('z', true)}
                        </kbd>
                      </li>
                      <li>
                        <span>Delete selection</span>
                        <kbd>Del</kbd>
                      </li>
                      <li>
                        <span>Deselect / back</span>
                        <kbd>Esc</kbd>
                      </li>
                      <li>
                        <span>Save</span>
                        <kbd>{modShortcut('s')}</kbd>
                      </li>
                    </ul>
                  </PanelSection>
                </>
              )}
            </div>

            {selected ? (
              <div className="panel-footer panel-delete">
                <button type="button" className="btn btn-danger-ghost btn-block" onClick={deleteSelected}>
                  <Trash2 size={15} aria-hidden="true" /> Delete annotation <kbd>Del</kbd>
                </button>
              </div>
            ) : state.tool === 'crop' || state.tool === 'select' ? (
              <div className="panel-footer">
                <button type="button" className="btn btn-secondary btn-block" onClick={resetCrop} disabled={!cropRect}>
                  <RotateCcw size={14} aria-hidden="true" /> Reset crop
                </button>
              </div>
            ) : null}
          </aside>
          <div className="editor-mobile-actions">
            <button type="button" className="btn btn-secondary" aria-controls="screenshot-properties" aria-expanded={propertiesOpen} onClick={() => setPropertiesOpen(!propertiesOpen)}>
              <SlidersHorizontal size={16} aria-hidden="true" /> {propertiesOpen ? 'Hide properties' : 'Properties'}
            </button>
            {selected && (
              <button type="button" className="btn btn-danger-ghost" onClick={deleteSelected}>
                <Trash2 size={16} aria-hidden="true" /> Delete annotation
              </button>
            )}
          </div>
        </div>
      </div>

      {confirmDiscard && (
        <ConfirmDialog
          title="Discard unsaved changes?"
          message="Your screenshot edits haven't been saved yet. Closing now restores the last saved version."
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          danger
          onConfirm={onClose}
          onCancel={() => setConfirmDiscard(false)}
        />
      )}
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------------------------------------
 * Small presentational helpers
 * ---------------------------------------------------------------------------------------------- */

function PanelSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="panel-section">
      <h4>{title}</h4>
      {children}
    </section>
  );
}

function Swatches({
  value,
  onChange,
  allowNone = false,
}: {
  value: string | null;
  onChange: (color: string | null) => void;
  allowNone?: boolean;
}) {
  return (
    <div className="swatches" role="group" aria-label="Color choices">
      {allowNone && (
        <button
          type="button"
          className={`swatch swatch-none${value === null ? ' is-active' : ''}`}
          onClick={() => onChange(null)}
          title="No fill"
          aria-label="No fill"
          aria-pressed={value === null}
        >
          <span />
        </button>
      )}
      {COLORS.map((color) => {
        const active = value?.toLowerCase() === color.value;
        return (
          <button
            key={color.value}
            type="button"
            className={`swatch${active ? ' is-active' : ''}${color.value === '#ffffff' ? ' is-light' : ''}`}
            style={{ '--swatch': color.value } as CSSProperties}
            onClick={() => onChange(color.value)}
            title={color.name}
            aria-label={color.name}
            aria-pressed={active}
          >
            <span />
          </button>
        );
      })}
    </div>
  );
}

function Segmented({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: number; label: string }[];
  value: number;
  onChange: (value: number) => void;
  label: string;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            className={`segmented-btn${active ? ' is-active' : ''}`}
            onClick={() => onChange(option.value)}
            aria-pressed={active}
            title={`${option.label} (${option.value}px)`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
