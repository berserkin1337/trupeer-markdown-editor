/**
 * Custom TipTap image node.
 *
 * Markdown convention: `![alt](/api/images/<id>)` — the node view (DocImage) parses the id,
 * fetches the image metadata and draws the original image + live annotation overlay. Serialization
 * writes the same reference back, so stored markdown always follows the shared contract.
 */
import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { MarkdownNodeSpec } from 'tiptap-markdown';
import DocImage from '../components/DocImage';

const imageMarkdown: MarkdownNodeSpec = {
  serialize(state, node) {
    const alt = state.esc(typeof node.attrs.alt === 'string' ? node.attrs.alt : '');
    const src = String(node.attrs.src ?? '').replace(/[()]/g, '\\$&');
    const rawTitle = typeof node.attrs.title === 'string' ? node.attrs.title : '';
    const title = rawTitle ? ` "${rawTitle.replace(/"/g, '\\"')}"` : '';
    state.write(`![${alt}](${src}${title})`);
    state.closeBlock(node);
  },
};

export const Image = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  draggable: false,
  selectable: true,

  addAttributes() {
    return {
      src: { default: null },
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

  addStorage() {
    return { markdown: imageMarkdown };
  },
});
