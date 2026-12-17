import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Editor, Node } from '@tiptap/core';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import Code from '@tiptap/extension-code';
import CodeBlock from '@tiptap/extension-code-block';
import Link from '@tiptap/extension-link';
import { TaskList } from '@tiptap/extension-list';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import StarterKit from '@tiptap/starter-kit';
import {
  FolioListItem, FolioMarkdown, FolioOrderedList, FolioParagraph, FolioTaskItem,
  codeBlockMarkdown, imageMarkdown, linkMarkdown,
} from '../src/extensions/markdown.ts';
import { replaceDocument } from '../src/lib/replaceDocument.ts';
import { stickyCodePlugin } from '../src/extensions/stickyCode.ts';

// Same node as src/extensions/Image.ts, without its React view.
const Image = Node.create({
  name: 'image', group: 'block', atom: true, ...imageMarkdown,
  addAttributes: () => ({ src: { default: null }, alt: { default: '' }, title: { default: null } }),
});

function open(content) {
  const editor = new Editor({
    element: null,
    content,
    contentType: 'markdown',
    extensions: [
      StarterKit.configure({
        paragraph: false, listItem: false, orderedList: false, code: false, codeBlock: false,
        link: false, underline: false, trailingNode: false,
      }),
      FolioParagraph, FolioListItem, FolioOrderedList, TaskList, FolioTaskItem.configure({ nested: true }),
      CodeBlock.extend(codeBlockMarkdown),
      Code.extend({ inclusive: false, excludes: 'code', addProseMirrorPlugins: () => [stickyCodePlugin()] }),
      Link.extend(linkMarkdown), Table, TableRow, TableHeader, TableCell, Image, FolioMarkdown,
    ],
  });
  editor.state.doc.check();
  return editor;
}

const summary = (node) => node.isText
  ? node.text + (node.marks.length ? `{${node.marks.map(({ type }) => type.name)}}` : '')
  : `${node.type.name}(${node.children.map(summary).join(', ')})`;

/** The first save may normalize the Markdown, but must not change the document or drift further. */
function roundTrip(markdown, expected) {
  const first = open(markdown);
  if (expected) assert.equal(summary(first.state.doc), `doc(${expected})`);
  const saved = first.getMarkdown();
  const second = open(saved);
  assert.deepEqual(second.getJSON(), first.getJSON(), `reloading changed the document: ${JSON.stringify(saved)}`);
  assert.equal(second.getMarkdown(), saved);
  return first;
}

const cases = {
  'code in an ordered list': ['1. b\n\n   ```js\n   if (x) {\n     y\n   }\n   ```', 'orderedList(listItem(paragraph(b), codeBlock(if (x) {\n  y\n})))'],
  'code in a two-digit item': ['10. b\n\n    ```\n    x\n    ```', 'orderedList(listItem(paragraph(b), codeBlock(x)))'],
  'code in a bullet list': ['- b\n\n  ```\n  x\n\n    y\n  ```', 'bulletList(listItem(paragraph(b), codeBlock(x\n\n  y)))'],
  'code in a task list': ['- [ ] b\n\n  ```\n  x\n  ```', 'taskList(taskItem(paragraph(b), codeBlock(x)))'],
  'code with an indented fence': [' ```js\n x\n ```', 'codeBlock(x)'],
  'code containing a fence': ['````md\n```js\nx\n```\n````', 'codeBlock(```js\nx\n```)'],
  'bold and linked code': ['**`a`** [`b`](http://x.com)', 'paragraph(a{bold,code},  , b{link,code})'],
  'empty code': ['```js\n```', 'codeBlock()'],
  'nested ordered lists': ['3. a **b**\n   1. c\n   2. d\n4. e', 'orderedList(listItem(paragraph(a , b{bold}), orderedList(listItem(paragraph(c)), listItem(paragraph(d)))), listItem(paragraph(e)))'],
  'escaped heading': ['\\# x', 'paragraph(# x)'],
  'escaped list number': ['1\\. x', 'paragraph(1. x)'],
  'escaped bullets': ['\\- x\n\n\\+ y', 'paragraph(- x), paragraph(+ y)'],
  'escaped rule': ['\\---', 'paragraph(---)'],
  'escaped underline after a line': ['x\n\\===', 'paragraph(x\n===)'],
  'escaped marker in a list': ['- \\# x', 'bulletList(listItem(paragraph(# x)))'],
  'ordinary punctuation': ['3.5 -x #tag --flag', 'paragraph(3.5 -x #tag --flag)'],
  'link title with quotes': ['[t](http://x.com "a \\"q\\" \\\\")', 'paragraph(t{link})'],
  'plain URL': ['see http://x.com/a\\_b and a@b.co', 'paragraph(see http://x.com/a_b and a@b.co)'],
  'linked URL': ['[http://x.com/a\\_b](http://x.com/a_b)', 'paragraph(http://x.com/a_b{link})'],
  'image inside text': ['text ![a](/x) more', 'paragraph(text), image(), paragraph(more)'],
  'images on consecutive lines': ['![a](/x)\n![b](/y)', 'image(), image()'],
  'image inside a link': ['[![a](/x)](http://x.com)', 'image()'],
  'image in a heading': ['# t ![a](/x)', 'heading(t), image()'],
  'image-only list item': ['- ![a](/x)\n- b', 'bulletList(listItem(paragraph(), image()), listItem(paragraph(b)))'],
  'image-only ordered item': ['1. ![a](/x)\n2. b', 'orderedList(listItem(paragraph(), image()), listItem(paragraph(b)))'],
  'image-only task': ['- [x] ![a](/x)', 'taskList(taskItem(paragraph(), image()))'],
  'image below list text': ['- item\n\n  ![a](/x)\n- b', 'bulletList(listItem(paragraph(item), image()), listItem(paragraph(b)))'],
  'image below ordered text': ['1. item\n   ![a](/x)\n2. b', 'orderedList(listItem(paragraph(item), image()), listItem(paragraph(b)))'],
  'image below task text': ['- [ ] item\n\n  ![a](/x)', 'taskList(taskItem(paragraph(item), image()))'],
  'image in a table': ['| h |\n| --- |\n| ![a](/x) |', 'table(tableRow(tableHeader(paragraph(h))), tableRow(tableCell(image())))'],
};
for (const [name, [markdown, expected]] of Object.entries(cases)) {
  test(`round trip: ${name}`, () => { roundTrip(markdown, expected); });
}

test('image alt text and titles keep backslashes, brackets and quotes', () => {
  const { attrs } = roundTrip('![a\\\\b \\[c\\]](/x "t \\"q\\" \\\\")').state.doc.firstChild;
  assert.equal(attrs.alt, 'a\\b [c]');
  assert.equal(attrs.title, 't "q" \\');
});

test('link titles keep quotes', () => {
  const { marks } = roundTrip('[t](http://x.com "a \\"q\\"")').state.doc.firstChild.firstChild;
  assert.equal(marks[0].attrs.title, 'a "q"');
});

test('toggled inline code covers all typed text, and typing beside code stays plain', () => {
  const { doc } = open('a').state;
  let state = EditorState.create({ doc, selection: TextSelection.atEnd(doc), plugins: [stickyCodePlugin()] });
  const type = (text) => { for (const c of text) state = state.apply(state.tr.insertText(c)); };
  const code = state.schema.marks.code.create();
  type(' ');
  state = state.apply(state.tr.addStoredMark(code));
  type('bcd');
  state = state.apply(state.tr.removeStoredMark(code));
  type(' e');
  assert.equal(summary(state.doc), 'doc(paragraph(a , bcd{code},  e))');
});

const samples = new URL('../../samples/', import.meta.url);
for (const entry of readdirSync(samples, { withFileTypes: true })) {
  const file = new URL(`${entry.name}/document.md`, samples);
  if (!entry.isDirectory() || !existsSync(file)) continue;
  test(`round trip: sample ${entry.name}`, () => { roundTrip(readFileSync(file, 'utf8')); });
}

test('a newer copy replaces only what changed and keeps the caret in place', () => {
  const pairs = [
    ['one\n\nxy', 'one more\n\nxy'], ['aa\n\nxy', 'aaa\n\nxy'], ['aaa\n\nxy', 'a\n\nxy'],
    ['x\n\nxy', '- x\n- y\n\nxy'], ['- a\n- b\n\nxy', 'a\n\nxy'], ['# a\n\nxy', 'a\n\nxy'],
    ['| h |\n| --- |\n| a |\n\nxy', '| h | i |\n| --- | --- |\n| a | b |\n\nxy'], ['a **b**\n\nxy', 'a b\n\nxy'],
    ['a\n\na\n\nxy', 'a\n\na\n\na\n\nxy'], ['![a](/x)\n\nxy', 'xy'], ['> a\n\nxy', '> - a\n>   - b\n\nxy'],
  ];
  for (const [from, to] of pairs) {
    const { doc } = open(from).state;
    const next = open(to).state.doc;
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, doc.content.size - 2) });
    const updated = state.apply(replaceDocument(state, doc.type.schema.nodeFromJSON(next.toJSON())));
    updated.doc.check();
    assert.deepEqual(updated.doc.toJSON(), next.toJSON(), to);
    assert.equal(updated.selection.$from.parent.textContent, 'xy', to);
    assert.equal(updated.selection.$from.parentOffset, 1, to);
  }
  const { state } = open('same');
  assert.equal(replaceDocument(state, state.doc), null);
});
