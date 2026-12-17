/**
 * Custom TipTap image node.
 *
 * Markdown convention: `![alt](/api/images/<id>)` — the node view (DocImage) parses the id,
 * fetches the image metadata and draws the original image + live annotation overlay. Serialization
 * writes the same reference back, so stored markdown always follows the shared contract.
 */
import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import { NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import DocImage from '../components/DocImage';
import { imageMarkdown } from './markdown';
import type { VersionImages } from '../types';

export type ImageOptions = {
  /** Called after a screenshot's annotations or crop were saved. */
  onEdited: (() => void) | null;
  /** Show these edits instead of the current ones, for previews of older versions. */
  versionImages: VersionImages | null;
};

export const Image = Node.create<ImageOptions>({
  name: 'image',
  group: 'block',
  atom: true,
  draggable: false,
  selectable: true,

  ...imageMarkdown,

  addOptions() {
    return { onEdited: null, versionImages: null };
  },

  addAttributes() {
    return {
      src: {
        default: null,
        // The stored reference names the image, not its file. HTML (the first paint before the node
        // view mounts, and anything copied from the editor) needs the address of the file itself.
        parseHTML: (element) => element.getAttribute('src')?.replace(/^(\/api\/images\/[\w-]+)\/file$/, '$1') ?? null,
        renderHTML: ({ src }) => ({
          src: typeof src === 'string' ? src.replace(/^\/api\/images\/[\w-]+$/, '$&/file') : src,
        }),
      },
      alt: { default: '' },
      title: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: 'img[src]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['img', mergeAttributes(HTMLAttributes)];
  },

  addNodeView() {
    return ReactNodeViewRenderer(DocImage);
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('imageSpaceGuard'),
        props: {
          handleKeyDown(view, event) {
            if (event.key !== ' ' && event.key !== 'Spacebar') return false;
            const { selection } = view.state;
            if (!(selection instanceof NodeSelection) || selection.node.type.name !== 'image') return false;
            // Let inner interactive controls (the view/edit/delete buttons) handle Space themselves.
            const target = event.target as HTMLElement | null;
            if (target?.closest('button, [role="button"], input, textarea, select, a[href]')) return false;
            // Prevent Space from replacing the selected image node with a text space.
            return true;
          },
        },
      }),
    ];
  },
});
