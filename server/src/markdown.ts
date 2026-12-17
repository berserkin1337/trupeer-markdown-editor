import MarkdownIt from 'markdown-it';

const parser = new MarkdownIt();
const imageId = /^\/api\/images\/([\w-]+)$/;

export function referencedImages(markdown: string): Set<string> {
  const ids = new Set<string>();
  if (!markdown.includes('/api/images/')) return ids;
  for (const block of parser.parse(markdown, {})) {
    for (const inline of block.children ?? []) {
      if (inline.type !== 'image') continue;
      const id = imageId.exec(inline.attrGet('src') ?? '')?.[1];
      if (id) ids.add(id);
    }
  }
  return ids;
}
