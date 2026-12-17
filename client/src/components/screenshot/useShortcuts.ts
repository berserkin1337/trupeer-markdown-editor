/**
 * Keyboard shortcuts of the screenshot editor. They are caught before the document editor behind the
 * dialog can see them.
 */
import { useEffect, useRef } from 'react';
import type { Tool } from '../../lib/editorState';
import { TOOLS } from './tools';

type Actions = {
  save: () => void;
  undo: () => void;
  redo: () => void;
  escape: () => void;
  selectTool: (tool: Tool) => void;
  /** These return false when they do not apply, which leaves the key to the browser. */
  deleteSelected: () => boolean;
  editSelected: () => boolean;
};

export function useShortcuts(actions: Actions, { disabled }: { disabled: boolean }): void {
  const handlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  handlerRef.current = (event) => {
    if (!disabled && run(event, actions)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handlerRef.current(event);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, []);
}

/** Returns whether the key was used. */
function run(event: KeyboardEvent, actions: Actions): boolean {
  const key = event.key.toLowerCase();
  const target = event.target instanceof HTMLElement ? event.target : null;
  const typing = target !== null && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

  if (event.metaKey || event.ctrlKey) {
    if (key === 's') actions.save();
    else if (typing) return false;
    else if (key === 'z' && !event.shiftKey) actions.undo();
    else if (key === 'z' || key === 'y') actions.redo();
    else return false;
    return true;
  }
  if (typing || (target?.closest('button') && (key === 'enter' || key === ' '))) return false;

  if (key === 'escape') {
    actions.escape();
    return true;
  }
  if (key === 'delete' || key === 'backspace') return actions.deleteSelected();
  if (key === 'enter') return actions.editSelected();

  const tool = event.altKey ? undefined : TOOLS.find(({ shortcut }) => shortcut === key);
  if (tool) actions.selectTool(tool.id);
  return tool !== undefined;
}
