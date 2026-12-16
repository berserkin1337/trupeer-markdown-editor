/**
 * Undo/redo state machine for the screenshot editor.
 *
 * History is a stack of immutable `{ annotations, crop }` snapshots. A snapshot is pushed only
 * when an operation is committed (pointerup, style click, text commit) — never on pointermove.
 * Drags and live text edits update the working state through `preview`, then `commit` (push the
 * pre-drag baseline) or `restore` (silently roll back) when the gesture ends.
 */
import type { Annotation, Crop } from '../types';

export type Tool = 'select' | 'rect' | 'ellipse' | 'arrow' | 'text' | 'blur' | 'crop';

export type Snapshot = {
  annotations: Annotation[];
  crop: Crop;
};

export type EditorState = Snapshot & {
  tool: Tool;
  selectedId: string | null;
  past: Snapshot[];
  future: Snapshot[];
};

export type EditorAction =
  | { type: 'tool'; tool: Tool }
  | { type: 'select'; id: string | null }
  | { type: 'preview'; annotations: Annotation[]; crop: Crop }
  | { type: 'restore'; baseline: Snapshot; selectedId?: string | null; tool?: Tool }
  | { type: 'commit'; baseline: Snapshot; working: Snapshot; selectedId?: string | null; tool?: Tool }
  | { type: 'undo' }
  | { type: 'redo' };

export function snapshotOf(state: Snapshot): Snapshot {
  return { annotations: state.annotations, crop: state.crop };
}

export function createEditorState(initial: Snapshot): EditorState {
  return { annotations: initial.annotations, crop: initial.crop, tool: 'select', selectedId: null, past: [], future: [] };
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case 'tool':
      return { ...state, tool: action.tool, selectedId: null };

    case 'select':
      return state.selectedId === action.id ? state : { ...state, selectedId: action.id };

    case 'preview':
      return { ...state, annotations: action.annotations, crop: action.crop };

    case 'restore':
      return {
        ...state,
        annotations: action.baseline.annotations,
        crop: action.baseline.crop,
        selectedId: action.selectedId !== undefined ? action.selectedId : state.selectedId,
        tool: action.tool ?? state.tool,
      };

    case 'commit':
      return {
        annotations: action.working.annotations,
        crop: action.working.crop,
        past: [...state.past, action.baseline],
        future: [],
        selectedId: action.selectedId !== undefined ? action.selectedId : state.selectedId,
        tool: action.tool ?? state.tool,
      };

    case 'undo': {
      const previous = state.past[state.past.length - 1];
      if (!previous) return state;
      return {
        annotations: previous.annotations,
        crop: previous.crop,
        past: state.past.slice(0, -1),
        future: [snapshotOf(state), ...state.future],
        selectedId: null,
        tool: state.tool,
      };
    }

    case 'redo': {
      const next = state.future[0];
      if (!next) return state;
      return {
        annotations: next.annotations,
        crop: next.crop,
        past: [...state.past, snapshotOf(state)],
        future: state.future.slice(1),
        selectedId: null,
        tool: state.tool,
      };
    }
  }
}
