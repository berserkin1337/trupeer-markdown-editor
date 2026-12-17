import { useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Pencil, Trash2, X } from 'lucide-react';
import { getViewport, renderFittedToCanvas } from '../lib/render';
import { useFontsLoaded } from '../lib/useFontsLoaded';
import { useModalFocus } from '../lib/useModalFocus';
import type { ImageMeta } from '../types';

type ImageViewerProps = {
  meta: ImageMeta;
  image: HTMLImageElement;
  alt: string;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
};

const MAX_SCALE = 2;
const STAGE_PAD = 32;

/**
 * Full-screen lightbox opened by clicking an image in the document: shows the rendered screenshot
 * (original + annotations + crop, via the shared renderer) as large as the viewport allows, with
 * Edit and Delete actions. Escape or clicking the backdrop closes it.
 */
export default function ImageViewer({ meta, image, alt, onClose, onEdit, onDelete }: ImageViewerProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fontsLoaded = useFontsLoaded();
  useModalFocus(rootRef);

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, [onClose]);

  const draw = useCallback(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;
    const viewport = getViewport(meta.crop, meta.width, meta.height);
    const box = stage.getBoundingClientRect();
    const maxW = Math.max(1, box.width - STAGE_PAD);
    const maxH = Math.max(1, box.height - STAGE_PAD);
    const scale = Math.min(maxW / viewport.w, maxH / viewport.h, MAX_SCALE);
    const cssWidth = viewport.w * scale;
    canvas.style.width = `${cssWidth}px`;
    renderFittedToCanvas(
      canvas,
      image,
      meta.width,
      meta.height,
      meta.annotations,
      meta.crop,
      cssWidth,
      window.devicePixelRatio || 1,
    );
  }, [image, meta]);

  useEffect(() => {
    draw();
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => draw());
    observer.observe(stage);
    return () => observer.disconnect();
  }, [draw, fontsLoaded]);

  return createPortal(
    <div
      className="image-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={alt ? `Image preview: ${alt}` : 'Image preview'}
      ref={rootRef}
      tabIndex={-1}
    >
      <header className="image-viewer-header">
        <div className="image-viewer-title" title={alt}>
          {alt || 'Image preview'}
        </div>
        <div className="image-viewer-actions">
          <button type="button" className="btn btn-sm btn-secondary" onClick={onEdit}>
            <Pencil size={14} /> Edit
          </button>
          <button type="button" className="btn btn-sm btn-danger" onClick={onDelete}>
            <Trash2 size={14} /> Delete
          </button>
          <button type="button" className="icon-btn image-viewer-close" aria-label="Close preview" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
      </header>
      <div className="image-viewer-stage" ref={stageRef} onClick={onClose}>
        <canvas ref={canvasRef} className="image-viewer-canvas" onClick={(event) => event.stopPropagation()} />
      </div>
    </div>,
    document.body,
  );
}
