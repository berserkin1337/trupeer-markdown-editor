/** Clicking a link shows an Open / Copy / Remove chip below it; ⌘/Ctrl+Click opens the link directly. */
import { useCallback, useEffect, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import type { Editor as TiptapEditor } from '@tiptap/react';
import { Copy, ExternalLink, Unlink } from 'lucide-react';
import { toast } from '../../lib/toast';

type ChipState = {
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

type Options = {
  docId: string;
  editorRef: RefObject<TiptapEditor | null>;
  /** The scrolling page that the chip is positioned in. */
  pageRef: RefObject<HTMLElement | null>;
};

export function useLinkChip({ docId, editorRef, pageRef }: Options) {
  const [chip, setChip] = useState<ChipState | null>(null);
  const close = useCallback(() => setChip(null), []);

  const openLink = () => {
    if (!chip) return;
    window.open(chip.href, '_blank', 'noopener,noreferrer');
    setChip(null);
  };

  const copyLink = async () => {
    if (!chip) return;
    try {
      await navigator.clipboard.writeText(chip.href);
      toast.success('Link copied');
    } catch {
      toast.error('Could not copy the link');
    }
  };

  const removeLink = () => {
    const editor = editorRef.current;
    if (!chip || !editor) return;
    editor.chain().focus().setTextSelection({ from: chip.range.from, to: chip.range.to }).unsetLink().run();
    setChip(null);
  };

  const handleContentClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const anchor = (event.target as HTMLElement).closest('a');
      if (!anchor) {
        setChip(null);
        return;
      }
      const editor = editorRef.current;
      const page = pageRef.current;
      if (!editor) return;
      event.preventDefault();
      const href = anchor.getAttribute('href') ?? '';
      if ((event.metaKey || event.ctrlKey) && href) {
        window.open(href, '_blank', 'noopener,noreferrer');
        setChip(null);
        return;
      }
      let range: ChipState['range'] = { from: 0, to: 0 };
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
      setChip({
        href,
        range,
        top: anchorRect.bottom - pageRect.top + 6,
        left: Math.max(0, anchorRect.left - pageRect.left),
      });
    },
    [editorRef, pageRef],
  );

  useEffect(() => {
    if (!chip) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setChip(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chip]);

  // A different document means the old chip's geometry is stale.
  useEffect(() => {
    setChip(null);
  }, [docId]);

  const element: ReactNode = chip && (
    <div
      className="link-chip"
      style={{ top: chip.top, left: chip.left }}
      role="group"
      aria-label="Link actions"
    >
      <span className="link-chip-url" title={chip.href}>
        {displayHref(chip.href)}
      </span>
      <button
        type="button"
        className="link-chip-btn"
        title="Open link (⌘Click)"
        aria-label="Open link"
        onClick={openLink}
      >
        <ExternalLink size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="link-chip-btn"
        title="Copy link"
        aria-label="Copy link"
        onClick={() => void copyLink()}
      >
        <Copy size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="link-chip-btn"
        title="Remove link"
        aria-label="Remove link"
        onClick={removeLink}
      >
        <Unlink size={13} aria-hidden="true" />
      </button>
    </div>
  );

  return { element, close, handleContentClick };
}
