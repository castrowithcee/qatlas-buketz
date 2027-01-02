"use client";

import { OptionSign } from "@/app/_ui/option-sign";
import { conversionStateText } from "@/app/_ui/base-conversion-text";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
  type SyntheticEvent,
} from "react";
import { flushSync } from "react-dom";
import { RowSection, WideRow } from "@/app/_ui/data-table";
import { TableFrame } from "@/app/_ui/table-frame";
import { useMedia } from "@/app/_ui/use-media";
import type { BaseEntry } from "@/lib/bases";
import { MAX_WRITTEN_ENTRIES, type CardSize } from "@/lib/bases/rules";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import { useCellKeys } from "../../../../projekte/[projectId]/tabelle/use-cell-keys";
import { cellId } from "./cell-editor";
import { ChosenBar } from "./chosen-bar";
import { CardGap, cardList, EntryCard, WaitingCard } from "./entry-cards";
import {
  EntryItem,
  EntryRow,
  Gap,
  GroupLine,
  LINE,
  WaitingLine,
} from "./entry-rows";
import { countText, groupSummary, groupText } from "./entry-text";
import type { EntryWindows, Snapshot } from "./entry-windows";
import {
  linesOf,
  pagesOf,
  placesOn,
  sectionKey,
  type Lines,
  type Section,
} from "./lines";
import { useSource } from "./source";
import { SummaryBar, SummaryRow } from "./summary-line";
import { shownAs, type EntryField } from "./types";
import {
  areaOf,
  useCellArea,
  type Area,
  type CellPlace,
} from "./use-cell-area";
import type { Chosen } from "./use-chosen";
import { useSeenLines } from "./use-seen-lines";
import { NAME_WIDTH, widthOf } from "./view-options";

/** What else on the page can do with the lines. */
export type LinesHandle = {
  /** Puts the focus on a value, by the id of its cell. */
  focus: (id: string) => void;
  /** Goes to an entry, wherever it stands. */
  goTo: (entryId: string, key: string, offset: number) => void;
};

/** Cells that are to be changed together. */
export type EditedArea = Area & {
  lines: Lines;
  /** All columns that are shown. */
  cells: EntryField[];
};

/** A finger has no margin to point at, there the menu of an entry begins to choose. */
const TOUCH = "(pointer: coarse), (width < 48rem)";
/** The column of the sign that chooses an entry. */
const MARK = -1;

/** Where the keys are: the entry is followed when it moves, else its place holds. */
type Active = {
  key: string;
  /** In its section, -1 for the heading of a group. */
  offset: number;
  entryId?: string;
  /** Of the cells of an entry, or MARK. */
  column: number;
};

const headingId = (key: string) => `group ${key}`;
const numbersOf = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, at) => from + at);

/**
 * The entries of a table, list or gallery, of which only the lines in sight are there, and the one with the
 * focus. The others leave their room, so that the scroll bar leads to any place at once.
 */
export function EntryLines({
  ref,
  windows,
  shown,
  columns,
  isList,
  cards,
  group,
  summaryOptions,
  closed,
  onToggle,
  onOpen,
  onAdd,
  chosen,
  onChange,
  onEdit,
  onNote,
  footer,
}: {
  ref: Ref<LinesHandle>;
  windows: EntryWindows;
  /** What the windows hold now. */
  shown: Snapshot;
  /** Beside the name. */
  columns: EntryField[];
  /** Without a cell for each value. */
  isList: boolean;
  /** Of a list as a gallery: what its cards look like. */
  cards?: { size: CardSize; image?: EntryField };
  group: BaseViewOptions["group"];
  summaryOptions: BaseViewOptions["summaries"];
  /** The keys of the closed groups. */
  closed: ReadonlySet<string>;
  onToggle: (key: string) => void;
  /** `key`: of the section that it was opened in. */
  onOpen: (entry: BaseEntry, key: string) => void;
  /** Undefined for a group that no new entry can be in. */
  onAdd: (section: Section) => (() => void) | undefined;
  chosen: Chosen;
  /** Sets the value of a field in all chosen entries. */
  onChange: (field: EntryField, texts: string[]) => Promise<void>;
  /** Fills cells with what was pasted, or empties them without a text. */
  onEdit: (area: EditedArea, text: string | null) => void;
  /** Says why nothing was done. */
  onNote: (text: string) => void;
  /** Below the last line. */
  footer?: ReactNode;
}) {
  const { fields, people, canEdit } = useSource();
  const first = fields[0]!;
  const { stand, sections, summary } = shown;
  const lines = useMemo(
    () => linesOf(sections, (key) => closed.has(key)),
    [sections, closed],
  );
  const { count } = lines;
  const frame = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLElement>(null);
  const { from, to, grid } = useSeenLines(
    frame,
    body,
    lines,
    cards !== undefined,
  );

  useEffect(() => () => windows.show([]), [windows]);

  // As high as the window leaves room for; with large text the page scrolls as well.
  const region = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const top = region.current!.getBoundingClientRect().top + window.scrollY;
    region.current!.style.setProperty(
      "--room",
      `max(20rem, calc(100dvh - ${Math.round(top)}px - 1.75rem))`,
    );
  });

  const [active, setActive] = useState<Active | null>(null);
  /** Where the marked area begins, which ends at the active cell. */
  const [anchor, setAnchor] = useState<Active | null>(null);
  // Another list begins at its top. Its headings stay, one of their menus can be open.
  const [begun, setBegun] = useState(windows);
  if (begun !== windows) {
    setBegun(windows);
    setActive(null);
    setAnchor(null);
  }
  useLayoutEffect(() => {
    frame.current!.scrollTop = 0;
  }, [windows]);
  const cells = isList ? [first] : [first, ...columns];
  const lineFor = (place: Active | null): number | undefined => {
    if (!place || count === 0) return undefined;
    const { key, offset, entryId } = place;
    const at = entryId && windows.locate(entryId, key);
    const line = lines.lineOf(key, at ? at.offset : offset);
    if (line !== undefined) return line;
    const size = sections.find((section) => section.key === key)?.count ?? 0;
    return lines.lineOf(key, size - 1) ?? count - 1;
  };
  const activeLine = lineFor(active);

  const cellOf = (place: Active | null): CellPlace | undefined => {
    const line = lineFor(place);
    return line === undefined
      ? undefined
      : { line, column: Math.min(place!.column, cells.length - 1) };
  };
  const activeCell = cellOf(active);
  const area =
    isList || !anchor || (activeCell?.column ?? MARK) === MARK
      ? null
      : areaOf(cellOf(anchor), activeCell);
  // What is marked stays loaded, so that it can be copied at once.
  const isKept = area && area.bottom - area.top < MAX_WRITTEN_ENTRIES;
  const [top, end] = isKept ? [area.top, area.bottom + 1] : [0, 0];
  useEffect(() => {
    windows.show([
      ...new Map(
        [...pagesOf(lines, from, to), ...pagesOf(lines, top, end)].map(
          (page) => [page.key, page],
        ),
      ).values(),
    ]);
  }, [windows, lines, from, to, top, end]);

  const isTouch = useMedia(TOUCH);
  const isChoosing = canEdit && (chosen.entries.size > 0 || chosen.isLoading);
  const canMark = canEdit && (isChoosing || !isTouch);
  /** The range of chosen entries: it begins at the one that was chosen last. */
  const [marked, setMarked] = useState<{ anchor: Active; end: Active }>();

  /** The id of a cell, also of one whose entry is still being loaded. */
  function cellAt(line: number, column: number): string | undefined {
    const found = lines.at(line);
    if (!found) return undefined;
    const { key } = found.section;
    if (found.kind === "group") return headingId(key);
    const field = cells[Math.min(column, cells.length - 1)];
    const entry = windows.entryAt(found.section, found.offset);
    return cellId(
      entry?.id ?? `line ${found.offset}`,
      field?.id ?? "mark",
      key,
    );
  }
  function placeAt(line: number, column: number): Active | null {
    const found = lines.at(line);
    if (!found) return null;
    const { key } = found.section;
    return found.kind === "group"
      ? { key, offset: -1, column }
      : {
          key,
          offset: found.offset,
          entryId: windows.entryAt(found.section, found.offset)?.id,
          column,
        };
  }
  function activate(line: number, column: number) {
    const next = placeAt(line, column);
    if (!next) return;
    setActive((now) =>
      now?.key === next.key &&
      now.offset === next.offset &&
      now.entryId === next.entryId &&
      now.column === column
        ? now
        : next,
    );
  }

  /** Chooses all entries up to this line. `from`: the line the keys come from. */
  function extendTo(line: number, from?: number) {
    const isOn =
      isChoosing &&
      marked !== undefined &&
      (from === undefined || lineFor(marked.end) === from);
    const begin = isOn ? marked.anchor : placeAt(from ?? line, MARK);
    const start = lineFor(begin);
    const end = placeAt(line, MARK);
    if (!begin || !end || start === undefined) return;
    setMarked({ anchor: begin, end });
    chosen.extend(placesOn(lines, start, line, MAX_WRITTEN_ENTRIES + 1), !isOn);
  }
  // Also those of closed groups.
  function chooseAll() {
    const all = linesOf(sections);
    chosen.only(placesOn(all, 0, all.count - 1, MAX_WRITTEN_ENTRIES + 1));
  }

  function travel(cell: HTMLElement, event: KeyboardEvent) {
    const from = Number(cell.closest<HTMLElement>("[data-line]")!.dataset.line);
    const isEntry = lines.at(from)?.kind === "entry";
    const column = isEntry
      ? cells.findIndex((_field, at) => cellAt(from, at) === cell.dataset.cell)
      : (active?.column ?? 0);
    const last = cells.length - 1;
    const isJump = event.ctrlKey || event.metaKey;
    const inSight = (line: string) =>
      Math.floor(
        Math.min(frame.current!.clientHeight, window.innerHeight) /
          (frame.current!.querySelector<HTMLElement>(line)?.offsetHeight || 1),
      );
    const [line, next] = ((): [number, number] => {
      switch (event.key) {
        case "Home":
          if (grid && !isJump) break;
          return [isJump ? 0 : from, 0];
        case "End":
          if (grid && !isJump) break;
          return [isJump ? count - 1 : from, last];
      }
      if (isJump) return [from, column];
      if (grid) {
        const rows = Math.max(1, inSight("[data-card]") - 1);
        return [grid.step(from, event.key, rows), column];
      }
      const page = Math.max(1, inSight("[data-line]") - 3);
      switch (event.key) {
        case "ArrowUp":
          return [from - 1, column];
        case "ArrowDown":
          return [from + 1, column];
        case "PageUp":
          return [from - page, column];
        case "PageDown":
          return [from + page, column];
        case "ArrowLeft":
          return [from, isEntry ? column - 1 : column];
        case "ArrowRight":
          return [from, isEntry ? column + 1 : column];
      }
      return [from, column];
    })();
    const isMarking = event.shiftKey && !isList && column !== MARK;
    const to = Math.min(Math.max(line, 0), count - 1);
    // The sign on a card is reached with Tab.
    const least = canMark && !isMarking && !grid ? MARK : 0;
    const at = Math.min(Math.max(next, least), last);
    if (to === from && at === column) return undefined;
    if (event.shiftKey && !isMarking) {
      if (!canMark || to === from) return undefined;
      extendTo(to, from);
    }
    // At once, because the cell has to be there to take the focus.
    flushSync(() => {
      setAnchor(isMarking ? (anchor ?? placeAt(from, column)) : null);
      activate(to, at);
    });
    return cellAt(to, at);
  }

  const keys = useCellKeys(region, {
    singleStop: true,
    travel,
    instead: () =>
      activeLine === undefined ? undefined : cellAt(activeLine, active!.column),
  });
  useImperativeHandle(ref, () => ({
    focus: keys.focus,
    goTo(entryId, key, offset) {
      flushSync(() => setActive({ key, offset, entryId, column: 0 }));
      keys.focus(cellId(entryId, first.id, key));
    },
  }));

  function choose(line: number, isRange: boolean) {
    const place = placeAt(line, MARK);
    const found = lines.at(line);
    if (!place || found?.kind !== "entry") return;
    if (isRange && isChoosing) extendTo(line);
    else {
      const entry = windows.entryAt(found.section, found.offset);
      if (!entry) return;
      setMarked({ anchor: place, end: place });
      chosen.toggle(entry);
    }
    if (canMark && !grid) keys.focus(cellAt(line, MARK)!);
  }
  const latest = useRef(choose);
  useEffect(() => {
    latest.current = choose;
  });
  // Always the same, so that not every row renders anew.
  const onMark = useCallback(
    (line: number, isRange: boolean) => latest.current(line, isRange),
    [],
  );

  const { said, press, ...mouse } = useCellArea({
    isOff: isList,
    region,
    lines,
    windows,
    cells,
    area,
    active: activeCell,
    onMark(to, from) {
      const begin = from ? placeAt(from.line, from.column) : (anchor ?? active);
      flushSync(() => {
        setAnchor(begin);
        activate(to.line, to.column);
      });
      keys.focus(cellAt(to.line, to.column)!);
    },
    onPaste: canEdit ? edit : undefined,
    onNote,
  });
  function edit(text: string | null) {
    const at = area ?? areaOf(activeCell, activeCell);
    if (!at || at.left === MARK) return;
    if (area || lines.at(at.top)?.kind === "entry")
      onEdit({ ...at, lines, cells }, text);
  }
  function endChoosing() {
    flushSync(chosen.clear);
    keys.focus((activeLine !== undefined && cellAt(activeLine, 0)) || "");
  }
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented) return;
    const { key, altKey, shiftKey } = event;
    const isJump = event.ctrlKey || event.metaKey;
    const isInLine = (event.target as Element).matches(
      "[data-line] [data-cell], [data-card] input",
    );
    if (key === "Escape" && (area || isChoosing)) {
      if (area) setAnchor(null);
      else if (isInLine && !isTouch) chosen.clear();
      else endChoosing();
    } else if (
      key === "Enter" &&
      isChoosing &&
      isInLine &&
      event.target instanceof HTMLInputElement
    ) {
      // Tab would first go through the menus of all lines below.
      region
        .current!.querySelector<HTMLElement>("[data-chosen] button")
        ?.focus();
    } else if (isInLine && canEdit && !isList && key === "Delete") {
      edit(null);
    } else if (
      isInLine &&
      canEdit &&
      isJump &&
      !altKey &&
      !shiftKey &&
      key.toLowerCase() === "a"
    ) {
      chooseAll();
    } else return keys.region.onKeyDown(event);
    event.preventDefault();
  }

  /** The line somebody is on stays, however far the others are scrolled. */
  function follow({ target }: SyntheticEvent) {
    const row = (target as Element).closest<HTMLElement>("[data-line]");
    if (!row) return;
    const line = Number(row.dataset.line);
    const cell = (target as Element).closest<HTMLElement>("[data-cell]");
    const column = cells.findIndex(
      (_field, at) => cellAt(line, at) === cell?.dataset.cell,
    );
    activate(
      line,
      lines.at(line)?.kind === "entry" &&
        (column >= 0 || cell?.dataset.cell === cellAt(line, MARK))
        ? column
        : (active?.column ?? 0),
    );
  }
  function onPointerDown(event: PointerEvent) {
    // The menu of the other button is about what is marked.
    if (event.button > 0 || press(event)) return;
    follow(event);
    if ((event.target as Element).closest("[data-at]")) setAnchor(null);
  }

  // A list has no columns, so it tells what was chosen of any field.
  const summarized = isList ? fields.slice(1) : columns;
  const groupField = group && fields.find(({ id }) => id === group.fieldId);
  const line = (number: number) => {
    const found = lines.at(number)!;
    const { section } = found;
    const place = { line: number, count };
    if (found.kind === "group") {
      const { value, name } = section.group!;
      const option =
        groupField &&
        shownAs(groupField)?.options.find(({ id }) => id === value);
      const summaries = summary?.groups.find(
        (one) => sectionKey(one.value) === section.key,
      )?.summary;
      return (
        <GroupLine
          key={headingId(section.key)}
          {...place}
          id={headingId(section.key)}
          name={
            groupField
              ? groupText(
                  groupField,
                  { value, name },
                  group.interval ?? "day",
                  people,
                )
              : ""
          }
          sign={
            option && <OptionSign color={option.color} icon={option.icon} />
          }
          size={section.count}
          isOpen={!closed.has(section.key)}
          onToggle={() => onToggle(section.key)}
          onAdd={onAdd(section)}
          columns={summarized}
          summaryOf={(field) => groupSummary(field, summaryOptions, summaries)}
          isList={isList}
          hasMargin={canEdit}
        />
      );
    }
    const entry = windows.entryAt(section, found.offset);
    if (!entry) {
      return cards ? (
        <WaitingCard
          key={`${found.offset} ${section.key}`}
          {...place}
          id={cellAt(number, 0)!}
        />
      ) : (
        <WaitingLine
          key={`${found.offset} ${section.key}`}
          {...place}
          ids={cells.map((_field, at) => cellAt(number, at)!)}
          mark={canMark ? cellAt(number, MARK) : undefined}
          hasMargin={canEdit}
          isList={isList}
        />
      );
    }
    const row = {
      ...place,
      entry,
      columns,
      within: section.key,
      onOpen,
      canChoose: canEdit,
      mark: canMark ? cellAt(number, MARK) : undefined,
      isChoosing,
      isChosen: isChoosing && chosen.entries.has(entry.id),
      onMark,
    };
    const key = `${entry.id} ${section.key}`;
    if (cards) {
      return (
        <EntryCard
          key={key}
          {...row}
          image={cards.image}
          isActive={number === activeLine}
        />
      );
    }
    const Row = isList ? EntryItem : EntryRow;
    return (
      <Row
        key={key}
        {...row}
        {...(area &&
          number >= area.top &&
          number <= area.bottom && {
            left: area.left,
            right: area.right,
            isTop: number === area.top,
            isBottom: number === area.bottom,
          })}
      />
    );
  };

  const numbers = numbersOf(from, to);
  if (activeLine !== undefined && !numbers.includes(activeLine)) {
    // A card stands in its place only with those beside it.
    const row = grid?.rowOf(activeLine);
    numbers.push(...(row ? numbersOf(row.from, row.to) : [activeLine]));
    numbers.sort((a, b) => a - b);
  }
  /** What is left out between two lines. */
  const gap = (key: string, before: number, next: number) =>
    grid ? (
      <CardGap key={key} {...grid.between(before, next)} />
    ) : (
      <Gap key={key} lines={next - before - 1} isList={isList} />
    );
  const content = numbers.flatMap((number, at) => [
    gap(`before ${number}`, numbers[at - 1] ?? -1, number),
    line(number),
  ]);
  content.push(gap("after", numbers.at(-1) ?? -1, count));

  const notes = [
    ...(stand.moreGroups
      ? [
          `Hier stehen die ersten ${sections.length.toLocaleString("de-DE")} Gruppen, weitere fehlen. Mit einem Filter oder einem längeren Zeitraum werden es weniger.`,
        ]
      : []),
    ...(stand.hidden
      ? [
          groupField?.type === "formula"
            ? "Einträge, deren Ergebnis für dich nicht verfügbar ist, stehen unter „Ohne Wert“."
            : "Verknüpfungen, die du nicht sehen darfst, haben hier keine Gruppe.",
        ]
      : []),
  ];
  const below = (notes.length > 0 || footer) && (
    <div className="flex flex-col items-start gap-2">
      {notes.map((note) => (
        <p key={note} className="text-muted text-sm">
          {note}
        </p>
      ))}
      {footer}
    </div>
  );
  const last = { count: stand.count, summaries: summary };
  return (
    <div
      ref={region}
      tabIndex={-1}
      {...keys.region}
      {...mouse}
      onKeyDown={onKeyDown}
      onFocusCapture={follow}
      onPointerDownCapture={onPointerDown}
      className="focus-visible:-outline-offset-2 md:flex md:max-h-[var(--room,calc(100dvh-var(--top-bar)-12.5rem))] md:min-h-0 md:flex-col"
    >
      <div
        ref={frame}
        // What stands in the margin of the page chooses an entry.
        className={`@container relative [overflow-anchor:none] md:min-h-0 md:scroll-pt-9 md:scroll-pb-12 md:scroll-pl-64 md:overflow-auto ${isList ? LINE.list : LINE.table} ${canEdit && !cards ? `md:-ml-6 ${isList ? "md:pl-6" : ""}` : ""} ${area ? "select-none" : ""}`}
      >
        {isList ? (
          <>
            <ul
              ref={body as Ref<HTMLUListElement>}
              aria-label="Einträge"
              className={cards && cardList(cards.size)}
              style={cards && ({ "--facts": columns.length } as CSSProperties)}
            >
              {content}
            </ul>
            {below && <div className="py-1.5 pl-2">{below}</div>}
            <SummaryBar {...last} fields={fields} />
          </>
        ) : (
          <TableFrame
            label="Einträge"
            name={{
              id: first.id,
              title: first.name,
              hint: first.description || undefined,
              busy: first.conversion
                ? conversionStateText(first.conversion)
                : undefined,
              width: NAME_WIDTH,
            }}
            columns={columns.map((field) => ({
              id: field.id,
              title: field.name,
              hint: field.description || undefined,
              busy: field.conversion
                ? conversionStateText(field.conversion)
                : field.isKept && shown.stand.pendingEntries !== undefined
                  ? `wird neu berechnet, noch ${countText(shown.stand.pendingEntries)}`
                  : undefined,
              width: widthOf(field),
            }))}
            menu
            gutter={canEdit}
            // With the last line.
            lines={count + 1}
          >
            <tbody
              ref={body as Ref<HTMLTableSectionElement>}
              role="rowgroup"
              className="max-md:block"
            >
              {content}
            </tbody>
            {below && (
              <RowSection>
                <WideRow columns={columns.length + 2} gutter={canEdit}>
                  {below}
                </WideRow>
              </RowSection>
            )}
            <SummaryRow
              {...last}
              lines={count}
              first={first}
              columns={columns}
              gutter={canEdit}
            />
          </TableFrame>
        )}
      </div>
      <p role="status" className="sr-only">
        {area &&
          `Markiert: ${area.bottom - area.top + 1} × ${area.right - area.left + 1} Zellen`}
      </p>
      <p role="status" className="sr-only">
        {said}
      </p>
      {isChoosing && (
        <ChosenBar
          chosen={{ ...chosen, clear: endChoosing }}
          onAll={chooseAll}
          onChange={onChange}
        />
      )}
    </div>
  );
}
