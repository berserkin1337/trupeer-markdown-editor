import type { Doc } from '../types';

export type DocContent = Pick<Doc, 'title' | 'markdown'>;
export type DocDraft = DocContent & { baseUpdatedAt: string; pending?: DocContent };

const key = (id: string) => `folio.draft.v1.${id}`;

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
    if (!isContent(value) || !('baseUpdatedAt' in value) || typeof value.baseUpdatedAt !== 'string') return undefined;
    return {
      title: value.title,
      markdown: value.markdown,
      baseUpdatedAt: value.baseUpdatedAt,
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
