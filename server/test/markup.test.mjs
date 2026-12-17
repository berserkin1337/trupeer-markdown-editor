import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderExportMarkup } from '../dist/exports/markup.js';

const html = (markdown) => renderExportMarkup(markdown).html.replace(/\n/g, '');

test('checklists export as checkboxes', () => {
  assert.equal(html('- [x] **Done**\n- [ ] Open\n- Plain'),
    '<ul><li class="task done"><strong>Done</strong></li><li class="task">Open</li><li>Plain</li></ul>');
  assert.equal(html('- [ ] Parent\n  - [X] Child'),
    '<ul><li class="task">Parent<ul><li class="task done">Child</li></ul></li></ul>');
  assert.match(html('- [ ] Loose\n\n- [x] Items'), /<li class="task"><p>Loose<\/p><\/li><li class="task done"><p>Items<\/p>/);
});

test('text that only resembles a checklist is unchanged', () => {
  assert.equal(html('[ ] paragraph'), '<p>[ ] paragraph</p>');
  assert.equal(html('1. [ ] step'), '<ol><li>[ ] step</li></ol>');
  assert.equal(html('- [x](https://example.com)'), '<ul><li><a href="https://example.com">x</a></li></ul>');
});
