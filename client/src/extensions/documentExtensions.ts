/** The TipTap extensions that make up a Folio document. */
import { ReactNodeViewRenderer } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Code from '@tiptap/extension-code';
import Blockquote from '@tiptap/extension-blockquote';
import { Placeholder } from '@tiptap/extensions';
import { Table, TableRow, TableHeader, TableCell } from '@tiptap/extension-table';
import { TaskList } from '@tiptap/extension-list';
import { common, createLowlight } from 'lowlight';
import CodeBlockView from '../components/CodeBlockView';
import { Image } from './Image';
import { ImageUploadPositions } from './imageUploadPositions';
import {
  FolioListItem,
  FolioMarkdown,
  FolioOrderedList,
  FolioParagraph,
  FolioTaskItem,
  codeBlockMarkdown,
} from './markdown';
import { FolioLink, TypedTable } from './markdownTyping';
import { stickyCodePlugin } from './stickyCode';

/* ---------------------------------------------------------------------------------------------- *
 * Code should never be spellchecked: red squiggles under identifiers and tokens are pure noise.
 * The `spellcheck` attribute is inherited in the DOM, so rendering `spellcheck="false"` on code
 * blocks and inline code turns checking off for exactly those subtrees while prose keeps it.
 * ---------------------------------------------------------------------------------------------- */

const lowlight = createLowlight(common);

const HighlightedCodeBlock = CodeBlockLowlight.extend({
  ...codeBlockMarkdown,
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView, { contentDOMElementTag: 'code' });
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      spellcheck: {
        default: false,
        renderHTML: () => ({ spellcheck: 'false' }),
      },
    };
  },
}).configure({
  lowlight: {
    ...lowlight,
    // Keep untagged blocks and unknown languages as plain text.
    highlightAuto: () => ({ children: [] }),
  },
});

/**
 * `inclusive: false` keeps typing at a code boundary outside the mark: with the stock mark, a
 * caret placed between inline code and a following character (e.g. "`Ref #123`") inherits the
 * code mark from stored marks, so every keystroke was appended *inside* the code instead of
 * producing plain text — there was no way to write between the code and the closing paren.
 * `stickyCodePlugin` keeps an explicit toggle active for more than the first typed character.
 */
const NoSpellCode = Code.extend({
  inclusive: false,
  // Markdown allows bold or linked code. The stock mark excludes every other mark, so editing such
  // text would silently drop its formatting.
  excludes: 'code',
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), stickyCodePlugin()];
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      spellcheck: {
        default: false,
        renderHTML: () => ({ spellcheck: 'false' }),
      },
    };
  },
});

/**
 * Stock blockquotes trap the caret: pressing Enter at the end only adds another paragraph
 * *inside* the quote, so normal text can never follow it. TipTap 3's blockquote still has no
 * native Enter-escape (its only keyboard shortcuts are Mod-Shift-b and Backspace), so we keep
 * supplying it here. Pressing Enter on an empty quoted paragraph lifts it out of the quote,
 * matching the standard Notion/GitHub flow: type the quote, Enter, Enter, keep writing below it.
 */
const ExitableBlockquote = Blockquote.extend({
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      Enter: () => {
        const { selection } = this.editor.state;
        const { $from, empty } = selection;
        if (
          !empty ||
          $from.parent.type.name !== 'paragraph' ||
          $from.parent.content.size !== 0 ||
          $from.node(-1)?.type.name !== 'blockquote'
        ) {
          return false;
        }
        return this.editor.chain().focus().toggleBlockquote().run();
      },
    };
  },
});

export function createDocumentExtensions(onScreenshotEdited: () => void) {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      // Replaced by the NoSpell* variants below (same nodes, plus spellcheck="false").
      codeBlock: false,
      code: false,
      // Replaced by ExitableBlockquote (same node, plus Enter-escape behavior).
      blockquote: false,
      // Link is configured separately below with app-specific options; avoid a duplicate.
      link: false,
      // Replaced by the Folio* variants, which survive a Markdown round trip.
      paragraph: false,
      listItem: false,
      orderedList: false,
      // Not present in v2 and unused here — keep the schema/markdown surface identical to v2.
      underline: false,
      // v2 StarterKit had no trailing node. A trailing empty paragraph would add a trailing
      // "\n\n" on serialize and break markdown round-trip for docs ending in a blockquote/table.
      trailingNode: false,
    }),
    FolioParagraph,
    FolioListItem,
    FolioOrderedList,
    ExitableBlockquote,
    HighlightedCodeBlock,
    NoSpellCode,
    FolioLink.configure({
      openOnClick: false,
      autolink: true,
      linkOnPaste: true,
      HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
    }),
    Placeholder.configure({
      placeholder: 'Start writing — or drop a screenshot right here…',
    }),
    Table.configure({ resizable: false, renderWrapper: true }),
    TypedTable,
    TableRow,
    TableHeader,
    TableCell,
    TaskList,
    FolioTaskItem.configure({ nested: true }),
    // Saving the document records the screenshot edit as its own version.
    Image.configure({ onEdited: onScreenshotEdited }),
    ImageUploadPositions,
    FolioMarkdown,
  ];
}
