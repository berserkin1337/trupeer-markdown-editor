import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, CloudOff, FileText, Plus } from 'lucide-react';
import * as api from './api';
import { errorMessage, type Doc, type DocSummary } from './types';
import Sidebar from './components/Sidebar';
import Editor, { type EditorHandle } from './components/Editor';
import ConfirmDialog from './components/ConfirmDialog';
import Toasts from './components/Toasts';
import { onSync } from './lib/tabSync';
import { toast } from './lib/toast';
import { clearDocDraft, CONFLICT_BLOCKED_MESSAGE } from './lib/docDraft';

const LAST_DOC_KEY = 'trupeer.lastDocId';

function readLastDocId(): string | null {
  try {
    return localStorage.getItem(LAST_DOC_KEY);
  } catch {
    return null;
  }
}

function writeLastDocId(id: string | null): void {
  try {
    if (id) localStorage.setItem(LAST_DOC_KEY, id);
    else localStorage.removeItem(LAST_DOC_KEY);
  } catch {
    // Ignore storage failures for the "last opened" convenience key.
  }
}

function sortSummaries(docs: DocSummary[]): DocSummary[] {
  return [...docs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function toSummary(doc: Doc): DocSummary {
  return { id: doc.id, title: doc.title, updatedAt: doc.updatedAt };
}

function displayTitle(doc: { title: string }): string {
  return doc.title.trim() || 'Untitled document';
}

/** App shell: owns the document list, the active document, confirmations and toasts. */
export default function App() {
  const [docs, setDocs] = useState<DocSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [bootstrapTick, setBootstrapTick] = useState(0);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [titleFocusTick, setTitleFocusTick] = useState(0);
  const [pendingDelete, setPendingDelete] = useState<DocSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const editorRef = useRef<EditorHandle>(null);
  const loadSeqRef = useRef(0);
  const activeIdRef = useRef<string | null>(activeId);
  activeIdRef.current = activeId;
  const docsRef = useRef<DocSummary[] | null>(docs);
  docsRef.current = docs;
  const pendingDeleteRef = useRef<DocSummary | null>(pendingDelete);
  pendingDeleteRef.current = pendingDelete;
  const creatingRef = useRef(creating);
  creatingRef.current = creating;
  const deletingRef = useRef(deleting);
  deletingRef.current = deleting;
  /** Bumped on every change made in this tab, to spot a list response that predates it. */
  const localChangesRef = useRef(0);
  const reportedDeletedRef = useRef<string | null>(null);

  /* -------------------------------------------------------------------------------------------- *
   * Loading documents
   * ------------------------------------------------------------------------------------------ */

  useEffect(() => {
    let cancelled = false;
    setListError(null);
    (async () => {
      try {
        const list = sortSummaries(await api.listDocs());
        if (cancelled) return;
        setDocs(list);
        const stored = readLastDocId();
        const target = list.find((item) => item.id === stored) ?? list[0];
        if (!target) return;
        const seq = loadSeqRef.current + 1;
        loadSeqRef.current = seq;
        setActiveId(target.id);
        setDocLoading(true);
        writeLastDocId(target.id);
        try {
          const full = await api.getDoc(target.id);
          if (cancelled || loadSeqRef.current !== seq) return;
          setDoc(full);
        } catch (error) {
          if (cancelled || loadSeqRef.current !== seq) return;
          setLoadError(errorMessage(error));
        } finally {
          if (!cancelled && loadSeqRef.current === seq) setDocLoading(false);
        }
      } catch (error) {
        if (cancelled) return;
        setDocs([]);
        setListError(errorMessage(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bootstrapTick]);

  async function openDoc(id: string): Promise<void> {
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    setSidebarOpen(false);
    const flushed = await editorRef.current?.flush();
    if (flushed === false || loadSeqRef.current !== seq) {
      if (flushed === false && editorRef.current?.isBlockedByConflict()) {
        toast.error(CONFLICT_BLOCKED_MESSAGE);
      }
      return;
    }
    setActiveId(id);
    setDoc(null);
    setDocLoading(true);
    setLoadError(null);
    writeLastDocId(id);
    try {
      const next = await api.getDoc(id);
      if (loadSeqRef.current !== seq) return;
      setDoc(next);
      setDocLoading(false);
    } catch (error) {
      if (loadSeqRef.current !== seq) return;
      setDocLoading(false);
      if (error instanceof api.ApiError && error.status === 404) {
        const remaining = (docsRef.current ?? []).filter((item) => item.id !== id);
        setDocs(remaining);
        toast.error('That document no longer exists.');
        if (remaining[0]) {
          void openDoc(remaining[0].id);
        } else {
          setActiveId(null);
          setDoc(null);
          writeLastDocId(null);
        }
        return;
      }
      setLoadError(errorMessage(error));
    }
  }

  const handleSelect = (id: string) => {
    if (id === activeIdRef.current && doc) {
      loadSeqRef.current += 1;
      setSidebarOpen(false);
      return;
    }
    void openDoc(id);
  };

  /* -------------------------------------------------------------------------------------------- *
   * Saving metadata, creating and deleting
   * ------------------------------------------------------------------------------------------ */

  const handlePersisted = useCallback((updated: Doc) => {
    localChangesRef.current += 1;
    setDocs((current) => {
      if (!current) return current;
      const exists = current.some((item) => item.id === updated.id);
      const next = exists ? current.map((item) => (item.id === updated.id ? toSummary(updated) : item)) : [toSummary(updated), ...current];
      return sortSummaries(next);
    });
  }, []);

  const handleRestored = useCallback((restored: Doc) => {
    handlePersisted(restored);
    if (activeIdRef.current === restored.id) {
      setDoc(restored);
      setTitleFocusTick((tick) => tick + 1);
    }
    toast.success('Version restored.');
  }, [handlePersisted]);

  const handleCreateRef = useRef<() => Promise<void>>(async () => {});

  async function handleCreate(): Promise<void> {
    if (creatingRef.current) return;
    const seq = loadSeqRef.current;
    creatingRef.current = true;
    setCreating(true);
    setSidebarOpen(false);
    try {
      const flushed = await editorRef.current?.flush();
      if (flushed === false || loadSeqRef.current !== seq) {
        if (flushed === false && editorRef.current?.isBlockedByConflict()) {
          toast.error(CONFLICT_BLOCKED_MESSAGE);
        }
        return;
      }
      const created = await api.createDoc({ title: 'Untitled document', markdown: '' });
      localChangesRef.current += 1;
      setDocs((current) => sortSummaries([toSummary(created), ...(current ?? [])]));
      if (loadSeqRef.current !== seq) return;
      const settled = await editorRef.current?.flush();
      if (settled === false || loadSeqRef.current !== seq) {
        if (settled === false && editorRef.current?.isBlockedByConflict()) {
          toast.error(CONFLICT_BLOCKED_MESSAGE);
        }
        return;
      }
      loadSeqRef.current += 1;
      setActiveId(created.id);
      setDoc(created);
      setDocLoading(false);
      setLoadError(null);
      setListError(null);
      writeLastDocId(created.id);
      setTitleFocusTick((tick) => tick + 1);
      setSidebarOpen(false);
    } catch (error) {
      toast.error(`Couldn't create document: ${errorMessage(error)}`);
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }
  handleCreateRef.current = handleCreate;

  async function handleConfirmDelete(): Promise<void> {
    const target = pendingDeleteRef.current;
    if (!target || deleting) return;
    setDeleting(true);
    const isActive = activeIdRef.current === target.id;
    if (isActive) editorRef.current?.discard();
    try {
      await api.deleteDoc(target.id);
      clearDocDraft(target.id);
      localChangesRef.current += 1;
      const remaining = (docsRef.current ?? []).filter((item) => item.id !== target.id);
      setDocs(remaining);
      toast.success(`Deleted “${displayTitle(target)}”`);
      if (isActive) {
        if (remaining[0]) {
          void openDoc(remaining[0].id);
        } else {
          loadSeqRef.current += 1;
          setActiveId(null);
          setDoc(null);
          setDocLoading(false);
          setLoadError(null);
          writeLastDocId(null);
        }
      }
    } catch (error) {
      if (isActive) editorRef.current?.revive();
      toast.error(`Couldn't delete document: ${errorMessage(error)}`);
    } finally {
      setDeleting(false);
      setPendingDelete(null);
    }
  }

  /* -------------------------------------------------------------------------------------------- *
   * Sync with other tabs (messages) and other devices (checked when this tab regains focus)
   * ------------------------------------------------------------------------------------------ */

  async function refreshList(): Promise<void> {
    if (!docsRef.current || listError) return;
    let list: DocSummary[];
    let changes: number;
    try {
      do {
        changes = localChangesRef.current;
        list = await api.listDocs();
      } while (changes !== localChangesRef.current);
    } catch {
      return; // The next message or focus tries again.
    }
    const remaining = sortSummaries(list);
    setDocs(remaining);

    const id = activeIdRef.current;
    if (!id || deletingRef.current || remaining.some((item) => item.id === id)) return;
    if (editorRef.current?.hasUnsavedEdits()) {
      // Leave the edits on screen so they can be copied elsewhere.
      if (reportedDeletedRef.current !== id) toast.error('This document was deleted in another tab. Copy your unsaved edits before leaving it.');
      reportedDeletedRef.current = id;
      return;
    }
    editorRef.current?.discard();
    clearDocDraft(id);
    toast.info('This document was deleted in another tab.');
    if (remaining[0]) {
      void openDoc(remaining[0].id);
    } else {
      loadSeqRef.current += 1;
      setActiveId(null);
      setDoc(null);
      setDocLoading(false);
      setLoadError(null);
      writeLastDocId(null);
    }
  }
  const refreshListRef = useRef(refreshList);
  refreshListRef.current = refreshList;

  useEffect(() => {
    const unsubscribe = onSync((message) => {
      if (message.type !== 'doc') return;
      void refreshListRef.current();
      if (message.id === activeIdRef.current) void editorRef.current?.sync();
    });
    const onFocus = () => {
      if (document.visibilityState !== 'visible') return;
      void refreshListRef.current();
      void editorRef.current?.sync();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, []);

  const retryBootstrap = () => {
    setDocs(null);
    setListError(null);
    setLoadError(null);
    setDoc(null);
    setActiveId(null);
    setBootstrapTick((tick) => tick + 1);
  };

  /* -------------------------------------------------------------------------------------------- *
   * Global shortcut: Cmd+Option+N / Ctrl+Alt+N → new document (not while the screenshot editor is
   * open). Browsers reserve plain Cmd/Ctrl+N for "New window" and pages can't override it; it is
   * still accepted for the windows that do pass it on (e.g. an installed app).
   * -------------------------------------------------------------------------------------------- */

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      // Option turns N into a dead key on macOS, so match the physical key there. Elsewhere match only
      // the letter: AltGr reports as Ctrl+Alt, and AltGr+N types "ń" or "ñ" on some layouts.
      const isN = event.key.toLowerCase() === 'n' || (event.metaKey && event.altKey && event.code === 'KeyN');
      if (!mod || !isN || event.shiftKey) return;
      if (document.querySelector('[aria-modal="true"]') || document.body.classList.contains('modal-open') || pendingDeleteRef.current) return;
      event.preventDefault();
      void handleCreateRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  /* -------------------------------------------------------------------------------------------- *
   * Render
   * ------------------------------------------------------------------------------------------ */

  let mainContent: ReactNode;
  if (listError) {
    mainContent = (
      <StatePanel
        icon={<CloudOff size={24} />}
        title="Couldn't load your documents"
        message={listError}
        action={
          <button type="button" className="btn btn-primary" onClick={retryBootstrap}>
            Try again
          </button>
        }
      />
    );
  } else if (docs === null || (docLoading && !doc)) {
    mainContent = <EditorSkeleton />;
  } else if (loadError) {
    mainContent = (
      <StatePanel
        icon={<AlertCircle size={24} />}
        title="Couldn't open this document"
        message={loadError}
        action={
          <button type="button" className="btn btn-primary" onClick={() => activeId && void openDoc(activeId)}>
            Try again
          </button>
        }
      />
    );
  } else if (!doc) {
    const isEmpty = docs.length === 0;
    mainContent = (
      <StatePanel
        icon={<FileText size={26} />}
        title={isEmpty ? 'Start your first document' : 'Pick a document'}
        message={
          isEmpty
            ? 'Write in Markdown, drop in screenshots, and annotate or redact them without leaving the page.'
            : 'Choose a document from the sidebar, or create a new one.'
        }
        action={
          isEmpty ? (
            <button type="button" className="btn btn-primary btn-lg" onClick={() => void handleCreateRef.current()}>
              <Plus size={17} aria-hidden="true" /> New document
            </button>
          ) : undefined
        }
      />
    );
  } else {
    mainContent = (
      <Editor
        key={`${doc.id}:${doc.version}`}
        ref={editorRef}
        doc={doc}
        focusTitleTick={titleFocusTick}
        onPersisted={handlePersisted}
        onRestored={handleRestored}
        onOpenSidebar={() => setSidebarOpen(true)}
        sidebarOpen={sidebarOpen}
      />
    );
  }

  return (
    <div className="app-shell">
      <Sidebar
        docs={docs}
        activeId={activeId}
        open={sidebarOpen}
        creating={creating}
        onClose={() => setSidebarOpen(false)}
        onSelect={handleSelect}
        onCreate={() => void handleCreateRef.current()}
        onDelete={(target) => setPendingDelete(target)}
      />

      <div className="main-pane">{mainContent}</div>

      {pendingDelete && (
        <ConfirmDialog
          title="Delete this document?"
          message={`“${displayTitle(pendingDelete)}” will be permanently deleted. This can't be undone.`}
          confirmLabel="Delete document"
          cancelLabel="Cancel"
          danger
          busy={deleting}
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => {
            if (!deleting) setPendingDelete(null);
          }}
        />
      )}

      <Toasts />
    </div>
  );
}

function StatePanel({
  icon,
  title,
  message,
  action,
}: {
  icon: ReactNode;
  title: string;
  message: string;
  action?: ReactNode;
}) {
  return (
    <div className="state-panel">
      <div className="state-card">
        <span className="state-icon" aria-hidden="true">
          {icon}
        </span>
        <h2>{title}</h2>
        <p>{message}</p>
        {action && <div className="state-action">{action}</div>}
      </div>
    </div>
  );
}

function EditorSkeleton() {
  const widths = ['96%', '88%', '93%', '70%', '90%', '84%', '55%'];
  return (
    <div className="editor-pane editor-skeleton" aria-busy="true" aria-label="Loading document">
      <div className="toolbar-wrap">
        <div className="toolbar toolbar-skeleton" aria-hidden="true">
          {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((index) => (
            <span key={index} className="skeleton-chip" />
          ))}
        </div>
      </div>
      <div className="editor-scroll">
        <div className="doc-page" aria-hidden="true">
          <div className="skeleton-line skeleton-title" />
          <div className="skeleton-line skeleton-meta" />
          <div className="skeleton-paragraphs">
            {widths.map((width, index) => (
              <div key={index} className="skeleton-line" style={{ width }} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
