import { useSyncExternalStore } from 'react';

/** How long the “Moved to trash · Undo” notice stays, unless hovered or focused. */
export const UNDO_TIMEOUT_MS = 7000;

export interface UndoOffer {
  /** Increases with every offer, so a new deletion restarts the timer. */
  id: number;
  /** Optional name of what was deleted, shown in the notice. */
  name?: string;
  undo: () => Promise<void>;
}

let current: UndoOffer | null = null;
let nextId = 1;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Shows the notice; a newer deletion replaces an older one (only the last can be undone). */
export function offerUndo(offer: Omit<UndoOffer, 'id'>) {
  current = { ...offer, id: nextId++ };
  emit();
}

/** Hides the notice, but only if it still shows the given offer. */
export function dismissUndo(id?: number) {
  if (!current || (id !== undefined && current.id !== id)) return;
  current = null;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useUndoOffer() {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}
