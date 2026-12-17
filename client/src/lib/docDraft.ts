import type { Doc } from '../types';

export type DocContent = Pick<Doc, 'title' | 'markdown'>;
export type DocDraft = DocContent & { baseVersion: number; pending?: DocContent };

/** Shown when an action needs a save but the recovered-draft / save-conflict banner must be resolved first. */
export const CONFLICT_BLOCKED_MESSAGE = 'Resolve the recovered draft first — save it or switch to the server copy.';

// v2: drafts now track the document version counter instead of updatedAt, so older drafts are
// intentionally discarded rather than misread.
const key = (id: string) => `folio.draft.v2.${id}`;

export function sameContent(first: DocContent, second: DocContent): boolean {
  return first.title === second.title && first.markdown === second.markdown;
}

function isContent(value: unknown): value is DocContent {
  return typeof value === 'object' && value !== null && 'title' in value && 'markdown' in value
    && typeof value.title === 'string' && typeof value.markdown === 'string';
}

export function readDocDraft(id: string): DocDraft | undefined {
  try {
    const raw = sessionStorage.getItem(key(id));
    if (raw === null) return undefined;
    const value: unknown = JSON.parse(raw);
    if (!isContent(value) || !('baseVersion' in value) || typeof value.baseVersion !== 'number') return undefined;
    return {
      title: value.title,
      markdown: value.markdown,
      baseVersion: value.baseVersion,
      pending: 'pending' in value && isContent(value.pending) ? value.pending : undefined,
    };
  } catch {
    return undefined;
  }
}

export function writeDocDraft(id: string, draft: DocDraft): boolean {
  const { pending, ...content } = draft;
  try {
    // The sent content matters only when it differs from the latest draft. It lets us
    // recognize an earlier write that reached the server just before a reload.
    sessionStorage.setItem(key(id), JSON.stringify(pending && !sameContent(pending, content) ? draft : content));
    return true;
  } catch {
    if (pending) {
      try {
        sessionStorage.setItem(key(id), JSON.stringify(content));
        return true;
      } catch {
        // Network autosave can still save the edits when browser storage is unavailable.
      }
    }
  }
  return false;
}

export function clearDocDraft(id: string): void {
  try {
    sessionStorage.removeItem(key(id));
  } catch {
    // Clearing a draft does not affect an acknowledged server save.
  }
}
