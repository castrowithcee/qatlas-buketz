"use client";

import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type SyntheticEvent,
} from "react";
import { flushSync } from "react-dom";
import { ColorDot } from "@/app/_ui/color";
import { RowSection, WideRow } from "@/app/_ui/data-table";
import { TableFrame } from "@/app/_ui/table-frame";
import type { BaseEntry } from "@/lib/bases";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import { useCellKeys } from "../../../../projekte/[projectId]/tabelle/use-cell-keys";
import { cellId } from "./cell-editor";
import {
  EntryItem,
  EntryRow,
  Gap,
  GroupLine,
  LINE,
  WaitingLine,
} from "./entry-rows";
import { groupText, summaryText } from "./entry-text";
import type { EntryWindows, Snapshot } from "./entry-windows";
import { linesOf, pagesOf, sectionKey, type Section } from "./lines";
import { useSource } from "./source";
import { SummaryBar, SummaryRow } from "./summary-line";
import { shownAs, type EntryField } from "./types";
import { useSeenLines } from "./use-seen-lines";
import { NAME_WIDTH, widthOf } from "./view-options";

/** What else on the page can do with the lines. */
export type LinesHandle = {
  /** Puts the focus on a value, by the id of its cell. */
  focus: (id: string) => void;
  /** Goes to an entry, wherever it stands. */
  goTo: (entryId: string, key: string, offset: number) => void;
};

/** Where the keys are: the entry is followed when it moves, else its place holds. */
type Active = {
  key: string;
  /** In its section, -1 for the heading of a group. */
  offset: number;
  entryId?: string;
  /** Of the cells of an entry. */
  column: number;
};

const headingId = (key: string) => `group ${key}`;

/**
 * The entries of a table or list, of which only the lines in sight are there, and the one with the
 * focus. The others leave their room, so that the scroll bar leads to any place at once.
 */
export function EntryLines({
  ref,
  windows,
  shown,
  columns,
  isList,
  group,
  summaryOptions,
  closed,
  onToggle,
  onOpen,
  onAdd,
  footer,
}: {
  ref: Ref<LinesHandle>;
  windows: EntryWindows;
  /** What the windows hold now. */
  shown: Snapshot;
  /** Beside the name. */
  columns: EntryField[];
  isList: boolean;
  group: BaseViewOptions["group"];
  summaryOptions: BaseViewOptions["summaries"];
  /** The keys of the closed groups. */
  closed: ReadonlySet<string>;
  onToggle: (key: string) => void;
  onOpen: (entry: BaseEntry) => void;
  /** Undefined for a group that no new entry can be in. */
  onAdd: (section: Section) => (() => void) | undefined;
  /** Below the last line. */
  footer?: ReactNode;
}) {
  const { fields, people } = useSource();
  const first = fields[0]!;
  const { stand, sections, summary } = shown;
  const lines = useMemo(
    () => linesOf(sections, (key) => closed.has(key)),
    [sections, closed],
  );
  const { count } = lines;
  const frame = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLElement>(null);
  const { from, to } = useSeenLines(frame, body, count);

  useEffect(() => {
    windows.show(pagesOf(lines, from, to));
  }, [windows, lines, from, to]);
  useEffect(() => () => windows.show([]), [windows]);

  // As high as the window leaves room for; with large text the page scrolls as well.
  useLayoutEffect(() => {
    const top = frame.current!.getBoundingClientRect().top + window.scrollY;
    frame.current!.style.setProperty(
      "--room",
      `max(20rem, calc(100dvh - ${Math.round(top)}px - 1.75rem))`,
    );
  });

  const [active, setActive] = useState<Active | null>(null);
  const cells = isList ? [first] : [first, ...columns];
  const activeLine = ((): number | undefined => {
    if (!active || count === 0) return undefined;
    const { key, offset, entryId } = active;
    const at = entryId && windows.locate(entryId, key);
    const line = lines.lineOf(key, at ? at.offset : offset);
    if (line !== undefined) return line;
    const size = sections.find((section) => section.key === key)?.count ?? 0;
    return lines.lineOf(key, size - 1) ?? count - 1;
  })();

  /** The id of a cell, also of one whose entry is still being loaded. */
  function cellAt(line: number, column: number): string | undefined {
    const found = lines.at(line);
    if (!found) return undefined;
    const { key } = found.section;
    if (found.kind === "group") return headingId(key);
    const field = cells[Math.min(column, cells.length - 1)]!;
    const entry = windows.entryAt(found.section, found.offset);
    return cellId(entry?.id ?? `line ${found.offset}`, field.id, key);
  }
  function activate(line: number, column: number) {
    const found = lines.at(line);
    if (!found) return;
    const { key } = found.section;
    const offset = found.kind === "entry" ? found.offset : -1;
    const entryId =
      found.kind === "entry"
        ? windows.entryAt(found.section, offset)?.id
        : undefined;
    setActive((now) =>
      now?.key === key &&
      now.offset === offset &&
      now.entryId === entryId &&
      now.column === column
        ? now
        : { key, offset, entryId, column },
    );
  }

  function travel(cell: HTMLElement, event: KeyboardEvent) {
    const from = Number(cell.closest<HTMLElement>("[data-line]")!.dataset.line);
    const isEntry = lines.at(from)?.kind === "entry";
    const column = isEntry
      ? cells.findIndex((_field, at) => cellAt(from, at) === cell.dataset.cell)
      : (active?.column ?? 0);
    const last = cells.length - 1;
    const isJump = event.ctrlKey || event.metaKey;
    const [line, next] = ((): [number, number] => {
      switch (event.key) {
        case "Home":
          return [isJump ? 0 : from, 0];
        case "End":
          return [isJump ? count - 1 : from, last];
      }
      if (isJump) return [from, column];
      const height = frame.current!.querySelector<HTMLElement>("[data-line]")!;
      const page = Math.max(
        1,
        Math.floor(
          Math.min(frame.current!.clientHeight, window.innerHeight) /
            (height.offsetHeight || 1),
        ) - 3,
      );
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
    const to = Math.min(Math.max(line, 0), count - 1);
    const at = Math.min(Math.max(next, 0), last);
    if (to === from && at === column) return undefined;
    // At once, because the cell has to be there to take the focus.
    flushSync(() => activate(to, at));
    return cellAt(to, at);
  }

  const region = useRef<HTMLDivElement>(null);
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

  /** The line somebody is on stays, however far the others are scrolled. */
  function use({ target }: SyntheticEvent) {
    const row = (target as Element).closest<HTMLElement>("[data-line]");
    if (!row) return;
    const line = Number(row.dataset.line);
    const cell = (target as Element).closest<HTMLElement>("[data-cell]");
    const column = cells.findIndex(
      (_field, at) => cellAt(line, at) === cell?.dataset.cell,
    );
    activate(
      line,
      lines.at(line)?.kind === "entry" && column >= 0
        ? column
        : (active?.column ?? 0),
    );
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
          sign={option && <ColorDot color={option.color} />}
          size={section.count}
          isOpen={!closed.has(section.key)}
          onToggle={() => onToggle(section.key)}
          onAdd={onAdd(section)}
          columns={summarized}
          summaryOf={(field) => {
            const chosen = summaryOptions[field.id];
            if (!chosen) return null;
            const found = summaries?.[field.id];
            const text = summaryText(field, chosen, found);
            return found?.hidden ? `${text}, ohne Verborgenes` : text;
          }}
          isList={isList}
        />
      );
    }
    const entry = windows.entryAt(section, found.offset);
    if (!entry) {
      return (
        <WaitingLine
          key={`${found.offset} ${section.key}`}
          {...place}
          ids={cells.map((_field, at) => cellAt(number, at)!)}
          isList={isList}
        />
      );
    }
    const Row = isList ? EntryItem : EntryRow;
    return (
      <Row
        key={`${entry.id} ${section.key}`}
        {...place}
        entry={entry}
        columns={columns}
        within={section.key}
        onOpen={onOpen}
      />
    );
  };

  const numbers = Array.from({ length: to - from }, (_, at) => from + at);
  if (activeLine !== undefined && !numbers.includes(activeLine)) {
    numbers.push(activeLine);
    numbers.sort((a, b) => a - b);
  }
  const content = numbers.flatMap((number, at) => [
    <Gap
      key={`before ${number}`}
      lines={number - (numbers[at - 1] ?? -1) - 1}
      isList={isList}
    />,
    line(number),
  ]);
  content.push(
    <Gap
      key="after"
      lines={count - 1 - (numbers.at(-1) ?? -1)}
      isList={isList}
    />,
  );

  const notes = [
    ...(stand.moreGroups
      ? [
          `Hier stehen die ersten ${sections.length.toLocaleString("de-DE")} Gruppen, weitere fehlen. Mit einem Filter oder einem längeren Zeitraum werden es weniger.`,
        ]
      : []),
    ...(stand.hidden
      ? ["Verknüpfungen, die du nicht sehen darfst, haben hier keine Gruppe."]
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
      onFocusCapture={use}
      onPointerDownCapture={use}
    >
      <div
        ref={frame}
        className={`@container relative [overflow-anchor:none] md:max-h-[var(--room,calc(100dvh-13rem))] md:scroll-pt-9 md:scroll-pb-12 md:scroll-pl-64 md:overflow-auto ${isList ? LINE.list : LINE.table}`}
      >
        {isList ? (
          <>
            <ul ref={body as Ref<HTMLUListElement>} aria-label="Einträge">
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
              width: NAME_WIDTH,
            }}
            columns={columns.map((field) => ({
              id: field.id,
              title: field.name,
              hint: field.description || undefined,
              width: widthOf(field),
            }))}
            menu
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
                <WideRow columns={columns.length + 2}>{below}</WideRow>
              </RowSection>
            )}
            <SummaryRow
              {...last}
              lines={count}
              first={first}
              columns={columns}
            />
          </TableFrame>
        )}
      </div>
    </div>
  );
}
