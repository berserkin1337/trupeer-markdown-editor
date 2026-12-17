/** Remembers where each pending upload belongs while the user keeps editing around it. */
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

type ImagePosition = { from: number; to: number };
type ImagePositionChange = { id: symbol; position?: ImagePosition };

const imagePositionsKey = new PluginKey<Map<symbol, ImagePosition>>('imageUploadPositions');
export const ImageUploadPositions = Extension.create({
  name: 'imageUploadPositions',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: imagePositionsKey,
      state: {
        init: () => new Map<symbol, ImagePosition>(),
        apply(transaction, positions) {
          const change = transaction.getMeta(imagePositionsKey) as ImagePositionChange | undefined;
          if (!change && (!transaction.docChanged || positions.size === 0)) return positions;
          const next = new Map<symbol, ImagePosition>();
          for (const [id, position] of positions) {
            const from = transaction.mapping.map(position.from, 1);
            const to = position.from === position.to ? from : Math.max(from, transaction.mapping.map(position.to, -1));
            next.set(id, { from, to });
          }
          if (change?.position) next.set(change.id, change.position);
          else if (change) next.delete(change.id);
          return next;
        },
      },
    })];
  },
});

export function trackImagePosition(view: EditorView, position: ImagePosition): symbol {
  const id = Symbol();
  view.dispatch(view.state.tr.setMeta(imagePositionsKey, { id, position } satisfies ImagePositionChange));
  return id;
}

export function clearImagePosition(view: EditorView, id: symbol): void {
  if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(imagePositionsKey, { id } satisfies ImagePositionChange));
}

export function getImagePosition(state: EditorState, id: symbol): ImagePosition | undefined {
  return imagePositionsKey.getState(state)?.get(id);
}
