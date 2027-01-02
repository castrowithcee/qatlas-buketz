import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
} from "react";
import { OptionSign } from "@/app/_ui/option-sign";
import { Button } from "@/app/_ui/button";
import { isPlainClick } from "@/app/_ui/item-view";
import { BoardColumn, laneId } from "@/app/_ui/lane";
import { baseEntryPath } from "@/lib/auth/routes";
import type { BaseEntry } from "@/lib/bases";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import { cellId } from "./cell-editor";
import { CARD, CardContent, CardGap, ITEM, WaitingCard } from "./entry-cards";
import { EntryMenu, listItem } from "./entry-rows";
import { groupSummary } from "./entry-text";
import type { EntryWindows, Snapshot } from "./entry-windows";
import { cardMoves, waitingId, type Lane } from "./lanes";
import { linesOf, sectionKey, type Section } from "./lines";
import { useSource } from "./source";
import type { EntryField } from "./types";
import { useSeenLines } from "./use-seen-lines";

/** How many cards of a column the server renders. */
const FIRST_CARDS = 15;
/**
 * All cards have the same height, whatever is in them, because the place of all others is computed from that.
 * `--line` is that of headings, which stand elsewhere here.
 */
const CARDS =
  "[--gap:0.375rem] [--line:0rem] [--row:calc(max(2.75rem,var(--image)+2.5rem+2px+var(--facts)*1.25rem)+var(--gap))]";

/** The id of the card at a place of a column, as in `data-cell`, also while its entry is being loaded. */
export const cardId = (
  windows: EntryWindows,
  section: Section,
  offset: number,
  first: EntryField,
) =>
  cellId(
    windows.entryAt(section, offset)?.id ?? waitingId(offset),
    first.id,
    section.key,
  );

/** What all cards of the board have in common. */
export type LaneCards = {
  /** Null without room for one. */
  image: EntryField | null;
  /** Beside the name. */
  columns: EntryField[];
  /** They stand in the order of the table, so that a card can be given a place. */
  isOrdered: boolean;
  /** `key`: of the column that it was opened in. */
  onOpen: (entry: BaseEntry, key: string) => void;
  /** Takes the id of one of its cardMoves. */
  onMove: (entry: BaseEntry, key: string, offset: number, id: string) => void;
};

const LaneCard = memo(function LaneCard({
  entry,
  within,
  lanes,
  image,
  columns,
  isOrdered,
  onOpen,
  onMove,
  ...place
}: LaneCards & {
  entry: BaseEntry;
  /** The key of its column. */
  within: string;
  lanes: Lane[];
  /** In the column. */
  line: number;
  count: number;
}) {
  const { place: table, fields, canEdit } = useSource();
  const { line, count } = place;
  const open = () => onOpen(entry, within);
  return (
    <li
      {...listItem(place)}
      data-card
      data-drag-item={canEdit ? entry.id : undefined}
      data-drag-card={canEdit || undefined}
      className={ITEM}
    >
      <div className={`group/card ${CARD} hover:border-control`}>
        {/* A link and no button, because the mouse drags a card by whatever is no button. */}
        <a
          href={baseEntryPath(
            table.workspaceId,
            table.baseId,
            table.tableId,
            entry.id,
          )}
          aria-haspopup="dialog"
          data-cell={cellId(entry.id, fields[0]!.id, within)}
          onClick={(event) => {
            if (!isPlainClick(event)) return;
            event.preventDefault();
            open();
          }}
          className="flex min-h-0 w-full flex-1 flex-col focus-visible:-outline-offset-2"
        >
          <CardContent
            entry={entry}
            image={image}
            columns={columns}
            nameClass={image ? "" : "pe-7 pointer-coarse:pe-10"}
          />
        </a>
        <div
          data-drag-menu
          className="bg-bg rounded-control absolute end-1 top-1 flex pointer-fine:opacity-0 pointer-fine:group-hover/card:opacity-100 pointer-fine:focus-within:opacity-100"
        >
          <EntryMenu
            entry={entry}
            line={line}
            onOpen={open}
            moves={
              canEdit
                ? cardMoves(lanes, within, line, count, isOrdered)
                : undefined
            }
            onMove={(id) => onMove(entry, within, line, id)}
          />
        </div>
      </div>
    </li>
  );
});

/**
 * A column of a board, which scrolls by itself. Only the cards in sight are there, and the one with the focus.
 * The others leave their room.
 */
export const BoardLane = memo(function BoardLane({
  lane: { key, name, color, icon, section, texts },
  lanes,
  windows,
  shown,
  cards,
  active,
  summaryOptions,
  onSeen,
  onAdd,
}: {
  lane: Lane;
  /** All of the board. */
  lanes: Lane[];
  windows: EntryWindows;
  /** What the windows hold now. */
  shown: Snapshot;
  cards: LaneCards;
  /** The place of the card that somebody is on, which stays however far the others are scrolled. */
  active?: number;
  summaryOptions: BaseViewOptions["summaries"];
  /** Tells which places are in sight. */
  onSeen: (key: string, from: number, to: number) => void;
  /** Undefined where no new entry can be. */
  onAdd?: (section: Section) => void;
}) {
  const { fields, canEdit } = useSource();
  const { count } = section;
  const frame = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLUListElement>(null);
  const lines = useMemo(() => linesOf([{ key, count }]), [key, count]);
  const { from, to } = useSeenLines(frame, body, lines, false, FIRST_CARDS);
  useEffect(() => onSeen(key, from, to), [onSeen, key, from, to]);
  // Another list begins at its top.
  useLayoutEffect(() => {
    frame.current!.scrollTop = 0;
  }, [windows]);

  const offsets = Array.from({ length: to - from }, (_, at) => from + at);
  if (active !== undefined && !offsets.includes(active)) {
    offsets.push(active);
    offsets.sort((a, b) => a - b);
  }
  const gap = (id: string, before: number, next: number) => (
    <CardGap key={id} headings={0} cards={next - before - 1} />
  );
  const card = (offset: number) => {
    const entry = windows.entryAt(section, offset);
    return entry ? (
      <LaneCard
        key={entry.id}
        {...cards}
        entry={entry}
        within={key}
        lanes={lanes}
        line={offset}
        count={count}
      />
    ) : (
      <WaitingCard
        key={waitingId(offset)}
        id={cardId(windows, section, offset, fields[0]!)}
        dragId={canEdit ? waitingId(offset) : undefined}
        hasImage={cards.image !== null}
        line={offset}
        count={count}
      />
    );
  };
  const content = offsets.flatMap((offset, at) => [
    gap(`before ${offset}`, offsets[at - 1] ?? -1, offset),
    card(offset),
  ]);
  content.push(gap("after", offsets.at(-1) ?? -1, count));

  const found = shown.summary?.groups.find(
    ({ value }) => sectionKey(value) === key,
  )?.summary;
  const summary =
    count > 0 &&
    fields
      .flatMap((field) => {
        const text = groupSummary(field, summaryOptions, found);
        return text === null ? [] : [`${field.name}: ${text}`];
      })
      .join(", ");
  return (
    <BoardColumn
      id={laneId(key)}
      sign={color && <OptionSign color={color} icon={icon} />}
      name={name}
      count={count}
      drop={
        canEdit && texts ? { list: key, whole: !cards.isOrdered } : undefined
      }
      above={
        summary && (
          <p data-tip={summary} className="text-muted truncate px-2 text-xs">
            {summary}
          </p>
        )
      }
      list={
        <div
          ref={frame}
          data-drag-scroll
          className="max-h-[calc(var(--embedded-room,var(--room,90dvh))-11rem)] min-h-2 overflow-x-hidden overflow-y-auto [overflow-anchor:none]"
        >
          <ul
            ref={body}
            data-lane={key}
            aria-label={name}
            className={`${CARDS} ${cards.image ? "[--image:7rem]" : "[--image:0rem]"}`}
            style={{ "--facts": cards.columns.length } as CSSProperties}
          >
            {content}
          </ul>
        </div>
      }
      footer={
        onAdd && (
          <Button
            look="quiet"
            icon="plus"
            aria-label={`Eintrag in „${name}“ anlegen`}
            className="self-start"
            onClick={() => onAdd(section)}
          >
            Eintrag
          </Button>
        )
      }
    />
  );
});
