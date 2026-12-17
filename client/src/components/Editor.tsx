import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { EditorContent, useEditor, type Editor as TiptapEditor } from '@tiptap/react';
import { History, Loader2 } from 'lucide-react';
import type { Doc } from '../types';
import { countWords } from '../lib/time';
import { createDocumentExtensions } from '../extensions/documentExtensions';
import Toolbar from './Toolbar';
import ExportControl from './ExportControl';
import VersionHistory from './VersionHistory';
import { ConflictBanner, SaveIndicator } from './editor/SaveStatus';
import { useAutosave, type EditorHandle } from './editor/useAutosave';
import { ACCEPTED_IMAGES, useImageUploads } from './editor/useImageUploads';
import { useLinkChip } from './editor/useLinkChip';

export type { EditorHandle };

type EditorProps = {
  doc: Doc;
  /** Incrementing counter: when it changes (and is > 0) the title input is focused and selected. */
  focusTitleTick: number;
  onPersisted: (doc: Doc) => void;
  onRestored: (doc: Doc) => void;
  onOpenSidebar: () => void;
  sidebarOpen: boolean;
};

/**
 * Main document surface: borderless title input + TipTap WYSIWYG editor + debounced autosave.
 * One instance is mounted per document (keyed by doc id in App), so pending saves flush on switch.
 */
const Editor = forwardRef<EditorHandle, EditorProps>(function Editor(
  { doc, focusTitleTick, onPersisted, onRestored, onOpenSidebar, sidebarOpen },
  ref,
) {
  const [wordCount, setWordCount] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const pageRef = useRef<HTMLElement>(null);
  const editorRef = useRef<TiptapEditor | null>(null);
  const pendingUploadsRef = useRef(new Set<Promise<void>>());

  const updateWordCount = (instance: TiptapEditor) => setWordCount(countWords(instance.getText()));

  const linkChip = useLinkChip({ docId: doc.id, editorRef, pageRef });
  const autosave = useAutosave({
    doc,
    editorRef,
    pendingUploadsRef,
    onPersisted,
    onReplaced: (instance) => {
      updateWordCount(instance);
      linkChip.close();
    },
  });
  const uploads = useImageUploads({ editorRef, pendingUploadsRef, isDiscarded: autosave.isDiscarded });
  const { conflict, handleScreenshotEdited } = autosave;
  useImperativeHandle(ref, () => autosave.handle, [autosave.handle]);

  const extensions = useMemo(() => createDocumentExtensions(() => void handleScreenshotEdited()), [handleScreenshotEdited]);

  const editor = useEditor({
    extensions,
    content: autosave.initialMarkdown,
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
      ...uploads.viewProps,
    },
    onCreate: ({ editor: instance }) => {
      updateWordCount(instance);
      autosave.resumeDraft();
    },
    onUpdate: ({ editor: instance }) => {
      updateWordCount(instance);
      autosave.markDirty();
    },
  });

  useEffect(() => {
    editorRef.current = editor;
    if (editor) updateWordCount(editor);
  }, [editor]);

  /**
   * Clicking the empty page area below the content. When the document ends with a block that
   * isn't a paragraph (a trailing blockquote has `margin-bottom: 0`, so there is nothing below
   * it to click into), the click would otherwise do nothing and the caret stays stuck inside
   * that block. Instead, put the caret in a fresh paragraph at the very end, so normal text can
   * follow the block.
   */
  const handlePageClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    const editor = editorRef.current;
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
    if (focusTitleTick <= 0) return;
    const input = titleRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [focusTitleTick]);

  const handleTitleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      editor?.commands.focus('start');
    }
  };

  return (
    <div className="editor-pane">
      <Toolbar
        editor={editor}
        uploading={uploads.uploadingCount > 0}
        onPickImages={uploads.pickImages}
        onOpenSidebar={onOpenSidebar}
        sidebarOpen={sidebarOpen}
        rightSlot={
          <>
            <button type="button" className="tb-btn" aria-label="Version history" aria-haspopup="dialog" title="Version history" disabled={!editor} onClick={() => setHistoryOpen(true)}>
              <History size={17} aria-hidden="true" />
            </button>
            <ExportControl docId={doc.id} save={autosave.handle.flush} blocked={autosave.handle.isBlockedByConflict} />
            <span className="save-slot" aria-live="polite" title="Changes are saved automatically">
              <SaveIndicator state={autosave.saveState} conflict={conflict.active} onRetry={autosave.retry} />
            </span>
          </>
        }
      />
      {historyOpen && (
        <VersionHistory
          docId={doc.id}
          extensions={extensions}
          save={autosave.handle.flush}
          onClose={() => setHistoryOpen(false)}
          onRestored={onRestored}
        />
      )}
      <input
        ref={uploads.fileInputRef}
        type="file"
        accept={ACCEPTED_IMAGES}
        multiple
        hidden
        onChange={uploads.handleFileInputChange}
        tabIndex={-1}
        aria-hidden="true"
      />

      <div className="editor-scroll">
        <main className="doc-page" ref={pageRef} onClick={handlePageClick}>
          {conflict.active && <ConflictBanner conflict={conflict} recovered={conflict.serverDoc === doc} ready={Boolean(editor)} />}
          <input
            ref={titleRef}
            className="doc-title"
            value={autosave.title}
            onChange={(event) => autosave.changeTitle(event.target.value)}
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

          <div className="doc-content-host" onClickCapture={linkChip.handleContentClick}>
            <EditorContent editor={editor} className="doc-content" />
          </div>

          {linkChip.element}

          {uploads.uploadingCount > 0 && (
            <div className="upload-chip" role="status">
              <Loader2 size={14} className="spin" aria-hidden="true" />
              Uploading {uploads.uploadingCount} {uploads.uploadingCount === 1 ? 'image' : 'images'}…
            </div>
          )}
        </main>
      </div>
    </div>
  );
});

export default Editor;
