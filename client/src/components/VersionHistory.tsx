import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EditorContent, useEditor, type Extensions } from '@tiptap/react';
import { Loader2, RotateCcw, X } from 'lucide-react';
import * as api from '../api';
import { absoluteTime } from '../lib/time';
import { useModalFocus } from '../lib/useModalFocus';
import { Image } from '../extensions/Image';
import { errorMessage, type Doc, type DocVersion, type DocVersionPage, type VersionImages } from '../types';

type Props = {
  docId: string;
  extensions: Extensions;
  save: () => Promise<boolean>;
  onClose: () => void;
  onRestored: (doc: Doc) => void;
};

function ReadOnlyContent({ markdown, images, extensions }: { markdown: string; images: VersionImages | null; extensions: Extensions }) {
  const previewExtensions = useMemo(
    () => extensions.map((extension) => extension.name === Image.name ? Image.configure({ versionImages: images }) : extension),
    [extensions, images],
  );
  const editor = useEditor({
    extensions: previewExtensions,
    content: markdown,
    contentType: 'markdown',
    editable: false,
    immediatelyRender: false,
    editorProps: { attributes: { class: 'tiptap' } },
  });
  return <EditorContent editor={editor} />;
}

export default function VersionHistory({ docId, extensions, save, onClose, onRestored }: Props) {
  const [history, setHistory] = useState<DocVersionPage | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [preview, setPreview] = useState<DocVersion | null>(null);
  const [previewRetry, setPreviewRetry] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [listError, setListError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [canRestore, setCanRestore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useModalFocus(dialogRef, closeRef);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (!restoring) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, restoring]);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const saved = await save();
        if (!active) return;
        const first = await api.listDocVersions(docId);
        if (!active) return;
        setCanRestore(saved);
        setHistory(first);
        setSelected(first.items[0]?.version ?? null);
      } catch (error) {
        if (active) setListError(errorMessage(error));
      }
    }
    void load();
    return () => { active = false; };
  }, [docId, refresh, save]);

  useEffect(() => {
    if (selected === null) return;
    let active = true;
    api.getDocVersion(docId, selected).then(
      (snapshot) => { if (active) setPreview(snapshot); },
      (error: unknown) => { if (active) setPreviewError(errorMessage(error)); },
    );
    return () => { active = false; };
  }, [docId, selected, previewRetry]);

  function select(version: number) {
    if (version === selected) return;
    setPreview(null);
    setPreviewError(null);
    if (!stale) setRestoreError(null);
    setSelected(version);
  }

  function reload() {
    setHistory(null);
    setSelected(null);
    setPreview(null);
    setListError(null);
    setPreviewError(null);
    setRestoreError(null);
    setStale(false);
    setRefresh((value) => value + 1);
  }

  async function loadOlder() {
    if (loadingMore || !history || history.nextBefore === null) return;
    setLoadingMore(true);
    setListError(null);
    try {
      const next = await api.listDocVersions(docId, history.nextBefore);
      setHistory({ items: [...history.items, ...next.items], nextBefore: next.nextBefore });
    } catch (error) {
      setListError(errorMessage(error));
    } finally {
      setLoadingMore(false);
    }
  }

  const currentVersion = history?.items[0]?.version;
  const isOlder = preview !== null && preview.version !== currentVersion;

  async function restore() {
    if (!preview || !currentVersion || !isOlder || restoring || stale || !canRestore) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      const restored = await api.restoreDocVersion(docId, preview.version, currentVersion);
      onRestored(restored);
    } catch (error) {
      if (error instanceof api.ApiError && error.status === 409) {
        setStale(true);
        setRestoreError('A newer version was saved. Refresh history to review it before restoring.');
      } else {
        setRestoreError(errorMessage(error));
      }
    } finally {
      setRestoring(false);
    }
  }

  return createPortal(
    <div className="version-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !restoring) onClose();
    }}>
      <div ref={dialogRef} className="version-dialog" role="dialog" aria-modal="true" aria-labelledby="version-history-title" tabIndex={-1}>
        <header className="version-header">
          <h2 id="version-history-title">Version history</h2>
          <button ref={closeRef} className="tb-btn" type="button" aria-label="Close version history" disabled={restoring} onClick={onClose}>
            <X size={19} aria-hidden="true" />
          </button>
        </header>
        <div className="version-layout">
          <section className="version-list" aria-label="Saved versions">
            {!history && !listError && <p role="status">Loading versions…</p>}
            <ul>
              {history?.items.map((item) => (
                <li key={item.version}>
                  <button type="button" aria-pressed={item.version === selected} disabled={restoring} onClick={() => select(item.version)}>
                    <strong>Version {item.version}</strong>
                    {item.version === currentVersion && <span className="version-current">Current</span>}
                    <time dateTime={item.updatedAt}>{absoluteTime(item.updatedAt)}</time>
                    {item.restoredFromVersion !== null && <small>Restored from version {item.restoredFromVersion}</small>}
                  </button>
                </li>
              ))}
            </ul>
            {listError && <p role="alert">{listError}</p>}
            {listError && !history && <button className="btn btn-secondary btn-sm" type="button" onClick={reload}>Try again</button>}
            {history && history.nextBefore !== null && (
              <button className="btn btn-secondary btn-sm" type="button" disabled={loadingMore || restoring || stale} onClick={() => void loadOlder()}>
                {loadingMore ? 'Loading…' : 'Older versions'}
              </button>
            )}
          </section>
          <section className="version-preview" aria-label="Version preview" tabIndex={0}>
            {selected !== null && !preview && !previewError && <p role="status">Loading preview…</p>}
            {previewError && (
              <>
                <p role="alert">{previewError}</p>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
                  setPreviewError(null);
                  setPreviewRetry((value) => value + 1);
                }}>Retry preview</button>
              </>
            )}
            {preview && (
              <>
                <h3>{preview.title.trim() || 'Untitled document'}</h3>
                {preview.markdown.trim() ? (
                  <ReadOnlyContent key={preview.version} markdown={preview.markdown} images={preview.images} extensions={extensions} />
                ) : <p>This version has no content.</p>}
              </>
            )}
          </section>
        </div>
        <footer className="version-footer">
          <div>
            {restoreError && <p role="alert">{restoreError}</p>}
            {history && !canRestore && <p>Save or resolve your draft before restoring a version.</p>}
            {isOlder && canRestore && !restoreError && (
              <p>
                Your current version will stay in history.
                {preview.markdown.includes('/api/images/') && (preview.images
                  ? ' Screenshot edits are restored as shown.'
                  : ' Screenshot edits were not recorded for this version, so the current ones are kept.')}
              </p>
            )}
          </div>
          {stale ? (
            <button type="button" className="btn btn-secondary" disabled={loadingMore} onClick={reload}>Refresh history</button>
          ) : isOlder && (
            <button type="button" className="btn btn-primary" disabled={!canRestore || restoring} onClick={() => void restore()}>
              {restoring ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <RotateCcw size={15} aria-hidden="true" />}
              {restoring ? 'Restoring…' : 'Restore this version'}
            </button>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  );
}
