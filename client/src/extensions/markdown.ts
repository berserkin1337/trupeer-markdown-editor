/**
 * Markdown round-trip fixes on top of `@tiptap/markdown`.
 *
 * Saving and reopening a document must not change it. The stock parser and renderers miss that in
 * several cases (see client/test/markdown.test.mjs), so the affected hooks are replaced here. This
 * module stays free of React and app imports so the tests can load it directly.
 */
import type { JSONContent, MarkdownParseHelpers, MarkdownRendererHelpers, MarkdownToken, RenderContext } from '@tiptap/core';
import { ListItem, OrderedList, TaskItem } from '@tiptap/extension-list';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Markdown, type MarkdownExtensionOptions } from '@tiptap/markdown';
import { Marked } from 'marked';

const ESCAPED_PUNCTUATION = /\\([!-/:-@[-`{-~])/g;

/* ------------------------------------------- Parser ------------------------------------------- */

/** A private `marked` instance: TipTap registers tokenizers on it, and the default one is global. */
function createMarked(): MarkdownExtensionOptions['marked'] {
  const instance = new Marked();
  // Bare URLs stay plain text, as in the PDF export. Only explicit Markdown links are links.
  instance.use({ tokenizer: { url: () => undefined } });
  return instance as unknown as MarkdownExtensionOptions['marked'];
}

function trimInline(nodes: JSONContent[]): JSONContent[] {
  const result = nodes.map((node) => ({ ...node }));
  while (result.length) {
    const first = result[0]!;
    if (first.type === 'text') first.text = (first.text ?? '').trimStart();
    if (first.type !== 'hardBreak' && first.text !== '') break;
    result.shift();
  }
  while (result.length) {
    const last = result[result.length - 1]!;
    if (last.type === 'text') last.text = (last.text ?? '').trimEnd();
    if (last.type !== 'hardBreak' && last.text !== '') break;
    result.pop();
  }
  return result;
}

/**
 * Markdown images are inline but our image node is a block. Split the surrounding paragraph or
 * heading around each image, so the parsed document always satisfies the editor schema.
 */
function liftImages(node: JSONContent): JSONContent {
  if (!node.content) return node;
  const content = node.content.flatMap((original): JSONContent[] => {
    const child = liftImages(original);
    if ((child.type !== 'paragraph' && child.type !== 'heading')
      || !child.content?.some(({ type }) => type === 'image')) return [child];

    const blocks: JSONContent[] = [];
    let run: JSONContent[] = [];
    const endRun = () => {
      const inline = trimInline(run);
      if (inline.length) blocks.push({ ...child, content: inline });
      run = [];
    };
    for (const inline of child.content) {
      if (inline.type === 'image') {
        endRun();
        blocks.push({ type: 'image', attrs: inline.attrs });
      } else {
        run.push(inline);
      }
    }
    endRun();
    return blocks;
  });
  // List items must start with a paragraph.
  if ((node.type === 'listItem' || node.type === 'taskItem') && content[0]?.type !== 'paragraph') {
    content.unshift({ type: 'paragraph' });
  }
  return { ...node, content };
}

export const FolioMarkdown = Markdown.extend({
  addOptions() {
    return { ...this.parent?.(), marked: createMarked() };
  },
  onBeforeCreate(event) {
    this.parent?.(event);
    const { manager } = this.storage;
    const parse = manager.parse.bind(manager);
    manager.parse = (markdown) => liftImages(parse(markdown));
    // The parent hook has already parsed the initial content with the original method.
    const { content, contentType } = this.editor.options;
    if (contentType === 'markdown' && content && typeof content === 'object' && 'type' in content) {
      this.editor.options.content = liftImages(content as JSONContent);
    }
  },
});

/* ------------------------------------------- Blocks ------------------------------------------- */

/** Escape text that would otherwise start a heading, list, rule or table when parsed again. */
function escapeBlockMarkers(line: string): string {
  if (/^\s*(?:#{1,6}|[-+])(?:\s|$)/.test(line) || /^\s*(?:-+|=+)\s*$/.test(line) || /^\s*[-:|][-:|\s]*$/.test(line)) {
    return line.replace(/\S/, '\\$&');
  }
  return line.replace(/^(\s*\d{1,9})([.)])(?=\s|$)/, '$1\\$2');
}

export const FolioParagraph = Paragraph.extend({
  renderMarkdown(node: JSONContent, h: MarkdownRendererHelpers, ctx: RenderContext) {
    return (this.parent?.(node, h, ctx) ?? '').split('\n').map(escapeBlockMarkers).join('\n');
  },
});

/** Write `- ![…](…)` for an item that holds only an image: a blank first line would end the item. */
function withoutEmptyLead(node: JSONContent): JSONContent {
  const [first, second] = node.content ?? [];
  return first?.type === 'paragraph' && !first.content?.length && second?.type === 'image'
    ? { ...node, content: node.content!.slice(1) }
    : node;
}

export const FolioListItem = ListItem.extend({
  renderMarkdown(node: JSONContent, h: MarkdownRendererHelpers, ctx: RenderContext) {
    return this.parent?.(withoutEmptyLead(node), h, ctx) ?? '';
  },
});

export const FolioTaskItem = TaskItem.extend({
  renderMarkdown(node: JSONContent, h: MarkdownRendererHelpers, ctx: RenderContext) {
    return this.parent?.(withoutEmptyLead(node), h, ctx) ?? '';
  },
});

/**
 * TipTap's own ordered-list tokenizer strips one column too few from nested blocks, which shifts
 * code to the right on every load. `marked` handles these lists correctly, so use its tokens.
 */
export const FolioOrderedList = OrderedList.extend({
  addAttributes() {
    // Letter and roman markers ("a.", "iv.") do not exist in Markdown and would reload as text.
    const { type: _type, ...attributes } = (this.parent?.() ?? {}) as Record<string, object>;
    return attributes;
  },
  markdownTokenizer: null as never,
  parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) => {
    if (token.type !== 'list' || !token.ordered) return [];
    const start = typeof token.start === 'number' ? token.start : 1;
    return h.createNode('orderedList', start === 1 ? {} : { start }, h.parseChildren(token.items ?? []));
  },
});

export const codeBlockMarkdown = {
  parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) =>
    h.createNode('codeBlock', { language: token.lang || null }, token.text ? [h.createTextNode(token.text)] : []),
  renderMarkdown: (node: JSONContent) => {
    const code = (node.content ?? []).map(({ text }) => text ?? '').join('');
    // The fence must be longer than any run of backticks inside the code.
    const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    return `${fence}${node.attrs?.language ?? ''}\n${code}\n${fence}`;
  },
};

/* -------------------------------------- Links and images -------------------------------------- */

function renderTitle(title: unknown): string {
  return typeof title === 'string' && title
    ? ` "${title.replace(/[\\"]/g, '\\$&').replace(/\s*\n\s*/g, ' ')}"`
    : '';
}

export const linkMarkdown = {
  renderMarkdown: (node: JSONContent, h: MarkdownRendererHelpers) =>
    `[${h.renderChildren(node as never)}](${node.attrs?.href ?? ''}${renderTitle(node.attrs?.title)})`,
};

export const imageMarkdown = {
  /** marked token type produced by `![alt](src)`. */
  markdownTokenName: 'image',
  parseMarkdown: (token: MarkdownToken) => ({
    type: 'image',
    attrs: {
      src: typeof token.href === 'string' ? token.href : null,
      // marked only unescapes brackets in the label.
      alt: typeof token.text === 'string' ? token.text.replace(ESCAPED_PUNCTUATION, '$1') : '',
      title: typeof token.title === 'string' ? token.title : null,
    },
  }),
  renderMarkdown: (node: JSONContent, _h: MarkdownRendererHelpers, ctx?: RenderContext) => {
    const alt = String(node.attrs?.alt ?? '').replace(/[\\[\]]/g, '\\$&');
    const src = String(node.attrs?.src ?? '').replace(/[\\()]/g, '\\$&');
    // Inside a list item, a blank line keeps the image separate from the text above it.
    const nested = (ctx?.parentType === 'listItem' || ctx?.parentType === 'taskItem') && ctx.index > 0;
    return `${nested ? '\n' : ''}![${alt}](${src}${renderTitle(node.attrs?.title)})`;
  },
};
