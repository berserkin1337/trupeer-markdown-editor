import MarkdownIt from 'markdown-it';
import sanitizeHtml from 'sanitize-html';

const parser = new MarkdownIt({ html: true });
// Checklist items, as the editor shows them: `- [ ] open` and `- [x] done`.
parser.core.ruler.before('inline', 'task_items', ({ tokens }) => {
  let list = '';
  const lists: string[] = [];
  tokens.forEach((token, index) => {
    if (token.type.endsWith('_list_open')) lists.push(list = token.type);
    if (token.type.endsWith('_list_close')) {
      lists.pop();
      list = lists.at(-1) ?? '';
    }
    if (token.type !== 'list_item_open' || list !== 'bullet_list_open') return;
    const text = tokens[index + 2];
    const marker = text?.type === 'inline' ? /^\[([ xX])\](?:\s+|$)/.exec(text.content) : null;
    if (!text || !marker) return;
    text.content = text.content.slice(marker[0].length);
    token.attrSet('class', marker[1] === ' ' ? 'task' : 'task done');
  });
});

const imagePath = /^\/api\/images\/([\w-]+)(?:\/file)?\/?$/;

export function renderExportMarkup(markdown: string) {
  const imageIds = new Set<string>();
  const html = sanitizeHtml(parser.render(markdown), {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, 'img', 'del'],
    allowedAttributes: {
      a: ['href', 'title'],
      img: ['alt', 'data-image-id'],
      code: ['class'],
      li: [{ name: 'class', multiple: true, values: ['task', 'done'] }],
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
