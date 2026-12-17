/**
 * Tells the app's other tabs in this browser what changed. Messages carry no content: a tab that
 * receives one reads the current state from the API, exactly as it does when it regains focus.
 */
export type SyncMessage =
  /** A document was created, saved, restored or deleted. */
  | { type: 'doc'; id: string }
  /** Screenshot edits changed; without an ID, any screenshot may have. */
  | { type: 'image'; id?: string };

type Listener = (message: SyncMessage) => void;

const listeners = new Set<Listener>();

/** Notify listeners in this tab only. */
export function notifyThisTab(message: SyncMessage): void {
  for (const listener of listeners) listener(message);
}

function openChannel(): BroadcastChannel | null {
  try {
    const channel = new BroadcastChannel('folio.sync.v1');
    channel.onmessage = (event: MessageEvent<SyncMessage>) => notifyThisTab(event.data);
    return channel;
  } catch {
    // Without a channel, tabs still catch up when they regain focus.
    return null;
  }
}

const channel = openChannel();

/** Notify the other tabs. This tab already knows about its own change. */
export function notifyOtherTabs(message: SyncMessage): void {
  try {
    channel?.postMessage(message);
  } catch {
    // A missed message must not turn a successful save into an error.
  }
}

export function onSync(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
