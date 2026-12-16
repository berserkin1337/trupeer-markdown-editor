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
import { EditorContent, useEditor, type Editor as TiptapEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import CodeBlock from '@tiptap/extension-code-block';
import Code from '@tiptap/extension-code';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableHeader from '@tiptap/extension-table-header';
import TableCell from '@tiptap/extension-table-cell';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { Markdown } from 'tiptap-markdown';
import { MarkdownSerializerState } from 'prosemirror-markdown';
import type { EditorView } from '@tiptap/pm/view';
import type { Slice } from '@tiptap/pm/model';
import { AlertCircle, Check, Copy, ExternalLink, Loader2, Unlink } from 'lucide-react';
import * as api from '../api';
import { errorMessage, type Doc, type ImageUpload } from '../types';
import { countWords } from '../lib/time';
import { toast } from '../lib/toast';
import { Image } from '../extensions/Image';
import Toolbar from './Toolbar';

const AUTOSAVE_DELAY_MS = 600;
const ACCEPTED_IMAGES = 'image/png,image/jpeg,image/webp,image/gif';
const IMAGE_FILE_PATTERN = /\.(png|jpe?g|webp|gif)$/i;

type SaveState = 'saved' | 'saving' | 'error';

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
  /** Save any pending edits immediately (resolves once the save attempt settles). */
  flush: () => Promise<void>;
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
  onOpenSidebar: () => void;
};

type MarkdownStorage = {
  markdown: {
    serializer: { nodes: Record<string, unknown>; marks: Record<string, unknown> };
  };
};

/* ---------------------------------------------------------------------------------------------- *
 * Code should never be spellchecked: red squiggles under identifiers and tokens are pure noise.
 * The `spellcheck` attribute is inherited in the DOM, so rendering `spellcheck="false"` on code
 * blocks and inline code turns checking off for exactly those subtrees while prose keeps it.
 * ---------------------------------------------------------------------------------------------- */

const NoSpellCodeBlock = CodeBlock.extend({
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

const NoSpellCode = Code.extend({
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

/** prosemirror-markdown's .d.ts omits the internal constructor and `out` field, so type them here. */
type SerializerStateInstance = { renderContent(doc: TiptapEditor['state']['doc']): void; out: string };
type SerializerStateConstructor = new (
  nodes: Record<string, unknown>,
  marks: Record<string, unknown>,
  options: { hardBreakNodeName?: string },
) => SerializerStateInstance;

/**
 * Serializes the document with tiptap-markdown's node/mark specs (tables, task lists, code blocks,
 * our custom image node, …) on top of prosemirror-markdown's stock state.
 *
 * We deliberately do not call `editor.storage.markdown.getMarkdown()`: tiptap-markdown 0.8 ships a
 * custom state that relocates emphasis delimiters, which corrupts formatting such as
 * `**bold with `code` inside**` (present in the sample docs). The stock state round-trips cleanly.
 */
function getMarkdown(editor: TiptapEditor): string {
  const serializer = (editor.storage as unknown as MarkdownStorage).markdown.serializer;
  const State = MarkdownSerializerState as unknown as SerializerStateConstructor;
  const state = new State(serializer.nodes, serializer.marks, { hardBreakNodeName: 'hardBreak' });
  state.renderContent(editor.state.doc);
  return state.out;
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
  { doc, focusTitleTick, onPersisted, onOpenSidebar },
  ref,
) {
  const [title, setTitle] = useState(doc.title);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [wordCount, setWordCount] = useState(0);
  const [uploadingCount, setUploadingCount] = useState(0);
  /** Floating Open/Copy/Remove chip shown when a link inside the document is clicked. */
  const [linkChip, setLinkChip] = useState<LinkChip | null>(null);

  const titleRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editorInstanceRef = useRef<TiptapEditor | null>(null);
  const pageRef = useRef<HTMLElement>(null);

  const titleValueRef = useRef(title);
  titleValueRef.current = title;
  const dirtyRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const savingPromiseRef = useRef<Promise<void> | null>(null);
  const suppressRef = useRef(false);
  const onPersistedRef = useRef(onPersisted);
  onPersistedRef.current = onPersisted;

  /* -------------------------------------------------------------------------------------------- *
   * Autosave engine: 600 ms debounce, serialized saves, flush on hide/unmount, Cmd+S forces a save
   * ------------------------------------------------------------------------------------------ */

  const flush = useCallback(
    async (force = false): Promise<void> => {
      for (;;) {
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        if (suppressRef.current) return;

        const inFlight = savingPromiseRef.current;
        if (inFlight) {
          await inFlight;
          continue;
        }
        if (!dirtyRef.current) return;

        const editor = editorInstanceRef.current;
        if (!editor) return;

        dirtyRef.current = false;
        setSaveState('saving');
        const payload = { title: titleValueRef.current, markdown: getMarkdown(editor) };
        let failed = false;

        const task = (async () => {
          try {
            const updated = await api.updateDoc(doc.id, payload);
            onPersistedRef.current(updated);
          } catch (error) {
            failed = true;
            dirtyRef.current = true;
            setSaveState('error');
            toast.error(`Couldn't save “${payload.title.trim() || 'Untitled document'}”: ${errorMessage(error)}`);
          }
        })();
        savingPromiseRef.current = task;
        await task;
        if (savingPromiseRef.current === task) savingPromiseRef.current = null;

        if (failed) return;
        if (!dirtyRef.current) {
          setSaveState('saved');
          return;
        }
        // More edits landed while the save was in flight. A forced save keeps going; an automatic
        // one returns and lets the debounce timer scheduled by those edits do the next pass.
        if (!force) return;
      }
    },
    [doc.id],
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

  useImperativeHandle(
    ref,
    () => ({
      flush() {
        return flush(true);
      },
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
    [flush],
  );

  // Flush pending work when the tab is hidden or closed (the mock writes localStorage synchronously).
  useEffect(() => {
    const flushIfDirty = () => {
      if (dirtyRef.current) void flush(true);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushIfDirty();
    };
    window.addEventListener('pagehide', flushIfDirty);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flushIfDirty);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [flush]);

  // Flush on unmount (switching documents / deleting). `discard()` suppresses this.
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (!suppressRef.current && (dirtyRef.current || savingPromiseRef.current)) {
        void flush(true);
      }
    };
  }, [flush]);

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

  const uploadFilesRef = useRef<(files: File[], position?: number) => Promise<void>>(async () => {});

  const uploadFiles = useCallback(async (files: File[], position?: number): Promise<void> => {
    const images = files.filter((file) => file.type.startsWith('image/') || IMAGE_FILE_PATTERN.test(file.name));
    if (images.length === 0) {
      toast.error('Only image files (PNG, JPG, WebP, or GIF) can be inserted.');
      return;
    }
    setUploadingCount((count) => count + images.length);
    try {
      const results = await Promise.allSettled(images.map((file) => api.uploadImage(file)));
      const uploaded: ImageUpload[] = [];
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          uploaded.push(result.value);
        } else {
          toast.error(`Couldn't upload “${images[index]?.name || 'image'}”: ${errorMessage(result.reason)}`);
        }
      });
      if (uploaded.length === 0) return;

      const instance = editorInstanceRef.current;
      if (!instance || instance.isDestroyed) return;
      const nodes = uploaded.map((image) => ({
        type: 'image',
        attrs: { src: `/api/images/${image.id}`, alt: altFromFilename(image.filename) },
      }));
      if (position === undefined) {
        instance.chain().focus().insertContent(nodes).run();
      } else {
        const maxPosition = instance.state.doc.content.size;
        const safePosition = Math.min(Math.max(position, 0), maxPosition);
        instance.chain().focus().insertContentAt(safePosition, nodes).run();
      }
    } finally {
      setUploadingCount((count) => Math.max(0, count - images.length));
    }
  }, []);

  uploadFilesRef.current = uploadFiles;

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
      }),
      NoSpellCodeBlock,
      NoSpellCode,
      Link.configure({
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
      TaskItem.configure({ nested: true }),
      Image,
      Markdown.configure({
        // GFM-style markdown is produced for everything the serializer understands. `html: true`
        // only acts as a safety net: structures markdown cannot express (e.g. a table cell with
        // several paragraphs) fall back to HTML instead of degrading to a `[table]` placeholder.
        html: true,
        tightLists: true,
        linkify: false,
        breaks: false,
      }),
    ],
    [],
  );

  const editor = useEditor({
    extensions,
    content: doc.markdown,
    immediatelyRender: false,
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
        void uploadFilesRef.current(files, view.state.selection.from);
        return true;
      },
      handleDrop: (view: EditorView, event: DragEvent, _slice: Slice, moved: boolean): boolean => {
        if (moved) return false;
        const files = extractImageFiles(event.dataTransfer);
        if (files.length === 0) return false;
        event.preventDefault();
        const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
        const position = coords ? coords.pos : view.state.selection.from;
        void uploadFilesRef.current(files, position);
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
    if (files.length > 0) void uploadFiles(files);
  };

  const uploading = uploadingCount > 0;

  const saveIndicator =
    saveState === 'error' ? (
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
        onPickImages={() => fileInputRef.current?.click()}
        onOpenSidebar={onOpenSidebar}
        rightSlot={
          <span className="save-slot" aria-live="polite" title="Changes are saved automatically">
            {saveIndicator}
          </span>
        }
      />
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
        <main className="doc-page" ref={pageRef}>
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
