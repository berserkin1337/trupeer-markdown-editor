/**
 * Markdown that converts while typing, beyond the input rules TipTap ships: `[text](address)` links
 * and pipe tables.
 */
import { Extension, InputRule } from '@tiptap/core';
import Link from '@tiptap/extension-link';
import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { normalizeHref } from '../lib/href';
import { linkMarkdown } from './markdown';

/** `[label](address "title")` but not `![image](address)`. The address may hold balanced brackets. */
const TYPED_LINK = /(?<![!\\])\[([^[\]]+)\]\(((?:[^\s()]|\([^\s()]*\))+)(?:\s+"([^"]*)")?\)$/;

export const FolioLink = Link.extend({
  ...linkMarkdown,
  addInputRules() {
    return [
      ...(this.parent?.() ?? []),
      new InputRule({
        find: TYPED_LINK,
        handler: ({ state, range, match }) => {
          const [, label = '', address = '', title] = match;
          const labelStart = range.from + 1;
          const labelEnd = labelStart + label.length;
          // Anything but plain text in the match would shift these positions.
          if (state.doc.textBetween(labelStart, labelEnd) !== label) return null;
          const mark = this.type.create({ href: normalizeHref(address), ...(title ? { title } : {}) });
          // Remove the syntax around the label, so that bold or code inside it is kept.
          state.tr
            .delete(labelEnd, range.to)
            .addMark(labelStart, labelEnd, mark)
            .delete(range.from, labelStart)
            .removeStoredMark(this.type)
            .setMeta('preventAutolink', true);
        },
      }),
    ];
  },
});

type Cell = { from: number; to: number };

/** Text ranges of the cells in a `| a | b |` row, or null when the text is not a row. */
function rowCells(text: string): Cell[] | null {
  if (!/^\s*\|.*\|\s*$/.test(text)) return null;
  const pipes = [...text.matchAll(/(?<!\\)\|/g)].map(({ index }) => index);
  const cells = pipes.slice(1).map((end, index) => {
    const raw = text.slice(pipes[index]! + 1, end);
    const from = pipes[index]! + 1 + (raw.length - raw.trimStart().length);
    return { from, to: Math.max(from, from + raw.trim().length) };
  });
  return cells.length ? cells : null;
}

function alignment(delimiter: string): 'left' | 'center' | 'right' | null {
  const left = delimiter.startsWith(':');
  const right = delimiter.endsWith(':');
  if (left && right) return 'center';
  return right ? 'right' : left ? 'left' : null;
}

const isPlainText = (node: ProseMirrorNode) => node.children.every((child) => child.isText);

/** Pressing Enter after a `| --- | --- |` line turns it and the header line above into a table. */
export const TypedTable = Extension.create({
  name: 'typedTable',
  // Run before the paragraph's own Enter handling.
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { state, view } = editor;
        const { $from, empty } = state.selection;
        const line = $from.parent;
        if (!empty || $from.depth < 1 || line.type.name !== 'paragraph' || $from.parentOffset !== line.content.size) return false;

        const container = $from.node(-1);
        const index = $from.index(-1);
        const header = index > 0 ? container.child(index - 1) : null;
        if (header?.type.name !== 'paragraph' || !isPlainText(header) || !isPlainText(line)) return false;

        const delimiters = rowCells(line.textContent)?.map(({ from, to }) => line.textContent.slice(from, to));
        const cells = rowCells(header.textContent);
        if (!delimiters?.every((delimiter) => /^:?-+:?$/.test(delimiter)) || cells?.length !== delimiters.length) return false;

        const { table, tableRow, tableHeader, tableCell, paragraph } = state.schema.nodes;
        if (!table || !tableRow || !tableHeader || !tableCell || !paragraph) return false;
        if (!container.canReplaceWith(index - 1, index + 1, table)) return false;

        const attrs = delimiters.map((delimiter) => ({ align: alignment(delimiter) }));
        const headerRow = tableRow.create(null, cells.map(({ from, to }, column) =>
          tableHeader.create(attrs[column], paragraph.create(null, header.content.cut(from, to)))));
        const emptyRow = tableRow.create(null, attrs.map((attr) => tableCell.create(attr, paragraph.create())));

        const start = $from.before() - header.nodeSize;
        const tr = state.tr.replaceWith(start, $from.after(), table.create(null, Fragment.from([headerRow, emptyRow])));
        // Into the first body cell: past the table, the header row, then the row and cell openings.
        tr.setSelection(TextSelection.near(tr.doc.resolve(start + 1 + headerRow.nodeSize + 2)));
        view.dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },
});
