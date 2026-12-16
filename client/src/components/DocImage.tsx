import { useCallback, useEffect, useRef, useState } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { ImageOff, Pencil, Trash2 } from 'lucide-react';
import * as api from '../api';
import { errorMessage, type ImageMeta } from '../types';
import { getViewport, renderFittedToCanvas } from '../lib/render';
import ScreenshotEditor from './ScreenshotEditor';

/**
 * Extracts the image id from a canonical reference such as `/api/images/<id>` (a trailing `/file`
 * or query string is tolerated). Anything else is treated as a plain external image.
 */
function parseImageId(src: unknown): string | null {
  if (typeof src !== 'string' || !src) return null;
  try {
    const url = new URL(src, window.location.origin);
    const match = /^\/api\/images\/([A-Za-z0-9_-]+)(?:\/file)?\/?$/.exec(url.pathname);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

type ApiImageProps = {
  imageId: string;
  alt: string;
  selected: boolean;
  onDelete: () => void;
};

/**
 * The document-view rendering of an API-backed screenshot: loads /meta, draws original image +
 * annotations + crop through the shared renderer, and opens the editor modal when clicked.
 */
function ApiImage({ imageId, alt, selected, onDelete }: ApiImageProps) {
  const [meta, setMeta] = useState<ImageMeta | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [editing, setEditing] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let cancelled = false;
    setMeta(null);
    setImage(null);
    setError(null);
    api
      .getImageMeta(imageId)
      .then((next) => {
        if (!cancelled) setMeta(next);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(errorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [imageId, reloadTick]);

  useEffect(() => {
    if (!meta) return;
    const url = meta.url || api.getImageFileUrl(imageId);
    if (!url) {
      setError('This screenshot is no longer available.');
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (!cancelled) setImage(img);
    };
    img.onerror = () => {
      if (!cancelled) setError('This screenshot could not be loaded.');
    };
    img.src = url;
    return () => {
      cancelled = true;
    };
  }, [meta, imageId]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !image || !meta) return;
    const cssWidth = canvas.clientWidth;
    if (cssWidth <= 0) return;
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
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    let lastWidth = canvas.clientWidth;
    const observer = new ResizeObserver(() => {
      const width = canvas.clientWidth;
      if (width > 0 && Math.abs(width - lastWidth) > 0.5) {
        lastWidth = width;
        draw();
      }
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [draw]);

  const viewport = meta ? getViewport(meta.crop, meta.width, meta.height) : null;
  const ratio = viewport ? `${viewport.w} / ${viewport.h}` : '16 / 9';
  const ready = Boolean(meta && image && !error);

  const openEditor = () => {
    if (meta) setEditing(true);
  };

  return (
    <NodeViewWrapper className="doc-image" data-selected={selected ? 'true' : 'false'}>
      <figure className="doc-image-frame" contentEditable={false}>
        {error ? (
          <div className="doc-image-error" role="alert">
            <span className="doc-image-error-icon" aria-hidden="true">
              <ImageOff size={19} />
            </span>
            <div className="doc-image-error-text">
              <strong>Screenshot unavailable</strong>
              <p>{error}</p>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setReloadTick((tick) => tick + 1)}>
              Retry
            </button>
          </div>
        ) : !ready || !viewport ? (
          <div className="doc-image-skeleton" style={{ aspectRatio: ratio }} aria-hidden="true" />
        ) : (
          <div
            className="doc-image-surface"
            role="button"
            tabIndex={0}
            aria-label={alt ? `Edit screenshot: ${alt}` : 'Edit screenshot'}
            onClick={openEditor}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openEditor();
              }
            }}
          >
            <canvas ref={canvasRef} className="doc-image-canvas" style={{ aspectRatio: ratio }} />
            <div className="doc-image-hover" aria-hidden="true">
              <span className="doc-image-chip">
                <Pencil size={13} /> Edit screenshot
              </span>
            </div>
          </div>
        )}
        <button
          type="button"
          className="doc-image-delete"
          title="Remove image from document"
          aria-label="Remove image from document"
          onClick={(event) => {
            event.stopPropagation();
            onDelete();
          }}
        >
          <Trash2 size={15} />
        </button>
      </figure>

      {editing && meta && (
        <ScreenshotEditor
          meta={meta}
          onClose={() => setEditing(false)}
          onSaved={(updated) => {
            setMeta(updated);
            setEditing(false);
          }}
        />
      )}
    </NodeViewWrapper>
  );
}

/** TipTap React node view for the custom `image` node. */
export default function DocImage({ node, selected, deleteNode }: NodeViewProps) {
  const src = typeof node.attrs.src === 'string' ? node.attrs.src : '';
  const alt = typeof node.attrs.alt === 'string' ? node.attrs.alt : '';
  const imageId = parseImageId(src);
  const remove = () => deleteNode();

  if (imageId) {
    return <ApiImage imageId={imageId} alt={alt} selected={selected} onDelete={remove} />;
  }

  return (
    <NodeViewWrapper className="doc-image" data-selected={selected ? 'true' : 'false'}>
      <figure className="doc-image-frame" contentEditable={false}>
        {src ? (
          <div className="doc-image-surface doc-image-surface--static">
            <img className="doc-image-external" src={src} alt={alt} draggable={false} />
          </div>
        ) : (
          <div className="doc-image-error" role="alert">
            <span className="doc-image-error-icon" aria-hidden="true">
              <ImageOff size={19} />
            </span>
            <div className="doc-image-error-text">
              <strong>Image has no source</strong>
              <p>Remove it and insert the screenshot again.</p>
            </div>
          </div>
        )}
        <button
          type="button"
          className="doc-image-delete"
          title="Remove image from document"
          aria-label="Remove image from document"
          onClick={(event) => {
            event.stopPropagation();
            remove();
          }}
        >
          <Trash2 size={15} />
        </button>
      </figure>
    </NodeViewWrapper>
  );
}
