/** Tiny pub/sub so any module (including TipTap node views) can raise a toast without prop drilling. */

export type ToastKind = 'success' | 'error' | 'info';

export type ToastItem = {
  id: number;
  kind: ToastKind;
  message: string;
};

type Listener = (toast: ToastItem) => void;

const listeners = new Set<Listener>();
let nextId = 1;

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emit(kind: ToastKind, message: string): void {
  const item: ToastItem = { id: nextId, kind, message };
  nextId += 1;
  listeners.forEach((listener) => listener(item));
}

export const toast = {
  success(message: string): void {
    emit('success', message);
  },
  error(message: string): void {
    emit('error', message);
  },
  info(message: string): void {
    emit('info', message);
  },
};
