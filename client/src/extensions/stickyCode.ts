import type { Mark } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';

/**
 * Inline code is non-inclusive, so typing next to it produces plain text. That also means an
 * explicit toggle (Cmd+E or the toolbar) would cover only the first character. Keep the toggled
 * mark active while typing continues; moving the caret or toggling again still ends it.
 */
export function stickyCodePlugin(): Plugin {
  return new Plugin({
    key: new PluginKey('stickyInlineCode'),
    appendTransaction(transactions, oldState, newState) {
      const code = newState.schema.marks.code;
      if (!code || newState.storedMarks || !newState.selection.empty) return null;
      if (!transactions.some((transaction) => transaction.docChanged)) return null;
      // Changing stored marks during an IME composition would interrupt it.
      if (transactions.some((transaction) => transaction.getMeta('composition') !== undefined)) return null;
      const active: Mark | undefined = code.isInSet(oldState.storedMarks ?? []);
      const { $from } = newState.selection;
      if (!active || !code.isInSet($from.nodeBefore?.marks ?? [])) return null;
      return newState.tr.setStoredMarks(active.addToSet($from.marks()));
    },
  });
}
