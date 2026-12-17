/** Typing into a label: a transparent textarea placed over the text that the canvas draws. */
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { TextAnnotation } from '../../types';
import { measureText } from '../../lib/geometry';
import { FONT_FAMILY, LINE_HEIGHT } from '../../lib/render';
import type { AnnotationStore } from './useAnnotations';
import type { CanvasView } from './useCanvasView';

type Edit = { id: string; isNew: boolean };

export function useTextEditing(store: AnnotationStore, view: CanvasView | null) {
  const { gesture } = store;
  const [edit, setEdit] = useState<Edit | null>(null);
  // Finishing also blurs the textarea, which would finish a second time.
  const editRef = useRef<Edit | null>(edit);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  function update(next: Edit | null): void {
    editRef.current = next;
    setEdit(next);
  }

  function start(annotation: TextAnnotation, isNew = false): void {
    if (gesture.isActive()) return;
    gesture.begin();
    if (isNew) gesture.previewAnnotation(annotation);
    else store.select(annotation.id);
    update({ id: annotation.id, isNew });
  }

  function current(id: string): TextAnnotation | undefined {
    const annotation = store.snapshot().annotations.find((candidate) => candidate.id === id);
    return annotation?.type === 'text' ? annotation : undefined;
  }

  function finish(keep = true): void {
    const finished = editRef.current;
    if (!finished) return;
    update(null);
    if (keep && current(finished.id)?.text.trim()) gesture.commit({ selectedId: finished.id, tool: 'select' });
    else gesture.cancel({ selectedId: finished.isNew ? null : finished.id, tool: 'select' });
  }

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!edit || !textarea) return;
    textarea.focus();
    if (edit.isNew) textarea.select();
    else textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }, [edit]);

  function handleKeyDown(event: KeyboardEvent): void {
    const cancel = event.key === 'Escape';
    if (!cancel && (event.key !== 'Enter' || event.shiftKey)) return;
    event.preventDefault();
    event.stopPropagation();
    finish(!cancel);
  }

  const annotation = edit && current(edit.id);
  let element: ReactNode = null;
  if (annotation && view) {
    const { scale, offsetX, offsetY } = view;
    const size = measureText(annotation.text, annotation.fontSize);
    const fontSize = annotation.fontSize * scale;
    // The canvas draws glyphs at the top of each line, while CSS adds half of the spare line height above them.
    const halfLeading = (fontSize * (LINE_HEIGHT - 1)) / 2;
    element = (
      <textarea
        ref={textareaRef}
        className="text-inline-editor"
        style={{
          left: annotation.x * scale - offsetX,
          top: annotation.y * scale - offsetY - halfLeading,
          width: Math.max(size.width * scale + 24, 72),
          height: Math.max(size.height * scale + halfLeading * 2, fontSize * LINE_HEIGHT),
          fontSize,
          lineHeight: LINE_HEIGHT,
          fontFamily: FONT_FAMILY,
          color: 'transparent',
          caretColor: annotation.color,
        }}
        value={annotation.text}
        wrap="off"
        spellCheck={false}
        aria-label="Annotation text"
        onChange={(event) => gesture.previewAnnotation({ ...annotation, text: event.target.value })}
        onKeyDown={handleKeyDown}
        onBlur={() => finish()}
      />
    );
  }

  return {
    element,
    editingId: edit?.id ?? null,
    isEditing: () => editRef.current !== null,
    start,
    finish,
    /** Placing a label focuses its textarea; the rest of that click must not take the focus back. */
    keepFocus(event: MouseEvent): void {
      if (editRef.current && event.target !== textareaRef.current) event.preventDefault();
    },
  };
}
