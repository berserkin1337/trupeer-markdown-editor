import MarkdownIt from 'markdown-it';
import sanitizeHtml from 'sanitize-html';

const parser = new MarkdownIt({ html: true });
const imagePath = /^\/api\/images\/([\w-]+)(?:\/file)?\/?$/;

export function renderExportMarkup(markdown: string) {
  const imageIds = new Set<string>();
  const html = sanitizeHtml(parser.render(markdown), {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, 'img', 'del'],
    allowedAttributes: {
      a: ['href', 'title'],
      img: ['alt', 'data-image-id'],
      code: ['class'],
      ol: ['start'],
      td: ['colspan', 'rowspan'],
      th: ['colspan', 'rowspan'],
    },
    transformTags: {
      img: (_tag, attributes): sanitizeHtml.Tag => {
        const alt = attributes.alt ?? 'Screenshot';
        const base = 'https://folio-export.invalid';
        const source = attributes.src ?? '';
        const src = URL.canParse(source, base) ? new URL(source, base) : null;
        const id = src && imagePath.exec(src.pathname)?.[1];
        if (!id) return { tagName: 'span', attribs: {}, text: `[Image: ${alt}]` };
        imageIds.add(id);
        return { tagName: 'img', attribs: { alt, 'data-image-id': id } };
      },
    },
  });
  return { html, imageIds };
}
