import { useEffect, useRef, useState } from "react";
import type { BaseEntry } from "@/lib/bases";
import type { EntryWindows, Snapshot } from "./entry-windows";
import { pageOf, type EntryPlace, type Section } from "./lines";

/**
 * The way from an open entry to the next one of its view, by the order of the filter, the sorting and the
 * groups alone, whatever shows them.
 */

/** Where an entry stands, or stood before a change took it out of there. */
export type EntryStand = {
  /** Of its section. */
  key: string;
  /** Of that section among all, for when its group goes with it. */
  index: number;
  offset: number;
};

/** What stands before (-1) or behind (1) a place. `hasLeft`: the entry is gone, the next one took its place. */
export function neighbourOf(
  sections: Section[],
  { key, index, offset }: EntryStand,
  by: 1 | -1,
  hasLeft: boolean,
): (EntryPlace & { index: number }) | null {
  let at = sections.findIndex((section) => section.key === key);
  let next: number;
  if (at < 0) {
    at = by > 0 ? index : Math.min(index, sections.length) - 1;
    next = by > 0 ? 0 : (sections[at]?.count ?? 0) - 1;
  } else if (by > 0) next = hasLeft ? offset : offset + 1;
  else next = Math.min(offset, sections[at]!.count) - 1;
  for (;;) {
    const section = sections[at];
    if (!section) return null;
    if (next < 0) next = (sections[--at]?.count ?? 0) - 1;
    else if (next >= section.count) {
      at++;
      next = 0;
    } else return { section, offset: next, index: at };
  }
}

const standOf = (
  sections: Section[],
  { key, offset }: { key: string; offset: number },
): EntryStand => ({
  key,
  offset,
  index: Math.max(
    0,
    sections.findIndex((section) => section.key === key),
  ),
});

/** Before all others. */
const START: EntryStand = { key: "", index: 0, offset: 0 };

type Known = {
  id: string;
  /** Another filter or order is another way. */
  windows: EntryWindows;
  stand: EntryStand | null;
  /** As it was when the way led to it, until it is loaded by itself. */
  entry: BaseEntry | null;
};

export function useEntrySteps({
  id,
  windows,
  shown,
  closed,
  onStep,
}: {
  /** Of the open entry. */
  id: string | null;
  windows: EntryWindows;
  shown: Snapshot;
  /** The keys of the closed groups, whose entries are left out. */
  closed: ReadonlySet<string>;
  onStep: (id: string) => void;
}) {
  const { sections } = shown;
  const [last, setLast] = useState<Known | null>(null);
  /** What is being opened, before the address names it. */
  const [coming, setComing] = useState<Known | null>(null);
  const known =
    [coming, last].find((one) => one?.id === id && one.windows === windows) ??
    null;
  const found = id === null ? undefined : windows.locate(id, known?.stand?.key);
  // Others move it. Out of its group or the filter it keeps the place that it had.
  const stand = found
    ? standOf(sections, { key: found.page.section.key, offset: found.offset })
    : (known?.stand ?? null);
  if (id !== null && stand) {
    const had = known?.stand;
    if (
      had?.key !== stand.key ||
      had.offset !== stand.offset ||
      had.index !== stand.index
    ) {
      setLast({ id, windows, stand, entry: known?.entry ?? null });
      if (known && known === coming) setComing(null);
    }
  }

  const waysFrom = (from: EntryStand, by: 1 | -1, hasLeft: boolean) =>
    neighbourOf(
      windows
        .read()
        .sections.map((section) =>
          closed.has(section.key) ? { ...section, count: 0 } : section,
        ),
      from,
      by,
      hasLeft,
    );
  /** Only once its page is here and does not have it. */
  const hasLeft = (from: EntryStand) => {
    const section = windows.read().sections.find(({ key }) => key === from.key);
    return (
      id !== null &&
      !windows.locate(id, from.key) &&
      (!section ||
        from.offset >= section.count ||
        windows.holds(section, from.offset))
    );
  };
  const left = stand !== null && hasLeft(stand);
  const before = stand && waysFrom(stand, -1, left);
  const behind = stand && waysFrom(stand, 1, left);

  // So that the next step is there at once, and that a refresh notices when the entry leaves its place.
  const section = stand && sections.find(({ key }) => key === stand.key);
  const near = [
    ...(section && stand.offset < section.count
      ? [{ section, offset: stand.offset }]
      : []),
    ...(before ? [before] : []),
    ...(behind ? [behind] : []),
  ].map(({ section, offset }) => pageOf(section, offset));
  useEffect(() => {
    windows.keep([...new Map(near.map((one) => [one.key, one])).values()]);
  });
  useEffect(() => () => windows.keep([]), [windows]);

  const current = useRef(id);
  useEffect(() => {
    current.current = id;
  }, [id]);
  const isBusy = useRef(false);
  const [message, setMessage] = useState<{ of: string; text: string }>();

  async function step(by: 1 | -1) {
    if (id === null || isBusy.current) return;
    isBusy.current = true;
    setMessage(undefined);
    try {
      let from = stand;
      let isGone = left;
      if (!from) {
        const place = await windows.placeOf(id);
        from = place && standOf(windows.read().sections, place);
        // The view does not have it, so it begins with its first one.
        isGone = !from;
        from ??= START;
      }
      for (let isRetried = false; ;) {
        const next = waysFrom(from, by, isGone);
        if (!next) {
          const text =
            by > 0 ? "Kein weiterer Eintrag." : "Davor steht kein Eintrag.";
          return setMessage({ of: id, text });
        }
        const [entry] = await windows.collect([next]);
        // Something else was opened or closed meanwhile.
        if (current.current !== id) return;
        const at = {
          key: next.section.key,
          index: next.index,
          offset: next.offset,
        };
        if (entry && entry.id !== id) {
          setComing({ id: entry.id, windows, stand: at, entry });
          return onStep(entry.id);
        }
        if (entry) {
          // With several values it stands in several groups.
          from = at;
          isGone = false;
        } else if (isRetried) return;
        else {
          isRetried = true;
          await windows.refresh();
        }
      }
    } catch {
      setMessage({
        of: id,
        text: "Der Eintrag wurde nicht geladen. Prüfe die Verbindung und versuche es erneut.",
      });
    } finally {
      isBusy.current = false;
    }
  }

  return {
    /** The open entry as far as the way knows it. */
    known: known?.entry ?? null,
    /** Before an entry is opened: what it is, and in which section, when it was opened from there. */
    begin(entry: BaseEntry, key?: string) {
      const place = windows.locate(entry.id, key);
      const stand = place
        ? standOf(sections, {
            key: place.page.section.key,
            offset: place.offset,
          })
        : null;
      setComing({ id: entry.id, windows, stand, entry });
    },
    step,
    // Without knowing where it stands both may lead on.
    canStep: { back: !stand || before !== null, on: !stand || behind !== null },
    message: message?.of === id ? message.text : null,
  };
}
export type EntrySteps = ReturnType<typeof useEntrySteps>;
