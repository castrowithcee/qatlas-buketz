"use client";

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
  type SyntheticEvent,
} from "react";
import { flushSync } from "react-dom";
import { DragArea, type Drop } from "@/app/_ui/drag";
import { laneId, LANES } from "@/app/_ui/lane";
import type { BaseEntry } from "@/lib/bases";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import { useCellKeys } from "../../../../projekte/[projectId]/tabelle/use-cell-keys";
import { BoardLane, cardId, type LaneCards } from "./board-lane";
import { cellId } from "./cell-editor";
import type { LinesHandle } from "./entry-lines";
import type { EntryWindows, Snapshot } from "./entry-windows";
import {
  chosenMove,
  droppedBehind,
  lanesOf,
  type Behind,
  type Lane,
} from "./lanes";
import { PAGE, pageOf, type Section } from "./lines";
import { useSource } from "./source";
import { SummaryBar } from "./summary-line";
import type { EntryField } from "./types";

/** Where the keys are: the entry is followed within its column, else its place holds. */
type Active = { key: string; offset: number; entryId?: string };
type Range = { from: number; to: number };

/**
 * The entries of a table in columns by the value of a field. Each column scrolls by itself and holds only the
 * cards in sight. A card is moved by dragging it and through its menu.
 */
export function EntryBoard({
  ref,
  windows,
  shown,
  field,
  isDescending,
  image,
  columns,
  isOrdered,
  summaryOptions,
  onOpen,
  onAdd,
  onMove,
}: {
  ref: Ref<LinesHandle>;
  windows: EntryWindows;
  /** What the windows hold now. */
  shown: Snapshot;
  /** What the columns stand for. */
  field: EntryField;
  isDescending?: boolean;
  /** Undefined for cards without one. */
  image?: EntryField;
  summaryOptions: BaseViewOptions["summaries"];
  onAdd: (section: Section) => void;
  /** Brings an entry to a column, without `behind` where the order of the table puts it. False when it did not. */
  onMove: (entry: BaseEntry, to: Lane, behind?: Behind) => Promise<boolean>;
} & Pick<LaneCards, "columns" | "isOrdered" | "onOpen">) {
  const { fields, people, canEdit } = useSource();
  const first = fields[0]!;
  const { sections, stand, summary } = shown;
  const lanes = useMemo(
    () => lanesOf(field, sections, people, isDescending),
    [field, sections, people, isDescending],
  );
  const laneOf = (key: string) => lanes.find((lane) => lane.key === key);

  const [seen, setSeen] = useState<Record<string, Range>>({});
  const onSeen = useCallback(
    (key: string, from: number, to: number) =>
      setSeen((now) =>
        now[key]?.from === from && now[key].to === to
          ? now
          : { ...now, [key]: { from, to } },
      ),
    [],
  );

  const [active, setActive] = useState<Active | null>(null);
  // Another list begins at its top.
  const [begun, setBegun] = useState(windows);
  if (begun !== windows) {
    setBegun(windows);
    setActive(null);
  }
  /** The place in its column where this one is now, undefined when that has no entries. */
  const offsetOf = (place: Active | null): number | undefined => {
    const count = place && laneOf(place.key)?.section.count;
    if (!place || !count) return undefined;
    const at = place.entryId && windows.locate(place.entryId, place.key);
    return Math.min(at ? at.offset : place.offset, count - 1);
  };
  const activeAt = offsetOf(active);

  useEffect(() => {
    windows.show(
      lanes.flatMap(({ key, section }) => {
        const { from, to } = seen[key] ?? { from: 0, to: 0 };
        const numbers = new Set<number>();
        for (let n = from; n < Math.min(to, section.count); n++) {
          numbers.add(Math.floor(n / PAGE));
        }
        if (key === active?.key && activeAt !== undefined) {
          numbers.add(Math.floor(activeAt / PAGE));
        }
        return [...numbers].map((number) => pageOf(section, number * PAGE));
      }),
    );
  }, [windows, lanes, seen, active?.key, activeAt]);
  useEffect(() => () => windows.show([]), [windows]);
  // The same windows can have been those of a table before.
  useLayoutEffect(() => windows.showLanes(), [windows]);

  // As high as the window leaves room for; with large text the page scrolls as well.
  const region = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const top = region.current!.getBoundingClientRect().top + window.scrollY;
    region.current!.style.setProperty(
      "--room",
      `max(24rem, calc(100dvh - ${Math.round(top)}px - var(--phone-room) - env(safe-area-inset-bottom)))`,
    );
  });

  function placeAt(key: string, offset: number): Active {
    const section = laneOf(key)?.section;
    const entryId = section && windows.entryAt(section, offset)?.id;
    return { key, offset, entryId };
  }
  const activate = (next: Active) =>
    setActive((now) =>
      now?.key === next.key &&
      now.offset === next.offset &&
      now.entryId === next.entryId
        ? now
        : next,
    );
  const idAt = ({ section }: Lane, offset: number) =>
    cardId(windows, section, offset, first);

  /** The place of a card, by anything in it. */
  function placeOf(inside: Element): Active | null {
    const key = inside.closest<HTMLElement>("[data-lane]")?.dataset.lane;
    const line = inside.closest<HTMLElement>("[data-line]")?.dataset.line;
    return key === undefined || line === undefined
      ? null
      : placeAt(key, Number(line));
  }
  function follow({ target }: SyntheticEvent) {
    const place = placeOf(target as Element);
    if (place) activate(place);
  }

  function travel(cell: HTMLElement, event: KeyboardEvent) {
    const from = placeOf(cell);
    if (!from || event.shiftKey || event.ctrlKey || event.metaKey) {
      return undefined;
    }
    const filled = lanes.filter(({ section }) => section.count > 0);
    const at = filled.findIndex(({ key }) => key === from.key);
    const frame = cell.closest("[data-drag-scroll]")!;
    const rows = Math.floor(
      frame.clientHeight /
        (cell.closest<HTMLElement>("[data-card]")!.offsetHeight || 1),
    );
    const page = Math.max(1, rows - 1);
    const steps: Record<string, [lane: number, offset: number]> = {
      ArrowUp: [at, from.offset - 1],
      ArrowDown: [at, from.offset + 1],
      ArrowLeft: [at - 1, from.offset],
      ArrowRight: [at + 1, from.offset],
      PageUp: [at, from.offset - page],
      PageDown: [at, from.offset + page],
      Home: [at, 0],
      End: [at, Infinity],
    };
    const [lane, offset] = steps[event.key] ?? [at, from.offset];
    const to = filled[lane];
    if (!to) return undefined;
    const next = Math.min(Math.max(offset, 0), to.section.count - 1);
    if (lane === at && next === from.offset) return undefined;
    // At once, because the card has to be there to take the focus.
    flushSync(() => activate(placeAt(to.key, next)));
    return idAt(to, next);
  }
  const keys = useCellKeys(region, {
    singleStop: true,
    travel,
    instead() {
      const lane = active && laneOf(active.key);
      return lane && activeAt !== undefined ? idAt(lane, activeAt) : undefined;
    },
  });
  useImperativeHandle(ref, () => ({
    focus: keys.focus,
    goTo(entryId, key, offset) {
      flushSync(() => setActive({ key, offset, entryId }));
      keys.focus(cellId(entryId, first.id, key));
    },
  }));

  /** Puts the focus on the menu of a card that was moved with it, wherever it stands now. */
  async function focusMoved({ id }: BaseEntry, to: Lane) {
    const found = windows.locate(id, to.key);
    const place = found
      ? { key: to.key, offset: found.offset }
      : await windows.placeOf(id).catch(() => null);
    const card = `[data-drag-item="${CSS.escape(id)}"]`;
    const focused = document.activeElement;
    // Somebody went on meanwhile.
    if (focused !== document.body && !focused?.closest(card)) return;
    if (!region.current) return;
    if (!place) {
      // The filter holds it back.
      return document
        .getElementById(laneId(to.key))
        ?.focus({ preventScroll: true });
    }
    flushSync(() => setActive({ ...place, entryId: id }));
    const menu = region.current.querySelector<HTMLElement>(
      `${card} [data-drag-menu] button`,
    );
    if (menu) menu.focus();
    // It is still being loaded.
    else keys.focus(idAt(to, place.offset));
  }

  function drop({ item, list, after }: Drop) {
    const entry = windows.find(item);
    const to = laneOf(list);
    if (!entry || !to) return;
    // In an empty column there is no place to choose.
    const hasPlace = isOrdered && to.section.count > 0;
    void onMove(
      entry,
      to,
      hasPlace ? droppedBehind(after, seen[list]?.from ?? 0) : undefined,
    );
  }
  const latest = useRef({ lanes, onMove, focusMoved });
  useEffect(() => {
    latest.current = { lanes, onMove, focusMoved };
  });
  // Always the same, so that not every card renders anew.
  const onChosen = useCallback(
    async (entry: BaseEntry, key: string, offset: number, id: string) => {
      const chosen = chosenMove(id, latest.current.lanes, key, offset);
      if (!chosen) return;
      const { to, behind } = chosen;
      const isMoved = await latest.current.onMove(entry, to, behind);
      if (isMoved) await latest.current.focusMoved(entry, to);
    },
    [],
  );
  const cards = useMemo<LaneCards>(
    () => ({
      image: image ?? null,
      columns,
      isOrdered,
      onOpen,
      onMove: (...chosen) => void onChosen(...chosen),
    }),
    [image, columns, isOrdered, onOpen, onChosen],
  );

  const content = lanes.map((lane) => (
    <BoardLane
      key={lane.key}
      lane={lane}
      lanes={lanes}
      windows={windows}
      shown={shown}
      cards={cards}
      active={lane.key === active?.key ? activeAt : undefined}
      summaryOptions={summaryOptions}
      onSeen={onSeen}
      onAdd={canEdit && lane.texts ? onAdd : undefined}
    />
  ));
  return (
    <div
      ref={region}
      tabIndex={-1}
      {...keys.region}
      onFocusCapture={follow}
      onPointerDownCapture={follow}
      className="flex min-w-0 flex-col gap-2 focus-visible:-outline-offset-2"
    >
      {canEdit ? (
        <DragArea onDrop={drop} className={LANES}>
          {content}
        </DragArea>
      ) : (
        <div className={LANES}>{content}</div>
      )}
      {stand.moreGroups && (
        <p className="text-muted text-sm">
          {`Hier stehen die ersten ${sections.length.toLocaleString("de-DE")} Spalten, weitere fehlen. Mit einem Filter werden es weniger.`}
        </p>
      )}
      <SummaryBar count={stand.count} fields={fields} summaries={summary} />
    </div>
  );
}
