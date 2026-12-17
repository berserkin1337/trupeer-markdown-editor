import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { TextSelection } from '@tiptap/pm/state';
import { selectedRect, TableMap } from '@tiptap/pm/tables';
import type { Editor } from '@tiptap/react';
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Loader2,
  PanelLeft,
  Plus,
  Quote,
  SquareCode,
  Table2,
  Type,
  Trash2,
  Unlink,
} from 'lucide-react';
import { modShortcut } from '../lib/platform';
import { normalizeHref } from '../lib/href';

type Props = {
  editor: Editor | null;
  uploading: boolean;
  onPickImages: () => void;
  onOpenSidebar: () => void;
  sidebarOpen: boolean;
  rightSlot?: ReactNode;
};

/** Adds a row below or a column to the right, and moves the caret into it, ready for typing. */
function insertInTable(editor: Editor, kind: 'row' | 'column') {
  const { tableStart, top, bottom, right } = selectedRect(editor.state);
  const [row, column] = kind === 'row' ? [bottom, 0] : [top, right];
  const chain = editor.chain().focus();
  (kind === 'row' ? chain.addRowAfter() : chain.addColumnAfter())
    .command(({ tr }) => {
      const table = tr.doc.nodeAt(tableStart - 1);
      if (!table) return false;
      const cell = tableStart + TableMap.get(table).positionAt(row, column, table);
      tr.setSelection(TextSelection.near(tr.doc.resolve(cell + 1)));
      return true;
    })
    .scrollIntoView()
    .run();
}

type ToolButtonProps = {
  label: string;
  shortcut?: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
};

function ToolButton({ label, shortcut, active, disabled, onClick, children }: ToolButtonProps) {
  return (
    <button
      type="button"
      className={`tb-btn${active ? ' is-active' : ''}`}
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** Slim, sticky formatting toolbar for the WYSIWYG editor. */
export default function Toolbar({ editor, uploading, onPickImages, onOpenSidebar, sidebarOpen, rightSlot }: Props) {
  const [formattingOpen, setFormattingOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState('');
  const [linkPos, setLinkPos] = useState({ top: 0, left: 0 });
  const linkInputRef = useRef<HTMLInputElement>(null);
  const linkAnchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!linkOpen) return;
    const input = linkInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
  }, [linkOpen]);

  useEffect(() => {
    if (!linkOpen) return;
    const onResize = () => setLinkOpen(false);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [linkOpen]);

  // Close the link popover if the editor goes away (e.g. switching documents).
  useEffect(() => {
    if (!editor) setLinkOpen(false);
  }, [editor]);

  const ready = Boolean(editor);
  const isActive = (name: string, attrs?: Record<string, unknown>) => (editor ? editor.isActive(name, attrs) : false);

  const openLinkPopover = () => {
    if (!editor) return;
    const existing = editor.getAttributes('link').href;
    setLinkValue(typeof existing === 'string' ? existing : '');
    const rect = linkAnchorRef.current?.getBoundingClientRect();
    if (rect) {
      const width = Math.min(300, window.innerWidth - 24);
      const left = Math.min(Math.max(12, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 12);
      setLinkPos({ top: rect.bottom + 8, left });
    }
    setLinkOpen(true);
  };

  const applyLink = () => {
    if (!editor) return;
    const raw = linkValue.trim();
    if (!raw) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      setLinkOpen(false);
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: normalizeHref(raw) }).run();
    setLinkOpen(false);
  };

  const removeLink = () => {
    if (!editor) return;
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    setLinkOpen(false);
  };

  const inTable = isActive('table');
  const linkDisabled = !ready || (!isActive('link') && Boolean(editor?.state.selection.empty));

  return (
    <div className="toolbar-wrap">
      <div className="toolbar" role="toolbar" aria-label="Formatting">
        <button type="button" className="tb-menu-btn" onClick={onOpenSidebar} aria-label="Open documents" aria-expanded={sidebarOpen} title="Documents">
          <PanelLeft size={18} />
        </button>

        <button
          type="button"
          className="tb-formatting-toggle tb-btn"
          onClick={() => setFormattingOpen(!formattingOpen)}
          aria-label="Formatting tools"
          aria-expanded={formattingOpen}
          aria-controls="formatting-tools"
          title="Formatting tools"
        >
          <Type size={16} aria-hidden="true" /> Format
        </button>

        <div id="formatting-tools" className={`tb-formatting${formattingOpen ? ' is-open' : ''}`}>
          <div className="tb-group">
            <ToolButton label="Heading 1" active={isActive('heading', { level: 1 })} disabled={!ready} onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}>
              <Heading1 size={18} />
            </ToolButton>
            <ToolButton label="Heading 2" active={isActive('heading', { level: 2 })} disabled={!ready} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}>
              <Heading2 size={18} />
            </ToolButton>
            <ToolButton label="Heading 3" active={isActive('heading', { level: 3 })} disabled={!ready} onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}>
              <Heading3 size={18} />
            </ToolButton>
          </div>

          <span className="tb-divider" aria-hidden="true" />

          <div className="tb-group">
            <ToolButton label="Bold" shortcut={modShortcut('b')} active={isActive('bold')} disabled={!ready} onClick={() => editor?.chain().focus().toggleBold().run()}>
              <Bold size={17} />
            </ToolButton>
            <ToolButton label="Italic" shortcut={modShortcut('i')} active={isActive('italic')} disabled={!ready} onClick={() => editor?.chain().focus().toggleItalic().run()}>
              <Italic size={17} />
            </ToolButton>
            <ToolButton label="Inline code" shortcut={modShortcut('e')} active={isActive('code')} disabled={!ready} onClick={() => editor?.chain().focus().toggleCode().run()}>
              <Code size={17} />
            </ToolButton>

            <div className="tb-link-wrap" ref={linkAnchorRef}>
              <ToolButton label="Link" active={isActive('link')} disabled={linkDisabled} onClick={openLinkPopover}>
                <Link2 size={17} />
              </ToolButton>
              {linkOpen && createPortal(
                <>
                  <div className="tb-link-backdrop" onClick={() => setLinkOpen(false)} />
                  <form
                    className="tb-link-popover"
                    style={{ top: linkPos.top, left: linkPos.left }}
                    onSubmit={(event) => {
                      event.preventDefault();
                      applyLink();
                    }}
                  >
                    <label htmlFor="tb-link-input">Link URL</label>
                    <input
                      id="tb-link-input"
                      ref={linkInputRef}
                      type="text"
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="https://example.com"
                      value={linkValue}
                      onChange={(event) => setLinkValue(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          event.stopPropagation();
                          setLinkOpen(false);
                          editor?.commands.focus();
                        }
                      }}
                    />
                    <div className="tb-link-actions">
                      {isActive('link') && (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={removeLink}>
                          <Unlink size={13} aria-hidden="true" /> Remove
                        </button>
                      )}
                      <span className="tb-link-spacer" />
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setLinkOpen(false);
                          editor?.commands.focus();
                        }}
                      >
                        Cancel
                      </button>
                      <button type="submit" className="btn btn-primary btn-sm">
                        Apply
                      </button>
                    </div>
                  </form>
                </>,
                document.body,
              )}
            </div>
          </div>

          <span className="tb-divider" aria-hidden="true" />

          <div className="tb-group">
            <ToolButton label="Bulleted list" active={isActive('bulletList')} disabled={!ready} onClick={() => editor?.chain().focus().toggleBulletList().run()}>
              <List size={18} />
            </ToolButton>
            <ToolButton label="Numbered list" active={isActive('orderedList')} disabled={!ready} onClick={() => editor?.chain().focus().toggleOrderedList().run()}>
              <ListOrdered size={18} />
            </ToolButton>
            <ToolButton label="Checklist" active={isActive('taskList')} disabled={!ready} onClick={() => editor?.chain().focus().toggleTaskList().run()}>
              <ListChecks size={18} />
            </ToolButton>
          </div>

          <span className="tb-divider" aria-hidden="true" />

          <div className="tb-group">
            <ToolButton label="Blockquote" active={isActive('blockquote')} disabled={!ready} onClick={() => editor?.chain().focus().toggleBlockquote().run()}>
              <Quote size={17} />
            </ToolButton>
            <ToolButton label="Code block" active={isActive('codeBlock')} disabled={!ready} onClick={() => editor?.chain().focus().toggleCodeBlock().run()}>
              <SquareCode size={17} />
            </ToolButton>
          </div>
        </div>

        <div className="tb-group">
          <ToolButton
            label="Insert 3×3 table"
            active={inTable}
            disabled={!ready}
            onClick={() => editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
          >
            <Table2 size={17} />
          </ToolButton>
          <ToolButton label={uploading ? 'Uploading image…' : 'Insert image'} disabled={!ready || uploading} onClick={onPickImages}>
            {uploading ? <Loader2 size={17} className="spin" /> : <ImagePlus size={17} />}
          </ToolButton>
        </div>

        <div className="toolbar-right">{rightSlot}</div>
      </div>

      {inTable && editor && (
        <div className="tb-subbar" role="group" aria-label="Table actions">
          <span className="tb-subbar-label">
            <Table2 size={14} aria-hidden="true" /> Table
          </span>
          <button type="button" className="tb-chip" onMouseDown={(event) => event.preventDefault()} onClick={() => insertInTable(editor, 'row')}>
            <Plus size={13} aria-hidden="true" /> Row
          </button>
          <button type="button" className="tb-chip" onMouseDown={(event) => event.preventDefault()} onClick={() => insertInTable(editor, 'column')}>
            <Plus size={13} aria-hidden="true" /> Column
          </button>
          <span className="tb-subbar-sep" aria-hidden="true" />
          <button type="button" className="tb-chip" onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().deleteRow().run()}>
            Delete row
          </button>
          <button type="button" className="tb-chip" onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().deleteColumn().run()}>
            Delete column
          </button>
          <button type="button" className="tb-chip tb-chip-danger" onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().deleteTable().run()}>
            <Trash2 size={13} aria-hidden="true" /> Delete table
          </button>
        </div>
      )}
    </div>
  );
}
