import { useSyncExternalStore } from "react";

/**
 * The last task deleted in this tab per project, for "Rückgängig". It holds ids only, survives a
 * reload, and its prefix makes signing out drop it like unsent input.
 */
export type Deletion = {
  taskId: string;
  version: number;
  /** The view behind the deleted task has not been loaded anew yet. */
  stale: boolean;
};

const keyOf = (projectId: string) => `buketz.unsent:deleted:${projectId}`;
const listeners = new Set<() => void>();
// Also without storage the notice has to appear.
const memory = new Map<string, string | null>();

function read(key: string): string | null {
  if (!memory.has(key)) {
    let kept: string | null = null;
    try {
      kept = sessionStorage.getItem(key);
    } catch {
      // No storage: nothing was kept.
    }
    memory.set(key, kept);
  }
  return memory.get(key)!;
}

export function rememberDeletion(projectId: string, deletion: Deletion | null) {
  const key = keyOf(projectId);
  const text = deletion && JSON.stringify(deletion);
  memory.set(key, text);
  try {
    if (text) sessionStorage.setItem(key, text);
    else sessionStorage.removeItem(key);
  } catch {
    // Without storage the notice does not survive a reload.
  }
  listeners.forEach((listener) => listener());
}

export function forgetDeletion(projectId: string, taskId: string) {
  const text = read(keyOf(projectId));
  if (text && (JSON.parse(text) as Deletion).taskId === taskId) {
    rememberDeletion(projectId, null);
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useLastDeletion(projectId: string): Deletion | null {
  const text = useSyncExternalStore(
    subscribe,
    () => read(keyOf(projectId)),
    () => null,
  );
  return text ? (JSON.parse(text) as Deletion) : null;
}
