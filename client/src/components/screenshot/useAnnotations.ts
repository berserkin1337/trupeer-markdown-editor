/**
 * The annotations, crop, selection, undo history and styles being edited.
 *
 * Anything done by dragging or typing is a gesture: `begin` remembers the starting point, `preview`
 * shows intermediate states, and `commit` or `cancel` ends it. A gesture is one undo step.
 */
import { useMemo, useReducer, useRef, useState } from 'react';
import type { Annotation, ImageMeta } from '../../types';
import { createEditorState, editorReducer, snapshotOf, type Snapshot, type Tool } from '../../lib/editorState';
import { createStyleScale, replaceAnnotation, styleAnnotation, type StyleDefaults } from '../../lib/geometry';

const same = (a: Snapshot, b: Snapshot) => JSON.stringify(snapshotOf(a)) === JSON.stringify(snapshotOf(b));

export type AnnotationStore = ReturnType<typeof useAnnotations>;

export function useAnnotations(meta: ImageMeta) {
  const initial = useMemo<Snapshot>(() => ({ annotations: meta.annotations, crop: meta.crop }), [meta]);
  const { scale, defaults: initialDefaults } = useMemo(() => createStyleScale(meta.width, meta.height), [meta.width, meta.height]);
  const [state, dispatch] = useReducer(editorReducer, initial, createEditorState);
  const [defaults, setDefaults] = useState<StyleDefaults>(initialDefaults);
  const dirty = useMemo(() => !same(state, initial), [state.annotations, state.crop, initial]);

  // Pointer events can arrive before React renders again, so gestures read the latest values here.
  const latest = useRef<Snapshot>(state);
  latest.current = snapshotOf(state);
  const baseline = useRef<Snapshot | null>(null);

  const selected = state.annotations.find((annotation) => annotation.id === state.selectedId) ?? null;

  function preview(change: Partial<Snapshot>): void {
    if (!baseline.current) return;
    latest.current = { ...latest.current, ...change };
    dispatch({ type: 'preview', ...latest.current });
  }

  const gesture = {
    isActive: () => baseline.current !== null,
    begin(): void {
      baseline.current = latest.current;
    },
    preview,
    /** Shows `annotation` in place of the one with the same id, or adds it. */
    previewAnnotation(annotation: Annotation): void {
      const { annotations } = latest.current;
      const exists = annotations.some(({ id }) => id === annotation.id);
      preview({ annotations: exists ? replaceAnnotation(annotations, annotation.id, annotation) : [...annotations, annotation] });
    },
    commit(after: { selectedId?: string | null; tool?: Tool } = {}): void {
      const start = baseline.current;
      if (!start) return;
      baseline.current = null;
      if (same(start, latest.current)) dispatch({ type: 'restore', baseline: start, ...after });
      else dispatch({ type: 'commit', baseline: start, working: latest.current, ...after });
    },
    cancel(after: { selectedId?: string | null; tool?: Tool } = {}): void {
      const start = baseline.current;
      if (!start) return;
      baseline.current = null;
      latest.current = start;
      dispatch({ type: 'restore', baseline: start, ...after });
    },
  };

  /** Applies a change that is complete at once, as its own undo step. */
  function apply(change: Partial<Snapshot>, selectedId: string | null): void {
    if (gesture.isActive()) return;
    gesture.begin();
    preview(change);
    gesture.commit({ selectedId });
  }

  return {
    state,
    selected,
    dirty,
    scale,
    defaults,
    gesture,
    snapshot: () => latest.current,
    select: (id: string | null) => dispatch({ type: 'select', id }),
    setTool: (tool: Tool) => dispatch({ type: 'tool', tool }),
    undo: () => !gesture.isActive() && dispatch({ type: 'undo' }),
    redo: () => !gesture.isActive() && dispatch({ type: 'redo' }),
    /** Restyles the selection or, when nothing is selected, what is drawn next. */
    applyStyle(patch: Partial<StyleDefaults>): void {
      if (!selected) setDefaults((previous) => ({ ...previous, ...patch }));
      else apply({ annotations: replaceAnnotation(state.annotations, selected.id, styleAnnotation(selected, patch)) }, selected.id);
    },
    deleteSelected(): void {
      if (selected) apply({ annotations: state.annotations.filter(({ id }) => id !== selected.id) }, null);
    },
    resetCrop: () => apply({ crop: null }, state.selectedId),
  };
}
