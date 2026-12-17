/**
 * Full-screen screenshot editor. This file wires the parts together and lays out the dialog; the
 * parts live in ./screenshot:
 *
 *   useAnnotations    what is being edited, undo history, styles
 *   useCanvasView     zoom and pan
 *   useDrawing        drawing new shapes and crops
 *   useTextEditing    typing into labels
 *   useShortcuts      keyboard
 *   ScreenshotCanvas  Konva scene: selecting, moving, resizing
 *   PropertiesPanel   style controls and details
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type Konva from 'konva';
import {
  Check, Crop as CropIcon, Hand, ImageOff, Loader2, Minus, Plus, Redo2, RotateCcw, SlidersHorizontal, Trash2, Undo2,
} from 'lucide-react';
import * as api from '../api';
import { errorMessage, type ImageMeta, type Point } from '../types';
import type { Tool } from '../lib/editorState';
import { modShortcut } from '../lib/platform';
import { clamp } from '../lib/render';
import { toast } from '../lib/toast';
import { useFontsLoaded } from '../lib/useFontsLoaded';
import { useModalFocus } from '../lib/useModalFocus';
import ConfirmDialog from './ConfirmDialog';
import PropertiesPanel from './screenshot/PropertiesPanel';
import ScreenshotCanvas from './screenshot/ScreenshotCanvas';
import { TOOLS, toolDef } from './screenshot/tools';
import { useAnnotations } from './screenshot/useAnnotations';
import { useCanvasView } from './screenshot/useCanvasView';
import { createLabel, useDrawing } from './screenshot/useDrawing';
import { useShortcuts } from './screenshot/useShortcuts';
import { useTextEditing } from './screenshot/useTextEditing';

/** The other tools draw, and use a crosshair. */
const TOOL_CURSORS: Partial<Record<Tool, string>> = { select: 'default', text: 'text' };

type Props = {
  meta: ImageMeta;
  onClose: () => void;
  onSaved: (meta: ImageMeta) => void;
};

export default function ScreenshotEditor({ meta, onClose, onSaved }: Props) {
  const store = useAnnotations(meta);
  const { state, selected, gesture } = store;
  const canvas = useCanvasView(meta, gesture.isActive);
  const { view, panning } = canvas;
  const text = useTextEditing(store, view);
  const drawing = useDrawing(store, meta, view?.scale ?? 1);

  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [propertiesOpen, setPropertiesOpen] = useState(false);

  const modalRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const konvaRef = useRef<Konva.Stage>(null);
  useModalFocus(modalRef);
  useFontsLoaded(); // Labels are drawn and measured again with the right font.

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

  function imagePoint(event: { clientX: number; clientY: number }): Point {
    const rect = shellRef.current?.getBoundingClientRect();
    if (!rect || !view) return { x: 0, y: 0 };
    return {
      x: clamp((event.clientX - rect.left + view.offsetX) / view.scale, 0, meta.width),
      y: clamp((event.clientY - rect.top + view.offsetY) / view.scale, 0, meta.height),
    };
  }

  /** A press on the canvas that no annotation or handle took. */
  function handlePress(event: PointerEvent): void {
    if (event.button !== 0) return;
    if (text.isEditing()) {
      text.finish();
      return;
    }
    if (gesture.isActive()) return;
    if (panning) {
      canvas.startPan(event);
    } else if (state.tool === 'select') {
      store.select(null);
      return;
    } else if (state.tool === 'text') {
      text.start(createLabel(imagePoint(event), store, meta), true);
      return;
    } else {
      drawing.start(state.tool, event.pointerId, imagePoint(event));
    }
    shellRef.current?.setPointerCapture(event.pointerId);
  }

  /** Ends a drag, resize or drawing without keeping it. */
  function cancelGesture(): void {
    drawing.cancel();
    gesture.cancel();
    // The gesture is already over, so what Konva reports while stopping is ignored.
    konvaRef.current?.find<Konva.Transformer>('Transformer').forEach((transformer) => transformer.stopTransform());
    konvaRef.current?.find((node: Konva.Node) => node.isDragging()).forEach((node) => node.stopDrag());
  }

  function selectTool(tool: Tool): void {
    if (text.isEditing()) text.finish();
    if (gesture.isActive()) return;
    canvas.stopPanning();
    store.setTool(tool);
  }

  function editText(id: string): boolean {
    const annotation = state.annotations.find((candidate) => candidate.id === id);
    if (annotation?.type !== 'text' || state.tool !== 'select' || gesture.isActive()) return false;
    canvas.stopPanning();
    canvas.reveal(annotation);
    text.start(annotation);
    return true;
  }

  function requestClose(): void {
    if (savingRef.current) return;
    if (store.dirty) setConfirmDiscard(true);
    else onClose();
  }

  async function handleSave(): Promise<void> {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const updated = await api.updateImageMeta(meta.id, store.snapshot());
      toast.success('Screenshot changes saved');
      onSaved(updated);
    } catch (error) {
      savingRef.current = false;
      setSaving(false);
      toast.error(`Couldn't save screenshot: ${errorMessage(error)}`);
    }
  }

  useShortcuts({
    save: () => (text.isEditing() ? text.finish() : void handleSave()),
    undo: store.undo,
    redo: store.redo,
    // Each press steps back once: panning, the current drag, the selection, the tool, the dialog.
    escape() {
      if (panning) canvas.stopPanning();
      else if (gesture.isActive()) cancelGesture();
      else if (selected) store.select(null);
      else if (state.tool !== 'select') store.setTool('select');
      else requestClose();
    },
    selectTool,
    deleteSelected() {
      if (!selected || gesture.isActive()) return false;
      store.deleteSelected();
      return true;
    },
    editSelected: () => selected !== null && editText(selected.id),
  }, { disabled: confirmDiscard });

  let hintText = toolDef(state.tool).hint;
  if (text.editingId) hintText = 'Enter to finish · Shift+Enter for a new line · Esc to cancel';
  else if (panning) hintText = 'Drag to pan · Use the arrow keys when the canvas has focus';
  else if (selected) {
    hintText = `Drag to move · Drag handles to resize${selected.type === 'text' ? ' · Double-click to edit text' : ''} · Del to delete`;
  } else if (state.tool === 'select') {
    hintText = state.crop
      ? 'Drag inside the crop area to reposition it · Drag its handles to resize · Click an annotation to edit'
      : 'Click an annotation to select it, or pick a tool on the left to start marking up';
  }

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
                {store.dirty && (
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
                onClick={store.undo}
                disabled={state.past.length === 0 || saving}
                title={`Undo (${modShortcut('z')})`}
                aria-label="Undo"
              >
                <Undo2 size={17} />
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={store.redo}
                disabled={state.future.length === 0 || saving}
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
            {TOOLS.map((tool) => {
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
                  onClick={store.resetCrop}
                  title="Reset crop"
                  aria-label="Reset crop"
                >
                  <RotateCcw size={18} strokeWidth={1.9} aria-hidden="true" />
                </button>
              </>
            )}
          </nav>

          <div className="editor-stage" ref={canvas.stageRef} onWheel={canvas.handleWheel}>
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
                style={{ width: view.cssWidth, height: view.cssHeight, cursor: panning ? undefined : TOOL_CURSORS[state.tool] ?? 'crosshair' }}
                data-pan-mode={panning}
                tabIndex={canvas.canPan ? 0 : undefined}
                role="region"
                aria-label="Screenshot canvas"
                onKeyDown={canvas.handleArrowKeys}
                onMouseDown={text.keepFocus}
                onPointerMove={(event) => {
                  canvas.movePan(event);
                  drawing.move(event.pointerId, imagePoint(event));
                }}
                onPointerUp={(event) => {
                  canvas.endPan(event);
                  drawing.end(event.pointerId);
                }}
                onPointerCancel={(event) => {
                  canvas.endPan(event);
                  if (!text.isEditing()) cancelGesture();
                }}
              >
                <ScreenshotCanvas
                  stageRef={konvaRef}
                  image={image}
                  imageWidth={meta.width}
                  imageHeight={meta.height}
                  view={view}
                  store={store}
                  interactive={!panning && text.editingId === null}
                  editingId={text.editingId}
                  onBackgroundPress={handlePress}
                  onEditText={editText}
                />
                {text.element}
              </div>
            )}
            {image && !imageError && view && (
              <div className="stage-footer">
                <span className="stage-hint">{hintText}</span>
                <div className="stage-zoom" role="group" aria-label="Zoom and pan">
                  <button type="button" className="icon-btn" aria-label="Pan image" title="Drag to pan" aria-pressed={panning} disabled={!canvas.canPan} onClick={canvas.togglePanning}>
                    <Hand size={15} />
                  </button>
                  <button type="button" className="icon-btn" aria-label="Zoom out" title="Zoom out" disabled={!canvas.canPan} onClick={canvas.zoomOut}>
                    <Minus size={15} />
                  </button>
                  <output aria-label="Zoom">{Math.round(view.scale * 100)}%</output>
                  <button type="button" className="icon-btn" aria-label="Zoom in" title="Zoom in" disabled={!canvas.canZoomIn} onClick={canvas.zoomIn}>
                    <Plus size={15} />
                  </button>
                  <button type="button" className="stage-fit" aria-label="Fit screenshot" aria-pressed={!canvas.canPan} onClick={canvas.fit}>Fit</button>
                </div>
              </div>
            )}
          </div>

          <PropertiesPanel meta={meta} store={store} open={propertiesOpen} onEditText={() => selected && editText(selected.id)} />
          <div className="editor-mobile-actions">
            <button type="button" className="btn btn-secondary" aria-controls="screenshot-properties" aria-expanded={propertiesOpen} onClick={() => setPropertiesOpen(!propertiesOpen)}>
              <SlidersHorizontal size={16} aria-hidden="true" /> {propertiesOpen ? 'Hide properties' : 'Properties'}
            </button>
            {selected && (
              <button type="button" className="btn btn-danger-ghost" onClick={store.deleteSelected}>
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
