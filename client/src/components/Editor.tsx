import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { EditorContent, ReactNodeViewRenderer, useEditor, type Editor as TiptapEditor } from '@tiptap/react';
import { Extension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Code from '@tiptap/extension-code';
import Blockquote from '@tiptap/extension-blockquote';
import Link from '@tiptap/extension-link';
import { Placeholder } from '@tiptap/extensions';
import { Table, TableRow, TableHeader, TableCell } from '@tiptap/extension-table';
import { TaskList } from '@tiptap/extension-list';
import type { EditorView } from '@tiptap/pm/view';
import type { Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { AlertCircle, Check, Copy, ExternalLink, History, Loader2, Unlink } from 'lucide-react';
import { common, createLowlight } from 'lowlight';
import * as api from '../api';
import { errorMessage, type Doc, type ImageUpload } from '../types';
import { countWords } from '../lib/time';
import { clearDocDraft, readDocDraft, sameContent, writeDocDraft, type DocContent } from '../lib/docDraft';
import { replaceDocument } from '../lib/replaceDocument';
import { notifyThisTab } from '../lib/tabSync';
import { toast } from '../lib/toast';
import { Image } from '../extensions/Image';
import {
  FolioListItem,
  FolioMarkdown,
  FolioOrderedList,
  FolioParagraph,
  FolioTaskItem,
  codeBlockMarkdown,
  linkMarkdown,
} from '../extensions/markdown';
import { stickyCodePlugin } from '../extensions/stickyCode';
import Toolbar from './Toolbar';
import ExportControl from './ExportControl';
import CodeBlockView from './CodeBlockView';
import VersionHistory from './VersionHistory';

const AUTOSAVE_DELAY_MS = 600;
const MAX_UNCONFIRMED_SAVES = 10;
const DIALOG_RETRY_MS = 1000;
const ACCEPTED_IMAGES = 'image/png,image/jpeg,image/webp,image/gif';
const IMAGE_FILE_PATTERN = /\.(png|jpe?g|webp|gif)$/i;

type SaveState = 'saved' | 'saving' | 'error';
type ImagePosition = { from: number; to: number };
type ImagePositionChange = { id: symbol; position?: ImagePosition };

const imagePositionsKey = new PluginKey<Map<symbol, ImagePosition>>('imageUploadPositions');
const ImageUploadPositions = Extension.create({
  name: 'imageUploadPositions',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: imagePositionsKey,
      state: {
        init: () => new Map<symbol, ImagePosition>(),
        apply(transaction, positions) {
          const change = transaction.getMeta(imagePositionsKey) as ImagePositionChange | undefined;
          if (!change && (!transaction.docChanged || positions.size === 0)) return positions;
          const next = new Map<symbol, ImagePosition>();
          for (const [id, position] of positions) {
            const from = transaction.mapping.map(position.from, 1);
            const to = position.from === position.to ? from : Math.max(from, transaction.mapping.map(position.to, -1));
            next.set(id, { from, to });
          }
          if (change?.position) next.set(change.id, change.position);
          else if (change) next.delete(change.id);
          return next;
        },
      },
    })];
  },
});

function trackImagePosition(view: EditorView, position: ImagePosition): symbol {
  const id = Symbol();
  view.dispatch(view.state.tr.setMeta(imagePositionsKey, { id, position } satisfies ImagePositionChange));
  return id;
}

function clearImagePosition(view: EditorView, id: symbol): void {
  if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(imagePositionsKey, { id } satisfies ImagePositionChange));
}

/** State for the small link-action chip that appears when a link in the document is clicked. */
type LinkChip = {
  href: string;
  /** ProseMirror range covering the link text, used by "Remove link". */
  range: { from: number; to: number };
  /** Position relative to the scrolling .doc-page, so the chip moves with the content. */
  top: number;
  left: number;
};

/** Middle-truncates long URLs for the chip's label. */
function displayHref(href: string): string {
  if (href.length <= 48) return href;
  return `${href.slice(0, 28)}…${href.slice(-18)}`;
}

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

type EditorProps = {
  doc: Doc;
  /** Incrementing counter: when it changes (and is > 0) the title input is focused and selected. */
  focusTitleTick: number;
  onPersisted: (doc: Doc) => void;
  onRestored: (doc: Doc) => void;
  onOpenSidebar: () => void;
  sidebarOpen: boolean;
};

/* ---------------------------------------------------------------------------------------------- *
 * Code should never be spellchecked: red squiggles under identifiers and tokens are pure noise.
 * The `spellcheck` attribute is inherited in the DOM, so rendering `spellcheck="false"` on code
 * blocks and inline code turns checking off for exactly those subtrees while prose keeps it.
 * ---------------------------------------------------------------------------------------------- */

const lowlight = createLowlight(common);

const HighlightedCodeBlock = CodeBlockLowlight.extend({
  ...codeBlockMarkdown,
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView, { contentDOMElementTag: 'code' });
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      spellcheck: {
        default: false,
        renderHTML: () => ({ spellcheck: 'false' }),
      },
    };
  },
}).configure({
  lowlight: {
    ...lowlight,
    // Keep untagged blocks and unknown languages as plain text.
    highlightAuto: () => ({ children: [] }),
  },
});

/**
 * `inclusive: false` keeps typing at a code boundary outside the mark: with the stock mark, a
 * caret placed between inline code and a following character (e.g. "`Ref #123`") inherits the
 * code mark from stored marks, so every keystroke was appended *inside* the code instead of
 * producing plain text — there was no way to write between the code and the closing paren.
 * `stickyCodePlugin` keeps an explicit toggle active for more than the first typed character.
 */
const NoSpellCode = Code.extend({
  inclusive: false,
  // Markdown allows bold or linked code. The stock mark excludes every other mark, so editing such
  // text would silently drop its formatting.
  excludes: 'code',
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), stickyCodePlugin()];
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      spellcheck: {
        default: false,
        renderHTML: () => ({ spellcheck: 'false' }),
      },
    };
  },
});

/**
 * Stock blockquotes trap the caret: pressing Enter at the end only adds another paragraph
 * *inside* the quote, so normal text can never follow it. TipTap 3's blockquote still has no
 * native Enter-escape (its only keyboard shortcuts are Mod-Shift-b and Backspace), so we keep
 * supplying it here. Pressing Enter on an empty quoted paragraph lifts it out of the quote,
 * matching the standard Notion/GitHub flow: type the quote, Enter, Enter, keep writing below it.
 */
const ExitableBlockquote = Blockquote.extend({
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      Enter: () => {
        const { selection } = this.editor.state;
        const { $from, empty } = selection;
        if (
          !empty ||
          $from.parent.type.name !== 'paragraph' ||
          $from.parent.content.size !== 0 ||
          $from.node(-1)?.type.name !== 'blockquote'
        ) {
          return false;
        }
        return this.editor.chain().focus().toggleBlockquote().run();
      },
    };
  },
});

/**
 * Serializes the editor content to Markdown via the official `@tiptap/markdown` extension. This is
 * marked-based and handles tables, task lists, code blocks, blockquotes and our custom image node
 * through each extension's `renderMarkdown` config.
 */
function getMarkdown(editor: TiptapEditor): string {
  return editor.getMarkdown();
}

function extractImageFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files: File[] = [];
  if (data.items && data.items.length > 0) {
    for (const item of Array.from(data.items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }
  if (files.length === 0 && data.files) {
    for (const file of Array.from(data.files)) {
      if (file.type.startsWith('image/')) files.push(file);
    }
  }
  return files;
}

function altFromFilename(filename: string): string {
  return filename
    .replace(/\.[^.]+$/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Main document surface: borderless title input + TipTap WYSIWYG editor + debounced autosave.
 * One instance is mounted per document (keyed by doc id in App), so pending saves flush on switch.
 */
const Editor = forwardRef<EditorHandle, EditorProps>(function Editor(
  { doc, focusTitleTick, onPersisted, onRestored, onOpenSidebar, sidebarOpen },
  ref,
) {
  const [storedDraft] = useState(() => readDocDraft(doc.id));
  const draft = storedDraft && !sameContent(storedDraft, doc) ? storedDraft : undefined;
  const [recoveryConflict, setRecoveryConflict] = useState(Boolean(draft && draft.baseVersion !== doc.version
    && !(draft.pending && sameContent(draft.pending, doc))));
  const [title, setTitle] = useState(draft?.title ?? doc.title);
  const [saveState, setSaveState] = useState<SaveState>(draft ? 'saving' : 'saved');
  /** The server copy offered by the conflict banner; null until a fresh one has loaded. */
  const [serverDoc, setServerDoc] = useState<Doc | null>(recoveryConflict ? doc : null);
  const [serverDocFailed, setServerDocFailed] = useState(false);
  const [wordCount, setWordCount] = useState(0);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  /** Floating Open/Copy/Remove chip shown when a link inside the document is clicked. */
  const [linkChip, setLinkChip] = useState<LinkChip | null>(null);

  const titleRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editorInstanceRef = useRef<TiptapEditor | null>(null);
  const pageRef = useRef<HTMLElement>(null);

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
  const pendingUploadsRef = useRef(new Set<Promise<void>>());
  const pickerPositionRef = useRef<symbol | null>(null);

  /* -------------------------------------------------------------------------------------------- *
   * Autosave engine: 600 ms debounce, serialized saves, flush on navigation or page hide
   * ------------------------------------------------------------------------------------------ */

  const preserveDraft = useCallback((content?: DocContent) => {
    if (suppressRef.current) return true;
    try {
      const editor = editorInstanceRef.current;
      const current = content ?? (editor && !editor.isDestroyed
        ? { title: titleValueRef.current, markdown: getMarkdown(editor) }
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

        const editor = editorInstanceRef.current;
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
            const payload = { title, markdown: getMarkdown(editor), expectedVersion: versionRef.current };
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

    const editor = editorInstanceRef.current;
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
      setWordCount(countWords(editor.getText()));
      setLinkChip(null);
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

  useImperativeHandle(
    ref,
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

  /* -------------------------------------------------------------------------------------------- *
   * Image insertion: toolbar picker, paste and drag-drop all funnel into uploadFiles()
   * ------------------------------------------------------------------------------------------ */

  const uploadFilesRef = useRef<(files: File[], id: symbol, view: EditorView) => void>(() => {});

  const uploadFiles = useCallback(async (files: File[], id: symbol): Promise<void> => {
    const images = files.filter((file) => file.type.startsWith('image/') || IMAGE_FILE_PATTERN.test(file.name));
    if (images.length === 0) {
      toast.error('Only image files (PNG, JPG, WebP, or GIF) can be inserted.');
      return;
    }
    setUploadingCount((count) => count + images.length);
    const uploaded: ImageUpload[] = [];
    let inserted = false;
    try {
      const results = await Promise.allSettled(images.map((file) => api.uploadImage(file)));
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          uploaded.push(result.value);
        } else {
          toast.error(`Couldn't upload “${images[index]?.name || 'image'}”: ${errorMessage(result.reason)}`);
        }
      });
      if (uploaded.length === 0) return;

      const instance = editorInstanceRef.current;
      if (!instance || instance.isDestroyed || suppressRef.current) return;
      const position = imagePositionsKey.getState(instance.state)?.get(id);
      if (!position) return;
      const nodes = uploaded.map((image) => ({
        type: 'image',
        attrs: { src: `/api/images/${image.id}`, alt: altFromFilename(image.filename) },
      }));
      const before = instance.state.doc;
      inserted = instance.commands.insertContentAt(position, nodes, { updateSelection: false }) && instance.state.doc !== before;
      if (!inserted) toast.error('Could not insert the uploaded images.');
    } catch (error) {
      toast.error(`Could not insert the uploaded images: ${errorMessage(error)}`);
    } finally {
      if (!inserted) void Promise.allSettled(uploaded.map(({ id }) => api.deleteImage(id)));
      setUploadingCount((count) => Math.max(0, count - images.length));
    }
  }, []);

  const startUpload = useCallback((files: File[], id: symbol, view: EditorView) => {
    const task = uploadFiles(files, id).finally(() => {
      pendingUploadsRef.current.delete(task);
      clearImagePosition(view, id);
    });
    pendingUploadsRef.current.add(task);
  }, [uploadFiles]);
  uploadFilesRef.current = startUpload;

  /* -------------------------------------------------------------------------------------------- *
   * TipTap editor
   * ------------------------------------------------------------------------------------------ */

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        // Replaced by the NoSpell* variants below (same nodes, plus spellcheck="false").
        codeBlock: false,
        code: false,
        // Replaced by ExitableBlockquote (same node, plus Enter-escape behavior).
        blockquote: false,
        // Link is configured separately below with app-specific options; avoid a duplicate.
        link: false,
        // Replaced by the Folio* variants, which survive a Markdown round trip.
        paragraph: false,
        listItem: false,
        orderedList: false,
        // Not present in v2 and unused here — keep the schema/markdown surface identical to v2.
        underline: false,
        // v2 StarterKit had no trailing node. A trailing empty paragraph would add a trailing
        // "\n\n" on serialize and break markdown round-trip for docs ending in a blockquote/table.
        trailingNode: false,
      }),
      FolioParagraph,
      FolioListItem,
      FolioOrderedList,
      ExitableBlockquote,
      HighlightedCodeBlock,
      NoSpellCode,
      Link.extend(linkMarkdown).configure({
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
      }),
      Placeholder.configure({
        placeholder: 'Start writing — or drop a screenshot right here…',
      }),
      Table.configure({ resizable: false, renderWrapper: true }),
      TableRow,
      TableHeader,
      TableCell,
      TaskList,
      FolioTaskItem.configure({ nested: true }),
      // Saving the document records the screenshot edit as its own version.
      Image.configure({ onEdited: () => void handleScreenshotEdited() }),
      ImageUploadPositions,
      FolioMarkdown,
    ],
    [handleScreenshotEdited],
  );

  const editor = useEditor({
    extensions,
    content: draft?.markdown ?? doc.markdown,
    contentType: 'markdown',
    immediatelyRender: false,
    // The toolbar reads the selection and active marks while rendering.
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: {
        class: 'tiptap',
        'aria-label': 'Document content',
        spellcheck: 'true',
      },
      handlePaste: (view: EditorView, event: ClipboardEvent): boolean => {
        const files = extractImageFiles(event.clipboardData);
        if (files.length === 0) return false;
        event.preventDefault();
        const from = view.state.selection.from;
        uploadFilesRef.current(files, trackImagePosition(view, { from, to: from }), view);
        return true;
      },
      handleDrop: (view: EditorView, event: DragEvent, _slice: Slice, moved: boolean): boolean => {
        if (moved) return false;
        const files = extractImageFiles(event.dataTransfer);
        if (files.length === 0) return false;
        event.preventDefault();
        const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
        const position = coords ? coords.pos : view.state.selection.from;
        uploadFilesRef.current(files, trackImagePosition(view, { from: position, to: position }), view);
        return true;
      },
      handleDOMEvents: {
        dragover: (_view: EditorView, event: DragEvent): boolean => {
          if (event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files')) {
            event.preventDefault();
          }
          return false;
        },
      },
    },
    onCreate: ({ editor: instance }) => {
      setWordCount(countWords(instance.getText()));
      if (draft && !conflictRef.current) markDirtyRef.current();
    },
    onUpdate: ({ editor: instance }) => {
      setWordCount(countWords(instance.getText()));
      markDirtyRef.current();
    },
  });

  useEffect(() => {
    editorInstanceRef.current = editor;
    if (editor) setWordCount(countWords(editor.getText()));
  }, [editor]);

  useEffect(() => {
    if (storedDraft && !draft) clearDocDraft(doc.id);
  }, [doc.id, storedDraft, draft]);

  function keepRecoveredDraft() {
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

  function useServerCopy() {
    const server = serverDoc;
    if (!editor || !server) return;
    editor.commands.setContent(server.markdown, { contentType: 'markdown', emitUpdate: false });
    setWordCount(countWords(editor.getText()));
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

  /* -------------------------------------------------------------------------------------------- *
   * Link interaction: clicking a link shows an Open/Copy/Remove chip; ⌘/Ctrl+Click opens directly
   * ------------------------------------------------------------------------------------------ */

  const openLinkHref = useCallback((href: string) => {
    window.open(href, '_blank', 'noopener,noreferrer');
    setLinkChip(null);
  }, []);

  const copyLinkHref = useCallback(async (href: string) => {
    try {
      await navigator.clipboard.writeText(href);
      toast.success('Link copied');
    } catch {
      toast.error('Could not copy the link');
    }
  }, []);

  const removeChipLink = useCallback(() => {
    const chip = linkChip;
    const editor = editorInstanceRef.current;
    if (!chip || !editor) return;
    editor.chain().focus().setTextSelection({ from: chip.range.from, to: chip.range.to }).unsetLink().run();
    setLinkChip(null);
  }, [linkChip]);

  const handleContentClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const anchor = (event.target as HTMLElement).closest('a');
      if (!anchor) {
        setLinkChip(null);
        return;
      }
      const editor = editorInstanceRef.current;
      const page = pageRef.current;
      if (!editor) return;
      event.preventDefault();
      const href = anchor.getAttribute('href') ?? '';
      if ((event.metaKey || event.ctrlKey) && href) {
        window.open(href, '_blank', 'noopener,noreferrer');
        setLinkChip(null);
        return;
      }
      let range: LinkChip['range'] = { from: 0, to: 0 };
      try {
        const view = editor.view;
        const from = view.posAtDOM(anchor, 0);
        const to = view.posAtDOM(anchor, anchor.childNodes.length);
        range = { from: Math.min(from, to), to: Math.max(from, to) };
      } catch {
        // Anchor outside the editable tree (e.g. inside a node view) — Remove falls back to the cursor.
      }
      if (!page) return;
      const anchorRect = anchor.getBoundingClientRect();
      const pageRect = page.getBoundingClientRect();
      setLinkChip({
        href,
        range,
        top: anchorRect.bottom - pageRect.top + 6,
        left: Math.max(0, anchorRect.left - pageRect.left),
      });
    },
    [],
  );

  /**
   * Clicking the empty page area below the content. When the document ends with a block that
   * isn't a paragraph (a trailing blockquote has `margin-bottom: 0`, so there is nothing below
   * it to click into), the click would otherwise do nothing and the caret stays stuck inside
   * that block. Instead, put the caret in a fresh paragraph at the very end, so normal text can
   * follow the block.
   */
  const handlePageClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    const editor = editorInstanceRef.current;
    if (!editor) return;
    // Only the page's own padding below the content — clicks landing on the title, chips or
    // content itself have other targets (or sit above the content's bottom edge).
    if (event.target !== event.currentTarget) return;
    if (event.clientY <= editor.view.dom.getBoundingClientRect().bottom) return;
    event.preventDefault();
    editor
      .chain()
      .command(({ tr, dispatch }) => {
        const last = tr.doc.lastChild;
        if (!dispatch || !last || last.type.name === 'paragraph') return true;
        const paragraphType = tr.doc.type.schema.nodes.paragraph;
        if (!paragraphType) return true;
        tr.insert(tr.doc.content.size, paragraphType.create());
        return true;
      })
      .focus('end', { scrollIntoView: true })
      .run();
  }, []);

  useEffect(() => {
    if (!linkChip) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setLinkChip(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [linkChip]);

  // A different document means the old chip's geometry is stale.
  useEffect(() => {
    setLinkChip(null);
  }, [doc.id]);

  /* -------------------------------------------------------------------------------------------- *
   * Title + file picker handlers
   * ------------------------------------------------------------------------------------------ */

  useEffect(() => {
    if (focusTitleTick <= 0) return;
    const input = titleRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [focusTitleTick]);

  const handleTitleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const next = event.target.value;
    titleValueRef.current = next;
    setTitle(next);
    markDirty();
  };

  const handleTitleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      editor?.commands.focus('start');
    }
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    const id = pickerPositionRef.current;
    pickerPositionRef.current = null;
    if (!id || !editor) return;
    if (files.length > 0) startUpload(files, id, editor.view);
    else clearImagePosition(editor.view, id);
  };

  const clearPickerPosition = useCallback(() => {
    if (pickerPositionRef.current && editor) clearImagePosition(editor.view, pickerPositionRef.current);
    pickerPositionRef.current = null;
  }, [editor]);

  useEffect(() => {
    const input = fileInputRef.current;
    input?.addEventListener('cancel', clearPickerPosition);
    return () => input?.removeEventListener('cancel', clearPickerPosition);
  }, [clearPickerPosition]);

  const handlePickImages = () => {
    if (!editor || !fileInputRef.current) return;
    clearPickerPosition();
    const { from, to } = editor.state.selection;
    pickerPositionRef.current = trackImagePosition(editor.view, { from, to });
    fileInputRef.current.click();
  };

  const uploading = uploadingCount > 0;

  const saveIndicator =
    recoveryConflict ? (
      <span className="save-indicator">Recovered draft</span>
    ) : saveState === 'error' ? (
      <button type="button" className="save-indicator is-error" onClick={() => void flush(true)} title="Retry saving">
        <AlertCircle size={14} aria-hidden="true" /> Couldn&apos;t save · Retry
      </button>
    ) : saveState === 'saving' ? (
      <span className="save-indicator">
        <Loader2 size={14} className="spin" aria-hidden="true" /> Saving…
      </span>
    ) : (
      <span className="save-indicator is-saved">
        <Check size={14} aria-hidden="true" /> Saved
      </span>
    );

  return (
    <div className="editor-pane">
      <Toolbar
        editor={editor}
        uploading={uploading}
        onPickImages={handlePickImages}
        onOpenSidebar={onOpenSidebar}
        sidebarOpen={sidebarOpen}
        rightSlot={
          <>
            <button type="button" className="tb-btn" aria-label="Version history" aria-haspopup="dialog" title="Version history" disabled={!editor} onClick={() => setHistoryOpen(true)}>
              <History size={17} aria-hidden="true" />
            </button>
            <ExportControl docId={doc.id} save={flushPending} blocked={() => conflictRef.current} />
            <span className="save-slot" aria-live="polite" title="Changes are saved automatically">
              {saveIndicator}
            </span>
          </>
        }
      />
      {historyOpen && (
        <VersionHistory
          docId={doc.id}
          extensions={extensions}
          save={flushPending}
          onClose={() => setHistoryOpen(false)}
          onRestored={onRestored}
        />
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPTED_IMAGES}
        multiple
        hidden
        onChange={handleFileInputChange}
        tabIndex={-1}
        aria-hidden="true"
      />

      <div className="editor-scroll">
        <main className="doc-page" ref={pageRef} onClick={handlePageClick}>
          {recoveryConflict && (
            <section className="draft-recovery" aria-label="Recovered draft">
              <p>
                {serverDoc === doc
                  ? 'A newer copy is on the server. Your recovered draft is open here.'
                  : 'This document changed on the server while you were editing. Your latest edits are open here.'}
                {serverDocFailed && ' The server copy could not be loaded.'}
              </p>
              <div>
                <button type="button" className="btn btn-primary btn-sm" onClick={keepRecoveredDraft} disabled={!editor || !serverDoc}>Save draft</button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={useServerCopy} disabled={!editor || !serverDoc}>Use server copy</button>
                {serverDocFailed && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadServerDoc().then(setServerDoc)}>Try again</button>
                )}
              </div>
            </section>
          )}
          <input
            ref={titleRef}
            className="doc-title"
            value={title}
            onChange={handleTitleChange}
            onKeyDown={handleTitleKeyDown}
            placeholder="Untitled document"
            aria-label="Document title"
            spellCheck={false}
            autoComplete="off"
          />
          <div className="doc-meta">
            <span>
              {wordCount} {wordCount === 1 ? 'word' : 'words'}
            </span>
            <span className="dot-sep">·</span>
            <span>{Math.max(1, Math.ceil(wordCount / 220))} min read</span>
            <span className="doc-meta-extra">· Click any screenshot to edit it</span>
          </div>

          <div className="doc-content-host" onClickCapture={handleContentClick}>
            <EditorContent editor={editor} className="doc-content" />
          </div>

          {linkChip && (
            <div
              className="link-chip"
              style={{ top: linkChip.top, left: linkChip.left }}
              role="group"
              aria-label="Link actions"
            >
              <span className="link-chip-url" title={linkChip.href}>
                {displayHref(linkChip.href)}
              </span>
              <button
                type="button"
                className="link-chip-btn"
                title="Open link (⌘Click)"
                aria-label="Open link"
                onClick={() => openLinkHref(linkChip.href)}
              >
                <ExternalLink size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="link-chip-btn"
                title="Copy link"
                aria-label="Copy link"
                onClick={() => void copyLinkHref(linkChip.href)}
              >
                <Copy size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="link-chip-btn"
                title="Remove link"
                aria-label="Remove link"
                onClick={removeChipLink}
              >
                <Unlink size={13} aria-hidden="true" />
              </button>
            </div>
          )}

          {uploading && (
            <div className="upload-chip" role="status">
              <Loader2 size={14} className="spin" aria-hidden="true" />
              Uploading {uploadingCount} {uploadingCount === 1 ? 'image' : 'images'}…
            </div>
          )}
        </main>
      </div>
    </div>
  );
});

export default Editor;
