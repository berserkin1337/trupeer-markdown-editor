import { AlertCircle, Check, Loader2 } from 'lucide-react';
import type { SaveState, useAutosave } from './useAutosave';

export function SaveIndicator({ state, conflict, onRetry }: { state: SaveState; conflict: boolean; onRetry: () => void }) {
  if (conflict) return <span className="save-indicator">Recovered draft</span>;
  if (state === 'error') {
    return (
      <button type="button" className="save-indicator is-error" onClick={onRetry} title="Retry saving">
        <AlertCircle size={14} aria-hidden="true" /> Couldn&apos;t save · Retry
      </button>
    );
  }
  if (state === 'saving') {
    return (
      <span className="save-indicator">
        <Loader2 size={14} className="spin" aria-hidden="true" /> Saving…
      </span>
    );
  }
  return (
    <span className="save-indicator is-saved">
      <Check size={14} aria-hidden="true" /> Saved
    </span>
  );
}

type BannerProps = {
  conflict: ReturnType<typeof useAutosave>['conflict'];
  /** The conflict was found while opening the document, from a draft left by an earlier session. */
  recovered: boolean;
  /** The editor has loaded, so either copy can be chosen. */
  ready: boolean;
};

export function ConflictBanner({ conflict, recovered, ready }: BannerProps) {
  return (
    <section className="draft-recovery" aria-label="Recovered draft">
      <p>
        {recovered
          ? 'A newer copy is on the server. Your recovered draft is open here.'
          : 'This document changed on the server while you were editing. Your latest edits are open here.'}
        {conflict.loadFailed && ' The server copy could not be loaded.'}
      </p>
      <div>
        <button type="button" className="btn btn-primary btn-sm" onClick={conflict.keepDraft} disabled={!ready || !conflict.serverDoc}>Save draft</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={conflict.takeServerCopy} disabled={!ready || !conflict.serverDoc}>Use server copy</button>
        {conflict.loadFailed && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={conflict.reload}>Try again</button>
        )}
      </div>
    </section>
  );
}
