import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Loader2, PenLine, Plus, Trash2, X } from 'lucide-react';
import type { DocSummary } from '../types';
import { absoluteTime, relativeTime } from '../lib/time';
import { modShortcut } from '../lib/platform';
import { useModalFocus } from '../lib/useModalFocus';

const DRAWER_MEDIA = '(max-width: 900px)';

type Props = {
  docs: DocSummary[] | null;
  activeId: string | null;
  open: boolean;
  creating: boolean;
  onClose: () => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onDelete: (doc: DocSummary) => void;
};

/** Left sidebar: brand, "New document", document list with relative timestamps and hover delete. */
export default function Sidebar({ docs, activeId, open, creating, onClose, onSelect, onCreate, onDelete }: Props) {
  const [now, setNow] = useState(() => Date.now());
  const [narrow, setNarrow] = useState(() => window.matchMedia(DRAWER_MEDIA).matches);
  const drawerRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useModalFocus(drawerRef, closeRef, narrow && open);

  useEffect(() => {
    const media = window.matchMedia(DRAWER_MEDIA);
    const update = () => setNarrow(media.matches);
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    setNow(Date.now());
  }, [docs]);

  if (narrow && !open) return null;

  const sidebar = (
    <aside
      ref={drawerRef}
      className={`sidebar${narrow ? ' is-open' : ''}`}
      aria-label="Documents"
      aria-modal={narrow || undefined}
      role={narrow ? 'dialog' : undefined}
      tabIndex={narrow ? -1 : undefined}
      onKeyDown={(event) => {
        if (narrow && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="sidebar-head">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <PenLine size={15} strokeWidth={2.4} />
          </span>
          <span className="brand-name">Folio</span>
          <span className="brand-tag">Docs</span>
        </div>
        <button ref={closeRef} type="button" className="icon-btn sidebar-close" onClick={onClose} aria-label="Close documents">
          <X size={18} />
        </button>
      </div>

      <button type="button" className="new-doc-btn" onClick={onCreate} disabled={creating}>
        {creating ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
        <span>New document</span>
        <kbd>{modShortcut('n')}</kbd>
      </button>

      <div className="sidebar-section">
        <div className="sidebar-label">
          <span>Documents</span>
          {docs && <span className="sidebar-count">{docs.length}</span>}
        </div>

        {docs === null ? (
          <ul className="doc-list" aria-hidden="true">
            {[0, 1, 2].map((index) => (
              <li key={index} className="doc-skeleton">
                <span className="skeleton-line" style={{ width: `${74 - index * 14}%` }} />
                <span className="skeleton-line skeleton-line-sm" style={{ width: `${36 - index * 4}%` }} />
              </li>
            ))}
          </ul>
        ) : docs.length === 0 ? (
          <div className="sidebar-empty">
            <span className="sidebar-empty-icon" aria-hidden="true">
              <FileText size={18} />
            </span>
            <p className="sidebar-empty-title">No documents yet</p>
            <p className="sidebar-empty-copy">Create your first doc to start writing and annotating screenshots.</p>
          </div>
        ) : (
          <ul className="doc-list">
            {docs.map((doc) => {
              const active = doc.id === activeId;
              const displayTitle = doc.title.trim() || 'Untitled document';
              return (
                <li key={doc.id} className={`doc-item${active ? ' is-active' : ''}`}>
                  <button
                    type="button"
                    className="doc-item-main"
                    onClick={() => onSelect(doc.id)}
                    aria-current={active ? 'page' : undefined}
                  >
                    <span className="doc-item-title">{displayTitle}</span>
                    <span className="doc-item-time" title={absoluteTime(doc.updatedAt)}>
                      {relativeTime(doc.updatedAt, now)}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="doc-item-delete"
                    onClick={() => onDelete(doc)}
                    title={`Delete “${displayTitle}”`}
                    aria-label={`Delete ${displayTitle}`}
                  >
                    <Trash2 size={15} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="sidebar-foot">
        <div className="sidebar-foot-row">
          <span>New document</span>
          <kbd>{modShortcut('n')}</kbd>
        </div>
        <div className="sidebar-foot-row">
          <span>Save now</span>
          <kbd>{modShortcut('s')}</kbd>
        </div>
        <p className="sidebar-foot-note">Stored locally in this browser</p>
      </div>
    </aside>
  );

  return narrow ? createPortal(
    <>
      <div className="sidebar-scrim is-open" onClick={onClose} aria-hidden="true" />
      {sidebar}
    </>,
    document.body,
  ) : sidebar;
}
