import { useRef, useState } from "react";
import type { BaseEntry } from "@/lib/bases";
import { MAX_WRITTEN_ENTRIES } from "@/lib/bases/rules";
import type { EntryWindows } from "./entry-windows";
import type { EntryPlace } from "./lines";

type Entries = ReadonlyMap<string, BaseEntry>;
const NONE: Entries = new Map();
const MOST = MAX_WRITTEN_ENTRIES.toLocaleString("de-DE");

type Held = {
  /** Another filter, order or grouping has others, and then nothing is chosen. */
  windows: EntryWindows;
  entries: Entries;
  /** Those chosen before the range that is being extended. */
  before: Entries;
  isLoading: boolean;
  /** What keeps some of them out. */
  note: string | null;
};

/**
 * The entries chosen to be changed together. It holds the entries themselves, so they stay chosen
 * wherever they move and also while they are not loaded.
 */
export function useChosen(windows: EntryWindows) {
  const none = {
    windows,
    entries: NONE,
    before: NONE,
    isLoading: false,
    note: null,
  };
  const [held, setHeld] = useState<Held>(none);
  const now = held.windows === windows ? held : none;
  const turn = useRef(0);

  async function take(places: EntryPlace[], before: Entries) {
    const mine = ++turn.current;
    setHeld({ ...now, before, isLoading: true, note: null });
    let found: (BaseEntry | undefined)[];
    try {
      found = await windows.collect(places);
    } catch {
      if (turn.current !== mine) return;
      setHeld({
        ...now,
        note: "Die Einträge wurden nicht geladen. Versuche es erneut.",
      });
      return;
    }
    if (turn.current !== mine) return;
    const entries = new Map(before);
    let isFull = false;
    for (const entry of found) {
      if (!entry) continue;
      if (entries.has(entry.id) || entries.size < MAX_WRITTEN_ENTRIES) {
        entries.set(entry.id, entry);
      } else isFull = true;
    }
    setHeld({
      windows,
      entries,
      before,
      isLoading: false,
      note: isFull
        ? `Mehr als ${MOST} Einträge lassen sich nicht zugleich auswählen. Ein Filter führt zu den übrigen.`
        : null,
    });
  }

  return {
    ...now,
    toggle(entry: BaseEntry) {
      turn.current++;
      const entries = new Map(now.entries);
      if (!entries.delete(entry.id)) {
        if (entries.size === MAX_WRITTEN_ENTRIES) {
          setHeld({
            ...now,
            note: `Mehr als ${MOST} Einträge lassen sich nicht zugleich auswählen.`,
          });
          return;
        }
        entries.set(entry.id, entry);
      }
      setHeld({ ...none, entries, before: entries });
    },
    /** Those at these places beside the ones chosen before; `isNew`: the range has just begun. */
    extend: (places: EntryPlace[], isNew: boolean) =>
      void take(places, isNew ? now.entries : now.before),
    only: (places: EntryPlace[]) => void take(places, NONE),
    clear() {
      turn.current++;
      setHeld(none);
    },
    /** Takes over how they are after a change. */
    update(changed: BaseEntry[]) {
      setHeld((held) => {
        const entries = new Map(held.entries);
        for (const entry of changed) {
          if (entries.has(entry.id)) entries.set(entry.id, entry);
        }
        return { ...held, entries, before: entries };
      });
    },
  };
}
export type Chosen = ReturnType<typeof useChosen>;
