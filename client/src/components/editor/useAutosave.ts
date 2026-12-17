/**
 * Saves the title and content of one document: debounced and serialized saves, a tab-local recovery
 * draft, conflicts with other sessions, and picking up versions saved elsewhere.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Editor as TiptapEditor } from '@tiptap/react';
import * as api from '../../api';
import { errorMessage, type Doc } from '../../types';
import { clearDocDraft, readDocDraft, sameContent, writeDocDraft, type DocContent } from '../../lib/docDraft';
import { replaceDocument } from '../../lib/replaceDocument';
import { notifyThisTab } from '../../lib/tabSync';
import { toast } from '../../lib/toast';

const AUTOSAVE_DELAY_MS = 600;
const MAX_UNCONFIRMED_SAVES = 10;
const DIALOG_RETRY_MS = 1000;

export type SaveState = 'saved' | 'saving' | 'error';

export type EditorHandle = {
  /** Wait for pending uploads and report whether the latest edits were saved. */
  flush: () => Promise<boolean>;
  /** True while a recovered draft or a save conflict is blocking every save attempt. */
  isBlockedByConflict: () => boolean;
  /** True while this tab holds edits that the server has not confirmed. */
  hasUnsavedEdits: () => boolean;
  /** Pick up a newer version saved by another tab or device. */
  sync: () => Promise<void>;
  /** Cancel the pending autosave and skip the flush-on-unmount (used before deleting this doc). */
  discard: () => void;
  /** Undo `discard()` when the delete did not go through. */
  revive: () => void;
};

type Options = {
  doc: Doc;
  editorRef: RefObject<TiptapEditor | null>;
  /** Uploads still running; a full flush waits for them because each one changes the document. */
  pendingUploadsRef: RefObject<Set<Promise<void>>>;
  onPersisted: (doc: Doc) => void;
  /** The content was replaced by a server copy rather than edited by the user. */
  onReplaced: (editor: TiptapEditor) => void;
};

export function useAutosave({ doc, editorRef, pendingUploadsRef, onPersisted, onReplaced }: Options) {
  const [storedDraft] = useState(() => readDocDraft(doc.id));
  const draft = storedDraft && !sameContent(storedDraft, doc) ? storedDraft : undefined;
  const [recoveryConflict, setRecoveryConflict] = useState(Boolean(draft && draft.baseVersion !== doc.version
    && !(draft.pending && sameContent(draft.pending, doc))));
  const [title, setTitle] = useState(draft?.title ?? doc.title);
  const [saveState, setSaveState] = useState<SaveState>(draft ? 'saving' : 'saved');
  /** The server copy offered by the conflict banner; null until a fresh one has loaded. */
  const [serverDoc, setServerDoc] = useState<Doc | null>(recoveryConflict ? doc : null);
  const [serverDocFailed, setServerDocFailed] = useState(false);

  const titleValueRef = useRef(title);
  titleValueRef.current = title;
  const dirtyRef = useRef(Boolean(draft));
  const conflictRef = useRef(recoveryConflict);
  const versionRef = useRef(recoveryConflict && draft ? draft.baseVersion : doc.version);
  const lastAttemptRef = useRef<DocContent | undefined>(draft?.pending);
  /** Contents sent since the last confirmed save. One may have been stored without a response. */
  const unconfirmedRef = useRef<DocContent[]>(draft?.pending ? [draft.pending] : []);
  /** Set when a save replaces another session's work, which must stay in version history. */
  const keepPreviousRef = useRef(false);
  const hasDraftCopyRef = useRef(Boolean(draft));
  const timerRef = useRef<number | null>(null);
  const savingPromiseRef = useRef<Promise<boolean> | null>(null);
  const suppressRef = useRef(false);
  const onPersistedRef = useRef(onPersisted);
  onPersistedRef.current = onPersisted;
  const onReplacedRef = useRef(onReplaced);
  onReplacedRef.current = onReplaced;

  const preserveDraft = useCallback((content?: DocContent) => {
    if (suppressRef.current) return true;
    try {
      const editor = editorRef.current;
      const current = content ?? (editor && !editor.isDestroyed
        ? { title: titleValueRef.current, markdown: editor.getMarkdown() }
        : undefined);
      if (current) {
        hasDraftCopyRef.current = writeDocDraft(doc.id, {
          ...current, baseVersion: versionRef.current, pending: lastAttemptRef.current,
        });
        return hasDraftCopyRef.current;
      }
    } catch {
      // The normal save path reports Markdown serialization failures.
    }
    return false;
  }, [doc.id]);

  const loadServerDoc = useCallback(async (): Promise<Doc | null> => {
    setServerDocFailed(false);
    try {
      return await api.getDoc(doc.id);
    } catch {
      setServerDocFailed(true);
      return null;
    }
  }, [doc.id]);

  const flush = useCallback(
    async (force = false): Promise<boolean> => {
      for (;;) {
        if (force && timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        if (suppressRef.current) return true;
        if (conflictRef.current) {
          preserveDraft();
          return false;
        }

        const inFlight = savingPromiseRef.current;
        if (inFlight) {
          if (!(await inFlight)) return false;
          if (!force && timerRef.current !== null) return true;
          continue;
        }
        if (!dirtyRef.current) return true;

        const editor = editorRef.current;
        if (!editor || editor.isDestroyed) {
          setSaveState('error');
          return false;
        }

        dirtyRef.current = false;
        setSaveState('saving');
        const title = titleValueRef.current;

        let adopted = false;
        const task = (async () => {
          try {
            const payload = { title, markdown: editor.getMarkdown(), expectedVersion: versionRef.current };
            preserveDraft(payload);
            lastAttemptRef.current = payload;
            unconfirmedRef.current = [...unconfirmedRef.current, { title, markdown: payload.markdown }].slice(-MAX_UNCONFIRMED_SAVES);
            const updated = await api.updateDoc(doc.id, { ...payload, keepPrevious: keepPreviousRef.current || undefined });
            keepPreviousRef.current = false;
            versionRef.current = updated.version;
            lastAttemptRef.current = undefined;
            unconfirmedRef.current = [];
            if (!suppressRef.current) onPersistedRef.current(updated);
            if (dirtyRef.current) {
              preserveDraft();
            } else {
              clearDocDraft(doc.id);
              hasDraftCopyRef.current = false;
              setSaveState('saved');
            }
            return true;
          } catch (error) {
            dirtyRef.current = true;
            if (error instanceof api.ApiError && error.status === 409) {
              const fresh = await loadServerDoc();
              if (fresh && unconfirmedRef.current.some((sent) => sameContent(sent, fresh))) {
                // Our own earlier save reached the server but its response was lost. Continue from
                // that version; the loop below saves anything newer.
                versionRef.current = fresh.version;
                lastAttemptRef.current = undefined;
                unconfirmedRef.current = [];
                if (!suppressRef.current) onPersistedRef.current(fresh);
                adopted = true;
                return true;
              }
              // Another tab or session saved this document in the meantime. Never overwrite their
              // work: raise the recovery banner and stop autosaving until the user picks a version.
              setSaveState('error');
              conflictRef.current = true;
              setServerDoc(fresh);
              setRecoveryConflict(true);
              return false;
            }
            setSaveState('error');
            if (suppressRef.current) return false;
            toast.error(`Couldn't save “${title.trim() || 'Untitled document'}”: ${errorMessage(error)}`);
            return false;
          }
        })();
        savingPromiseRef.current = task;
        const saved = await task;
        if (savingPromiseRef.current === task) savingPromiseRef.current = null;

        if (adopted) continue;
        if (!saved || !force) return saved;
      }
    },
    [doc.id, loadServerDoc, preserveDraft],
  );

  const markDirty = useCallback(() => {
    dirtyRef.current = true;
    setSaveState('saving');
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flush(false);
    }, AUTOSAVE_DELAY_MS);
  }, [flush]);

  const markDirtyRef = useRef(markDirty);
  markDirtyRef.current = markDirty;

  const syncTimerRef = useRef<number | null>(null);

  const sync = useCallback(async (duringDialog = false): Promise<void> => {
    if (suppressRef.current) return;
    let fresh: Doc;
    try {
      fresh = await api.getDoc(doc.id);
    } catch {
      return; // The next message, focus or save tries again.
    }
    // A save in progress settles first: it either includes this version or reports a conflict.
    while (savingPromiseRef.current) await savingPromiseRef.current;

    const editor = editorRef.current;
    if (!editor || editor.isDestroyed || !editor.markdown || suppressRef.current) return;
    if (conflictRef.current) {
      setServerDocFailed(false);
      setServerDoc((current) => (current && current.version >= fresh.version ? current : fresh));
      return;
    }
    if (fresh.version <= versionRef.current) return;
    if (dirtyRef.current) {
      // Saving now is rejected as outdated, which keeps these edits and raises the conflict banner.
      await flush(true);
      return;
    }
    if (!duringDialog && document.querySelector('[aria-modal="true"]')) {
      // Changing the document could close a screenshot that is being edited.
      if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = window.setTimeout(() => void sync(), DIALOG_RETRY_MS);
      return;
    }

    const parsed = editor.markdown.parse(fresh.markdown);
    if (!parsed.content?.length) parsed.content = [{ type: 'paragraph' }];
    const transaction = replaceDocument(editor.state, editor.schema.nodeFromJSON(parsed));
    if (transaction) {
      // Not an edit by this user: do not save it, make it undoable or add links to it.
      transaction.setMeta('preventUpdate', true).setMeta('addToHistory', false).setMeta('preventAutolink', true);
      editor.view.dispatch(transaction);
      onReplacedRef.current(editor);
    }
    titleValueRef.current = fresh.title;
    setTitle(fresh.title);
    versionRef.current = fresh.version;
    // A restore in another tab can change screenshot edits too.
    notifyThisTab({ type: 'image' });
  }, [doc.id, flush]);

  useEffect(() => () => {
    if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
  }, []);

  /** A saved screenshot edit is recorded by saving the document on top of its latest version. */
  const handleScreenshotEdited = useCallback(async () => {
    await sync(true);
    markDirtyRef.current();
  }, [sync]);

  const flushPending = useCallback(async () => {
    while (!suppressRef.current) {
      if (pendingUploadsRef.current.size) await Promise.all(pendingUploadsRef.current);
      if (!(await flush(true))) return false;
      if (!dirtyRef.current && !pendingUploadsRef.current.size) return true;
    }
    return true;
  }, [flush]);

  const handle = useMemo<EditorHandle>(
    () => ({
      flush: flushPending,
      isBlockedByConflict: () => conflictRef.current,
      hasUnsavedEdits: () => dirtyRef.current || savingPromiseRef.current !== null || pendingUploadsRef.current.size > 0,
      sync: () => sync(),
      discard() {
        suppressRef.current = true;
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
      },
      revive() {
        suppressRef.current = false;
        if (dirtyRef.current) markDirtyRef.current();
      },
    }),
    [flushPending, sync],
  );

  // Save a recovery copy synchronously before an unload can interrupt the request.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (suppressRef.current) return;
      const hasUnprotectedChanges = dirtyRef.current ? !preserveDraft() : savingPromiseRef.current && !hasDraftCopyRef.current;
      if (hasUnprotectedChanges) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    const flushIfDirty = () => {
      if (!dirtyRef.current) return;
      preserveDraft();
      if (!conflictRef.current) void flush(true);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushIfDirty();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', flushIfDirty);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', flushIfDirty);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [flush, preserveDraft]);

  // App waits for the save before navigating away from a mounted editor.
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  // Cmd/Ctrl+S forces an immediate save.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void flush(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [flush]);

  useEffect(() => {
    if (storedDraft && !draft) clearDocDraft(doc.id);
  }, [doc.id, storedDraft, draft]);

  const isDiscarded = useCallback(() => suppressRef.current, []);

  function changeTitle(next: string) {
    titleValueRef.current = next;
    setTitle(next);
    markDirty();
  }

  /** Saves a recovered draft once the editor has loaded it. */
  function resumeDraft() {
    if (draft && !conflictRef.current) markDirty();
  }

  function keepDraft() {
    if (!serverDoc) return;
    // Overwriting the server is now safe: expectedVersion matches the server's current version.
    versionRef.current = serverDoc.version;
    keepPreviousRef.current = true;
    lastAttemptRef.current = undefined;
    unconfirmedRef.current = [];
    conflictRef.current = false;
    setRecoveryConflict(false);
    setServerDoc(null);
    void flush(true);
  }

  function takeServerCopy() {
    const server = serverDoc;
    const editor = editorRef.current;
    if (!editor || !server) return;
    editor.commands.setContent(server.markdown, { contentType: 'markdown', emitUpdate: false });
    onReplacedRef.current(editor);
    titleValueRef.current = server.title;
    setTitle(server.title);
    dirtyRef.current = false;
    conflictRef.current = false;
    lastAttemptRef.current = undefined;
    unconfirmedRef.current = [];
    versionRef.current = server.version;
    keepPreviousRef.current = false;
    hasDraftCopyRef.current = false;
    setRecoveryConflict(false);
    setServerDoc(null);
    setSaveState('saved');
    clearDocDraft(doc.id);
  }

  return {
    title,
    changeTitle,
    /** What the editor opens with: the recovered draft when there is one. */
    initialMarkdown: draft?.markdown ?? doc.markdown,
    resumeDraft,
    saveState,
    markDirty,
    retry: () => void flush(true),
    handle,
    handleScreenshotEdited,
    isDiscarded,
    conflict: {
      active: recoveryConflict,
      serverDoc,
      loadFailed: serverDocFailed,
      keepDraft,
      takeServerCopy,
      reload: () => void loadServerDoc().then(setServerDoc),
    },
  };
}
