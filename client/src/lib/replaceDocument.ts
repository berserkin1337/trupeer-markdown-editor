import type { Node } from '@tiptap/pm/model';
import type { EditorState, Transaction } from '@tiptap/pm/state';

/**
 * Turn the current document into `next` by replacing only the part that differs, so the caret,
 * undo history and unchanged node views survive. Returns null when there is nothing to change.
 */
export function replaceDocument(state: EditorState, next: Node): Transaction | null {
  const { doc } = state;
  const start = doc.content.findDiffStart(next.content);
  const end = doc.content.findDiffEnd(next.content);
  if (start === null || !end) return null;
  // With repeated content the two scans can overlap; widen both ends by the same amount.
  const overlap = Math.max(0, start - Math.min(end.a, end.b));
  try {
    const transaction = state.tr.replace(start, end.a + overlap, next.slice(start, end.b + overlap));
    if (transaction.doc.eq(next)) return transaction;
  } catch {
    // The differing range does not line up structurally; replace everything instead.
  }
  return state.tr.replaceWith(0, doc.content.size, next.content);
}
