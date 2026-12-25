import { useSyncExternalStore } from "react";
import type { AppEntry, AppPerson } from "@/lib/apps";
import { useAppScene } from "./data";

/** `round`: the one that it was asked for in. */
export type KnownEntry = { entry: AppEntry; round: number };

/**
 * The entries of a page as they were told last, by the block that shows them, null for the page itself. What is changed
 * is based on these, and an answer of an earlier round does not take the place of a later one.
 */
export class KnownEntries {
  #places = new Map<string | null, Map<string, KnownEntry>>();
  #listeners = new Set<() => void>();

  note(blockId: string | null, entries: AppEntry[], round: number) {
    const place = this.#places.get(blockId) ?? new Map<string, KnownEntry>();
    this.#places.set(blockId, place);
    for (const entry of entries) {
      if ((place.get(entry.id)?.round ?? 0) <= round) {
        place.set(entry.id, { entry, round });
      }
    }
    for (const listener of this.#listeners) listener();
  }

  find = (blockId: string | null, entryId: string): KnownEntry | undefined =>
    this.#places.get(blockId)?.get(entryId);

  /** Whom the entries name in a field. */
  people(blockId: string | null, fieldId: string): AppPerson[] {
    const people = new Map<string, AppPerson>();
    for (const { entry } of this.#places.get(blockId)?.values() ?? []) {
      const value = entry.values[fieldId];
      if (typeof value === "object" && "id" in value) {
        people.set(value.id, { id: value.id, name: value.name });
      }
    }
    return [...people.values()];
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
}

/** Undefined as long as nothing was told of it. */
export function useKnownEntry(
  blockId: string | null,
  entryId: string | null,
): KnownEntry | undefined {
  const { known } = useAppScene();
  const find = () =>
    entryId === null ? undefined : known.find(blockId, entryId);
  return useSyncExternalStore(known.subscribe, find, find);
}
