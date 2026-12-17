const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
const MOD_LABEL = IS_MAC ? '⌘' : 'Ctrl';

/** The "new document" shortcut. Browsers keep plain ⌘N / Ctrl+N for themselves. */
export const NEW_DOC_SHORTCUT = IS_MAC ? '⌥⌘N' : 'Ctrl+Alt+N';

/** Human-readable shortcut, e.g. "⌘⇧Z" on macOS or "Ctrl+Shift+Z" elsewhere. */
export function modShortcut(key: string, shift = false): string {
  const upper = key.length === 1 ? key.toUpperCase() : key;
  if (IS_MAC) return `${MOD_LABEL}${shift ? '⇧' : ''}${upper}`;
  return `Ctrl+${shift ? 'Shift+' : ''}${upper}`;
}
