import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moveCropRect, scaleText, translateAnnotation } from '../src/lib/geometry.ts';

const rect = { id: 'r', type: 'rect', x: 10, y: 20, w: 30, h: 40, color: '#ef4444', strokeWidth: 2 };
const label = { id: 't', type: 'text', x: 100, y: 100, text: 'Label', fontSize: 20, color: '#ef4444' };

test('moving an annotation or the crop stops at the image edges', () => {
  assert.deepEqual(translateAnnotation(rect, 5.4, 5.6, 200, 100), { ...rect, x: 15, y: 26 });
  assert.deepEqual(translateAnnotation(rect, 999, -999, 200, 100), { ...rect, x: 170, y: 0 });
  const arrow = { id: 'a', type: 'arrow', x1: 50, y1: 50, x2: 10, y2: 90, color: '#ef4444', strokeWidth: 2 };
  assert.deepEqual(translateAnnotation(arrow, -999, 999, 200, 100), { ...arrow, x1: 40, y1: 60, x2: 0, y2: 100 });
  assert.deepEqual(moveCropRect({ x: 10, y: 10, w: 50, h: 50 }, 999, 999, 200, 100), { x: 150, y: 50, w: 50, h: 50 });
});

test('scaling a label changes its font size and keeps the opposite corner in place', () => {
  // Without a canvas, text is measured as 0.58 of the font size per character.
  const start = { x: 100, y: 100, w: 58, h: 26 };
  assert.deepEqual(scaleText(label, 2, start, { left: false, top: false }), { ...label, fontSize: 40 });
  assert.deepEqual(scaleText(label, 2, start, { left: true, top: true }), { ...label, fontSize: 40, x: 42, y: 74 });
  assert.equal(scaleText(label, 0.01, start, { left: false, top: false }).fontSize, 8);
});
