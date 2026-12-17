import { useCallback, useEffect, useRef, useState } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { ImageOff, Pencil, Trash2 } from 'lucide-react';
import * as api from '../api';
import { errorMessage, type ImageMeta, type UpdateImageMetaInput } from '../types';
import type { ImageOptions } from '../extensions/Image';
import { getViewport, renderFittedToCanvas } from '../lib/render';
import { onSync } from '../lib/tabSync';
import { toast } from '../lib/toast';
import { useFontsLoaded } from '../lib/useFontsLoaded';
import ImageViewer from './ImageViewer';

/** Loaded on demand: the editor and Konva are a large part of the app that reading and writing never need. */
const loadScreenshotEditor = () => import('./ScreenshotEditor');
type ScreenshotEditorComponent = Awaited<ReturnType<typeof loadScreenshotEditor>>['default'];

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
  editable: boolean;
  /** Edits from an older version, shown in place of the current ones. */
  versionEdits?: UpdateImageMetaInput;
  onEdited: (() => void) | null;
  onDelete: () => void;
};

/**
 * The document-view rendering of an API-backed screenshot: loads /meta, draws original image +
 * annotations + crop through the shared renderer. Clicking opens the large preview with Edit and
 * Delete actions; Edit opens the editor modal.
 */
function ApiImage({ imageId, alt, selected, editable, versionEdits, onEdited, onDelete }: ApiImageProps) {
  const [meta, setMeta] = useState<ImageMeta | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [viewing, setViewing] = useState(false);
  /** The editor while it is open. */
  const [ScreenshotEditor, setScreenshotEditor] = useState<ScreenshotEditorComponent | null>(null);
  const editing = ScreenshotEditor !== null;
  /** Counts changes made elsewhere, such as in another tab. */
  const [syncTick, setSyncTick] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fontsLoaded = useFontsLoaded();

  useEffect(() => {
    if (versionEdits) return;
    return onSync((message) => {
      if (message.type === 'image' && (message.id ?? imageId) === imageId) setSyncTick((tick) => tick + 1);
    });
  }, [imageId, versionEdits]);

  // Refresh in place, without the loading state. An open screenshot editor keeps its own edits;
  // this runs again when it closes.
  useEffect(() => {
    if (syncTick === 0 || editing) return;
    let cancelled = false;
    api.getImageMeta(imageId).then(
      (next) => {
        if (!cancelled) setMeta((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
      },
      () => {}, // Keep showing the last known state.
    );
    return () => {
      cancelled = true;
    };
  }, [imageId, syncTick, editing]);

  useEffect(() => {
    let cancelled = false;
    setMeta(null);
    setImage(null);
    setError(null);
    api
      .getImageMeta(imageId)
      .then((next) => {
        if (!cancelled) setMeta({ ...next, ...versionEdits });
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(errorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [imageId, reloadTick, versionEdits]);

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
  }, [draw, fontsLoaded]);

  const viewport = meta ? getViewport(meta.crop, meta.width, meta.height) : null;
  const ratio = viewport ? `${viewport.w} / ${viewport.h}` : '16 / 9';
  const ready = Boolean(meta && image && !error);

  const openViewer = () => {
    if (meta && image) setViewing(true);
  };

  const openEditor = async () => {
    if (!meta || !image) return;
    try {
      const { default: Component } = await loadScreenshotEditor();
      setScreenshotEditor(() => Component);
    } catch {
      toast.error('Couldn’t load the screenshot editor. Check your connection, then reload the page.');
    }
  };
  // Start the download before the click, so the editor opens at once. A failure is reported on opening.
  const preloadEditor = () => void loadScreenshotEditor().catch(() => {});

  return (
    <NodeViewWrapper
      className="doc-image"
      data-selected={selected ? 'true' : 'false'}
      onPointerEnter={editable ? preloadEditor : undefined}
      onFocus={editable ? preloadEditor : undefined}
    >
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
            className={editable ? 'doc-image-surface' : 'doc-image-surface doc-image-surface--static'}
            role={editable ? 'button' : 'img'}
            tabIndex={editable ? 0 : undefined}
            aria-label={editable ? (alt ? `View image: ${alt}` : 'View image') : alt || 'Screenshot'}
            aria-haspopup={editable ? 'dialog' : undefined}
            onClick={editable ? openViewer : undefined}
            onKeyDown={editable ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openViewer();
              }
            } : undefined}
          >
            <canvas ref={canvasRef} className="doc-image-canvas" style={{ aspectRatio: ratio }} />
          </div>
        )}
        {editable && <div className="doc-image-actions">
          <button
            type="button"
            className="doc-image-action"
            title="Edit screenshot"
            aria-label="Edit screenshot"
            onClick={(event) => {
              event.stopPropagation();
              void openEditor();
            }}
          >
            <Pencil size={15} />
          </button>
          <button
            type="button"
            className="doc-image-action doc-image-action--danger"
            title="Remove image from document"
            aria-label="Remove image from document"
            onClick={(event) => {
              event.stopPropagation();
              onDelete();
            }}
          >
            <Trash2 size={15} />
          </button>
        </div>}
      </figure>

      {viewing && meta && image && (
        <ImageViewer
          meta={meta}
          image={image}
          alt={alt}
          onClose={() => setViewing(false)}
          onEdit={() => {
            setViewing(false);
            void openEditor();
          }}
          onDelete={() => {
            setViewing(false);
            onDelete();
          }}
        />
      )}

      {ScreenshotEditor && meta && (
        <ScreenshotEditor
          meta={meta}
          onClose={() => setScreenshotEditor(null)}
          onSaved={(updated) => {
            setMeta(updated);
            setScreenshotEditor(null);
            onEdited?.();
          }}
        />
      )}
    </NodeViewWrapper>
  );
}

/** TipTap React node view for the custom `image` node. */
export default function DocImage({ node, selected, deleteNode, editor, extension }: NodeViewProps) {
  const src = typeof node.attrs.src === 'string' ? node.attrs.src : '';
  const alt = typeof node.attrs.alt === 'string' ? node.attrs.alt : '';
  const imageId = parseImageId(src);
  const remove = () => deleteNode();

  if (imageId) {
    const { onEdited, versionImages } = extension.options as ImageOptions;
    return (
      <ApiImage
        imageId={imageId}
        alt={alt}
        selected={selected}
        editable={editor.isEditable}
        versionEdits={versionImages?.[imageId]}
        onEdited={onEdited}
        onDelete={remove}
      />
    );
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
              {editor.isEditable && <p>Remove it and insert the screenshot again.</p>}
            </div>
          </div>
        )}
        {editor.isEditable && <div className="doc-image-actions">
          <button
            type="button"
            className="doc-image-action doc-image-action--danger"
            title="Remove image from document"
            aria-label="Remove image from document"
            onClick={(event) => {
              event.stopPropagation();
              remove();
            }}
          >
            <Trash2 size={15} />
          </button>
        </div>}
      </figure>
    </NodeViewWrapper>
  );
}
