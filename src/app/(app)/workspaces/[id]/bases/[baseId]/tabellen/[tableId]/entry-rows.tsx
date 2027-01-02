import { memo, useState, type ReactNode } from "react";
import { Button } from "@/app/_ui/button";
import {
  GUTTER,
  MenuCell,
  NameCell,
  nameLook,
  RowName,
  rowLook,
  valueCell,
} from "@/app/_ui/data-table";
import { GroupTitle } from "@/app/_ui/group-title";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { offerUndo } from "@/app/_ui/undo";
import { RowSwipe } from "@/app/_ui/swipe-row";
import type { BaseEntry } from "@/lib/bases";
import { cellId } from "./cell-editor";
import { entryActions, runEntryAction } from "./entry-menu";
import { NameCellValue } from "./entry-names";
import { entryName, entryPreview } from "./entry-text";
import type { CardMoves } from "./lanes";
import { useSource } from "./source";
import type { EntryField } from "./types";
import { ValueCell } from "./value-host";
import { WithoutAccountSign } from "./without-account-sign";

/**
 * The lines of a table and of a list. Each is exactly `--line` high, whatever is in it, because the
 * place of all others is computed from that.
 */
export const LINE = {
  table:
    "[--line:2.75rem] pointer-coarse:[--line:2.875rem] max-md:[--line:3.75rem]!",
  list: "[--line:2.625rem] pointer-coarse:[--line:2.875rem] max-md:[--line:3.3125rem]!",
};
/** Within the line above a row. */
const INNER =
  "flex h-[calc(var(--line)-1px)] min-w-0 items-center overflow-hidden";
const LIST_ROW =
  "group/row border-rule hover:bg-raise flex h-(--line) items-center gap-2 border-t pl-2";

/** Room for lines that are not there. */
export function Gap({ lines, isList }: { lines: number; isList: boolean }) {
  if (lines <= 0) return null;
  const style = { height: `calc(${lines} * var(--line))` };
  return isList ? (
    <li role="none" style={style} />
  ) : (
    <tr role="none" className="max-md:block" style={style}>
      <td role="none" />
    </tr>
  );
}

type Place = {
  /** Its number, from 0. */
  line: number;
  /** Of all lines. */
  count: number;
};
const tableRow = ({ line }: Place) => ({
  role: "row",
  "data-line": line,
  // Behind the headings, from 1.
  "aria-rowindex": line + 2,
});
export const listItem = ({ line, count }: Place) => ({
  "data-line": line,
  "aria-posinset": line + 1,
  "aria-setsize": count,
});

type Choosing = {
  /** Whether the entry can be chosen at all, and else through its menu alone. */
  canChoose: boolean;
  /** The sign that chooses it, as in `data-cell`. Undefined while there is none. */
  mark?: string;
  /** Some are chosen, so all signs are shown. */
  isChoosing: boolean;
  isChosen: boolean;
  /** Chooses the entry of a line or no longer, or with `isRange` all up to it. */
  onMark: (line: number, isRange: boolean) => void;
};

export function EntryMenu({
  entry,
  line,
  onOpen,
  canChoose = false,
  isChosen = false,
  onMark,
  moves = { steps: [], lanes: [] },
  onMove,
}: Partial<Pick<Choosing, "canChoose" | "isChosen" | "onMark">> & {
  entry: BaseEntry;
  line: number;
  onOpen: () => void;
  /** On a board. */
  moves?: CardMoves;
  /** Takes the id of one of them. */
  onMove?: (id: string) => void;
}) {
  const source = useSource();
  const { fields, people } = source;
  const [isMoving, setMoving] = useState(false);
  const name = entryName(entry, fields, people);
  return (
    <Menu
      label={isMoving ? `Verschieben nach: ${name}` : `Aktionen für ${name}`}
      look="quiet"
      searchable={isMoving}
      onToggle={(isOpen) => {
        if (!isOpen) setMoving(false);
      }}
      items={
        isMoving
          ? moves.lanes
          : [
              { id: "open", label: "Eintrag öffnen", icon: "eye" },
              ...moves.steps,
              ...(moves.lanes.some(({ checked }) => !checked)
                ? [
                    {
                      id: "to",
                      label: "Verschieben nach …",
                      icon: "move" as const,
                      more: true,
                    },
                  ]
                : []),
              ...(canChoose
                ? [
                    {
                      id: "mark",
                      label: isChosen ? "Nicht mehr auswählen" : "Auswählen",
                      icon: "check" as const,
                    },
                  ]
                : []),
              ...entryActions(source),
            ]
      }
      onSelect={async (id) => {
        if (id === "to") return setMoving(true);
        if (isMoving || moves.steps.some((step) => step.id === id)) {
          return onMove!(id);
        }
        if (id === "mark") return onMark!(line, false);
        if (id === "open") return onOpen();
        const said = await runEntryAction(id, entry, source);
        // The row may be gone by then.
        if (said) offerUndo({ text: said.text, failed: said.tone === "error" });
      }}
    />
  );
}

/** The sign at the beginning of a line that chooses its entry, in the margin of the page. */
function Mark({
  id,
  name,
  line,
  isList,
  isChoosing,
  isChosen,
  onMark,
}: Omit<Choosing, "canChoose" | "mark"> & {
  id: string;
  name: string;
  line: number;
  isList: boolean;
}) {
  return (
    <label
      className={`pointer-coarse:min-w-target max-md:min-w-target flex shrink-0 items-center justify-center self-stretch md:absolute md:inset-y-0 md:z-1 md:w-6 ${isList ? "md:-left-6 md:pointer-coarse:static" : "md:left-0"} ${isChoosing ? "" : "max-md:hidden pointer-coarse:hidden pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100 pointer-fine:focus-within:opacity-100"}`}
    >
      <input
        type="checkbox"
        data-cell={id}
        aria-label={`„${name}“ auswählen`}
        checked={isChosen}
        onChange={({ nativeEvent }) =>
          onMark(line, (nativeEvent as MouseEvent).shiftKey === true)
        }
        className="accent-accent size-4 min-h-0 min-w-0"
      />
    </label>
  );
}

/** The part of a row that lies in the marked area, as numbers so that other rows stay as they are. */
type InArea = {
  left?: number;
  right?: number;
  isTop?: boolean;
  isBottom?: boolean;
};

/** Lies over a cell that is marked or whose entry is chosen. */
function Tint({
  at,
  hasMargin = false,
  isChosen,
  left = 0,
  right = -1,
  isTop,
  isBottom,
}: InArea & {
  /** The number of the column. */
  at: number;
  /** The cell begins in the margin of the page. */
  hasMargin?: boolean;
  isChosen: boolean;
}) {
  const isMarked = at >= left && at <= right;
  if (!isMarked && !isChosen) return null;
  const edges = isMarked
    ? [
        "border-accent",
        isTop && "border-t-2",
        isBottom && "border-b-2",
        at === left && "border-l-2",
        at === right && "border-r-2",
      ]
        .filter(Boolean)
        .join(" ")
    : "";
  return (
    <span
      aria-hidden="true"
      className={`bg-accent/10 pointer-events-none absolute inset-y-0 right-0 max-md:hidden ${hasMargin ? "left-6" : "left-0"} ${edges}`}
    />
  );
}

export type RowProps = Place &
  Choosing & {
    entry: BaseEntry;
    /** Beside the name. */
    columns: EntryField[];
    /** See cellId. */
    within: string;
    /** `within` as above. */
    onOpen: (entry: BaseEntry, within: string) => void;
  };

export const EntryRow = memo(function EntryRow({
  entry,
  columns,
  within,
  onOpen,
  canChoose,
  mark,
  isChoosing,
  isChosen,
  onMark,
  left,
  right,
  isTop,
  isBottom,
  ...place
}: RowProps & InArea) {
  const { fields, people } = useSource();
  const first = fields[0]!;
  const name = entryName(entry, fields, people);
  const { line } = place;
  const open = () => onOpen(entry, within);
  const choosing = { isChoosing, isChosen, onMark, line };
  const cell = (at: number) => ({
    "data-at": at,
    "aria-selected":
      (right !== undefined && at >= left! && at <= right) || undefined,
  });
  const tint = (at: number) => (
    <Tint {...{ at, isChosen, left, right, isTop, isBottom }} />
  );
  return (
    <tr
      {...tableRow(place)}
      aria-selected={isChoosing ? isChosen : undefined}
      className={`${rowLook} max-md:h-(--line)`}
    >
      <NameCell gutter={canChoose} {...cell(0)}>
        <div className="max-md:flex max-md:items-center">
          {mark && <Mark id={mark} name={name} isList={false} {...choosing} />}
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={open}
            className="min-h-target w-full min-w-0 text-left md:hidden"
          >
            <span className={nameLook}>
              <RowName
                oneLine
                below={entryPreview(entry, [first, ...columns], people)}
              >
                {name}
              </RowName>
              <WithoutAccountSign entry={entry} />
            </span>
          </button>
          <div className={`${INNER} text-fg font-[550] max-md:hidden`}>
            <NameCellValue
              entry={entry}
              field={first}
              within={within}
              onOpen={open}
            />
          </div>
        </div>
        <Tint
          {...{ isChosen, left, right, isTop, isBottom }}
          at={0}
          hasMargin={canChoose}
        />
      </NameCell>
      {columns.map((field, index) => (
        <td
          key={field.id}
          role="cell"
          {...cell(index + 1)}
          className={`${valueCell} md:relative`}
        >
          <div className={INNER}>
            <ValueCell entry={entry} field={field} within={within} />
          </div>
          {tint(index + 1)}
        </td>
      ))}
      <MenuCell>
        <RowSwipe>
          <EntryMenu
            {...{ entry, canChoose, line, isChosen, onMark }}
            onOpen={open}
          />
        </RowSwipe>
      </MenuCell>
    </tr>
  );
});

export const EntryItem = memo(function EntryItem({
  entry,
  columns,
  within,
  onOpen,
  canChoose,
  mark,
  isChoosing,
  isChosen,
  onMark,
  ...place
}: RowProps) {
  const { fields, people } = useSource();
  const first = fields[0]!;
  const name = entryName(entry, fields, people);
  const { line } = place;
  const open = () => onOpen(entry, within);
  return (
    <li
      {...listItem(place)}
      className={`${LIST_ROW} relative ${isChosen ? "bg-accent/10" : ""}`}
    >
      {mark && (
        <Mark
          id={mark}
          name={name}
          isList
          {...{ line, isChoosing, isChosen, onMark }}
        />
      )}
      <button
        type="button"
        aria-haspopup="dialog"
        data-cell={cellId(entry.id, first.id, within)}
        onClick={open}
        className="rounded-control flex h-[calc(var(--line)-1px)] min-w-0 flex-1 items-center gap-4 text-left focus-visible:-outline-offset-2"
      >
        <span className="text-fg flex min-w-0 items-center gap-1.5 md:max-w-3/5 md:shrink-0">
          <span className="min-w-0 truncate">{name}</span>
          <WithoutAccountSign entry={entry} />
        </span>
        <span className="text-muted ml-auto min-w-0 truncate text-[0.8125rem] max-md:hidden">
          {entryPreview(entry, [first, ...columns], people)}
        </span>
      </button>
      <div className="pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100 pointer-fine:focus-within:opacity-100">
        <RowSwipe>
          <EntryMenu
            {...{ entry, canChoose, line, isChosen, onMark }}
            onOpen={open}
          />
        </RowSwipe>
      </div>
    </li>
  );
});

/** Where an entry comes. The keys can already go through its cells, `ids` in their order. */
export function WaitingLine({
  ids,
  mark,
  hasMargin,
  isList,
  ...place
}: Place & {
  ids: string[];
  /** See Choosing. Nothing can be chosen yet, but the keys pass here. */
  mark?: string;
  hasMargin: boolean;
  isList: boolean;
}) {
  const cell = (id: string, at: number) => (
    <div
      data-cell={id}
      tabIndex={-1}
      className={`${INNER} w-full focus-visible:-outline-offset-2`}
    >
      <span aria-hidden="true" className="bg-active h-2 w-3/5 rounded" />
      {at === 0 && <span className="sr-only">Eintrag wird geladen</span>}
    </div>
  );
  const sign = mark && (
    <span
      data-cell={mark}
      tabIndex={-1}
      className={`absolute inset-y-0 w-6 focus-visible:-outline-offset-2 max-md:hidden ${isList ? "-left-6" : "left-0"}`}
    />
  );
  return isList ? (
    <li {...listItem(place)} className={`${LIST_ROW} relative`}>
      {sign}
      {cell(ids[0]!, 0)}
    </li>
  ) : (
    <tr {...tableRow(place)} className={`${rowLook} max-md:h-(--line)`}>
      <NameCell gutter={hasMargin}>
        {sign}
        {cell(ids[0]!, 0)}
      </NameCell>
      {ids.slice(1).map((id, at) => (
        <td key={id} role="cell" className={valueCell}>
          {cell(id, at + 1)}
        </td>
      ))}
      <MenuCell />
    </tr>
  );
}

/** The heading of a group, with what its values come to below the columns. */
export function GroupLine({
  id,
  name,
  sign,
  size,
  isOpen,
  onToggle,
  onAdd,
  columns,
  summaryOf,
  isList,
  hasMargin,
  ...place
}: Place & {
  /** The rows begin in the margin of the page. */
  hasMargin: boolean;
  /** As in `data-cell`. */
  id: string;
  name: string;
  sign?: ReactNode;
  /** How many entries it has. */
  size: number;
  isOpen: boolean;
  onToggle: () => void;
  /** Undefined where no new entry can be. */
  onAdd?: () => void;
  columns: EntryField[];
  /** Null for a column without one. */
  summaryOf: (field: EntryField) => string | null;
  isList: boolean;
}) {
  const summaries = columns.flatMap((field) => {
    const text = summaryOf(field);
    return text === null ? [] : [`${field.name}: ${text}`];
  });
  const line = summaries.join(", ");
  const heading = (
    <div className={`${INNER} w-full gap-1`}>
      <button
        type="button"
        data-cell={id}
        aria-expanded={isOpen}
        onClick={onToggle}
        className="hover:bg-hover rounded-control min-h-target flex min-w-0 items-center gap-2 px-1.5 text-left font-semibold focus-visible:-outline-offset-2"
      >
        <Icon
          name="chevron"
          className={`text-muted size-3 ${isOpen ? "" : "-rotate-90"}`}
        />
        <GroupTitle oneLine sign={sign} name={name} count={size} />
      </button>
      {line && (
        <span
          data-tip={line}
          // The name keeps its room, this takes what is left.
          className={`text-muted min-w-0 shrink-9999 truncate text-xs font-normal ${isList ? "ml-auto" : "md:hidden"}`}
        >
          {line}
        </span>
      )}
      {onAdd && (
        <Button
          look="quiet"
          icon="plus"
          label={`Eintrag in „${name}“ anlegen`}
          onClick={onAdd}
        />
      )}
    </div>
  );
  if (isList) {
    return (
      <li
        {...listItem(place)}
        className={`${LIST_ROW} pl-0 hover:bg-transparent`}
      >
        {heading}
      </li>
    );
  }
  return (
    <tr {...tableRow(place)} className="max-md:flex max-md:h-(--line)">
      <th
        role="rowheader"
        scope="rowgroup"
        className={`border-rule text-fg md:bg-bg border-t text-left font-normal max-md:min-w-0 max-md:flex-1 md:z-2 md:@min-[36rem]:sticky md:@min-[36rem]:left-0 ${hasMargin ? `md:relative ${GUTTER} md:pl-6!` : ""}`}
      >
        {heading}
      </th>
      {columns.map((field) => (
        <td key={field.id} role="cell" className={`${valueCell} text-muted`}>
          <div className={INNER}>
            <span className="truncate text-xs">{summaryOf(field)}</span>
          </div>
        </td>
      ))}
      <td role="cell" className="border-rule border-t max-md:hidden" />
    </tr>
  );
}
