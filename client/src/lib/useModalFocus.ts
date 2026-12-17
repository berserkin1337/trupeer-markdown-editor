import { useLayoutEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';

export function useModalFocus(dialogRef: RefObject<HTMLElement | null>, initialFocusRef = dialogRef, active = true): void {
  const openerRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!active) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && !dialog.contains(focused)) openerRef.current = focused;
    const opener = openerRef.current;
    const background = Array.from(document.querySelectorAll<HTMLElement>('#root, [aria-modal="true"]'))
      .filter((element) => !element.inert && !element.contains(dialog) && !dialog.contains(element));
    background.forEach((element) => { element.inert = true; });
    (initialFocusRef.current ?? dialog).focus({ preventScroll: true });

    function trapTab(event: KeyboardEvent): void {
      if (event.key !== 'Tab' || event.defaultPrevented || !dialog || dialog.inert) return;
      const stops = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter((element) => element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[inert]')
          && element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible');
      const index = stops.findIndex((element) => element === document.activeElement);
      const next = event.shiftKey ? stops.at(-1) : stops[0];
      if (index === -1 || (event.shiftKey ? index === 0 : index === stops.length - 1)) {
        event.preventDefault();
        (next ?? dialog).focus();
      }
    }

    document.addEventListener('keydown', trapTab);
    return () => {
      document.removeEventListener('keydown', trapTab);
      background.forEach((element) => { element.inert = false; });
      // A confirmation and its parent can close together. Wait for the DOM to settle so the
      // confirmation cannot return focus to a control in a dialog that is being removed.
      queueMicrotask(() => {
        if (!dialog.isConnected && opener?.isConnected && !opener.closest('[inert]')) {
          opener.focus({ preventScroll: true });
        }
      });
    };
  }, [active, dialogRef, initialFocusRef]);
}
