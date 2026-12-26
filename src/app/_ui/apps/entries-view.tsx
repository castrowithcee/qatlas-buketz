import { useCallback, useMemo, useRef, useState } from "react";
import {
  countText,
  entryPreview,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/entry-text";
import {
  isShown,
  Thumbnail,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/file-value";
import type { EntryField } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/types";
import type { AppViewSummary } from "@/lib/apps";
import { MAX_SORT_FIELDS } from "@/lib/bases/rules";
import { CARD, cardList, CardText, IMAGE, ITEM, NoImage } from "../bases/card";
import { Button } from "../button";
import { DataTable } from "../data-table";
import { GroupTitle } from "../group-title";
import { useNear } from "../use-near";
import type { ChangedPlace } from "./change-value";
import { useAppScene, type FoundEntries } from "./data";
import { useEditable, useMarked } from "./entry-blocks";
import { EntrySheet } from "./entry-sheet";
import { ViewFrame } from "./frame";
import { sectionsOf, summaryTexts } from "./groups";
import type { BlockOf } from "./types";
import { UnsavedInputs } from "./unsaved";
import { useEntries, useRemote } from "./use-remote";
import { AppValue, useImageSource } from "./value";
import { nameOf, shownEntry, shownField, type ShownEntry } from "./values";

type View = BlockOf<"view">;

/** How many entries come at once. */
const PART = { table: 50, list: 50, gallery: 24 };

export type ShownSection = {
  key: string;
  title?: string;
  count: number | null;
  rows: ShownEntry[];
};
type Shows = {
  block: View;
  sections: ShownSection[];
  onOpen: (shown: ShownEntry) => void;
};

/** What a card or line needs of an entry: what it shows, and its image beside that. */
export function useShownEntries(block: View) {
  const { fields } = useAppScene();
  const { fields: ids, imageField } = block.options;
  return useCallback(
    (entry: FoundEntries["items"][number]) =>
      shownEntry(
        entry,
        [...new Set([...ids, ...(imageField ? [imageField] : [])])],
        fields,
      ),
    [ids, imageField, fields],
  );
}

/** The way to all values of an entry, and to what was entered there and is not saved. */
export function useOpenEntry(block: View) {
  const { known } = useAppScene();
  const [opened, setOpened] = useState<string | null>(null);
  /** The entries that a change has taken out of the view, as long as they are open. */
  const [gone, setGone] = useState<string | null>(null);
  const marked = useMarked(block.editable);
  const editable = useEditable(block.editable);
  const { fields, imageField } = block.options;
  const place: ChangedPlace = {
    blockId: block.id,
    viewName: block.name,
    onLeft: setGone,
  };
  const open = (entryId: string) => {
    setGone(null);
    setOpened(entryId);
  };
  return {
    place,
    editable,
    open: ({ entry }: ShownEntry) => open(entry.id),
    unsaved: (
      <UnsavedInputs
        place={place}
        shownId={opened}
        editable={editable}
        opens={(entryId) =>
          known.find(block.id, entryId) ? () => open(entryId) : undefined
        }
      />
    ),
    sheet: opened !== null && (
      <EntrySheet
        {...{ place, marked, editable }}
        entryId={opened}
        fieldIds={[
          ...new Set([
            ...fields,
            ...(imageField ? [imageField] : []),
            ...marked,
          ]),
        ]}
        isGone={gone === opened}
        onClose={() => setOpened(null)}
      />
    ),
  };
}

/** A table, a list or a gallery of entries, a part of them at first. */
export function EntriesView({
  block,
  look,
}: {
  block: View;
  /** Another one than that of the view for a board that has lost its columns. */
  look: keyof typeof PART;
}) {
  const { data, fields, timeZone } = useAppScene();
  const frame = useRef<HTMLElement>(null);
  const isNear = useNear(frame);
  const { id, options } = block;
  const { sort, summaries } = options;
  const { fieldId, descending = false } = options.group ?? {};
  const asked = {
    limit: PART[look],
    ...(fieldId && {
      sort: [
        { fieldId, descending },
        ...sort.filter((by) => by.fieldId !== fieldId),
      ].slice(0, MAX_SORT_FIELDS),
    }),
  };
  const entries = useEntries(id, asked, isNear);
  const isCounted = Object.keys(summaries).length > 0 || fieldId !== undefined;
  const count = useCallback(
    (signal: AbortSignal) => data.summary(id, signal),
    [data, id],
  );
  const summary = useRemote<AppViewSummary>(count, isNear && isCounted);
  const toShown = useShownEntries(block);
  const { value } = entries;
  const sections = useMemo(
    () =>
      sectionsOf(
        value?.items ?? [],
        options.group,
        fields,
        summary.value,
        timeZone,
      ).map(({ entries, ...section }): ShownSection => ({
        ...section,
        rows: entries.map(toShown),
      })),
    [value, options.group, fields, summary.value, timeZone, toShown],
  );
  const { open, sheet, unsaved } = useOpenEntry(block);
  const Look = { table: Table, list: List, gallery: Gallery }[look];
  const hasEntries = (value?.items.length ?? 0) > 0;
  const told = summary.value
    ? [
        countText(summary.value.count),
        ...summaryTexts(summaries, summary.value.summary, fields),
      ]
    : [];
  return (
    <ViewFrame
      block={block}
      ref={frame}
      remote={{
        value,
        state:
          entries.state === "ready" && summary.state === "failed"
            ? "failed"
            : entries.state,
        run() {
          entries.run();
          if (summary.state === "failed") summary.run();
        },
      }}
    >
      {unsaved}
      {hasEntries ? (
        <Look block={block} sections={sections} onOpen={open} />
      ) : (
        <NoEntries />
      )}
      {value?.next && (
        <MoreButton isBusy={entries.state === "busy"} onMore={entries.more} />
      )}
      {hasEntries && told.length > 0 && (
        <p className="text-muted flex flex-wrap gap-x-4 gap-y-1 px-2 text-xs tabular-nums">
          {told.map((text) => (
            <span key={text}>{text}</span>
          ))}
        </p>
      )}
      {sheet}
    </ViewFrame>
  );
}

export const NoEntries = () => (
  <p className="text-muted py-2 text-sm">Keine Einträge.</p>
);

export const MoreButton = ({
  isBusy,
  onMore,
  about,
}: {
  isBusy: boolean;
  onMore: () => void;
  /** Tells it apart from others beside it. */
  about?: string;
}) => (
  <Button
    className="self-start"
    aria-disabled={isBusy}
    aria-label={about && `Weitere Einträge in „${about}“ zeigen`}
    onClick={() => {
      if (!isBusy) onMore();
    }}
  >
    {isBusy ? "Wird geladen …" : "Weitere Einträge zeigen"}
  </Button>
);

const hasMore = ({ editable = [] }: View, { fields }: ShownEntry) =>
  fields.length > 1 || editable.length > 0;

function Table({ block, sections, onOpen }: Shows) {
  const { fields } = useAppScene();
  const [first, ...others] = block.options.fields;
  const columns = others.flatMap((id) => shownField(id, fields) ?? []);
  return (
    <DataTable<{ id: string; shown: ShownEntry }>
      label={block.name}
      head={{ title: (first && fields[first]?.name) ?? "Name" }}
      groups={sections.map(({ rows, ...section }) => ({
        ...section,
        rows: rows.map((shown) => ({ id: shown.entry.id, shown })),
      }))}
      columns={columns.map(({ id, name }) => ({
        key: id,
        title: name,
        render: ({ shown }) => {
          const field = shown.fields.find((one) => one.id === id);
          return (
            field && (
              <AppValue blockId={block.id} shown={shown} field={field} short />
            )
          );
        },
      }))}
      name={({ shown }) => nameOf(shown)}
      renderName={({ shown }, usual) =>
        hasMore(block, shown) ? (
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={() => onOpen(shown)}
            className="w-full text-left hover:underline focus-visible:-outline-offset-2"
          >
            {usual}
          </button>
        ) : (
          usual
        )
      }
      subline={({ shown: { entry, fields, people } }) =>
        entryPreview(entry, fields, people)
      }
    />
  );
}

function List({ block, sections, onOpen }: Shows) {
  return sections.map(({ key, title, count, rows }) => (
    <div key={key} className="flex min-w-0 flex-col">
      {title !== undefined && (
        <h3 className="flex min-h-9 items-center gap-2 px-2 font-semibold">
          <GroupTitle name={title} count={count ?? undefined} />
        </h3>
      )}
      <ul aria-label={title ?? block.name} className="flex flex-col">
        {rows.map((shown) => {
          const { entry, fields, people } = shown;
          const preview = entryPreview(entry, fields, people);
          return (
            <li key={entry.id} className="border-rule not-first:border-t">
              <button
                type="button"
                aria-haspopup="dialog"
                disabled={!hasMore(block, shown)}
                onClick={() => onOpen(shown)}
                className="enabled:hover:bg-hover rounded-control flex min-h-11 w-full min-w-0 flex-col justify-center px-2 py-1.5 text-left focus-visible:-outline-offset-2"
              >
                <span className="font-[550] wrap-anywhere">
                  {nameOf(shown)}
                </span>
                {preview && (
                  <span className="text-muted text-[0.8125rem] wrap-anywhere">
                    {preview}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  ));
}

/** The image of a card: the first one of its field, else what stands for it. */
function CardImage({ block, shown }: { block: View; shown: ShownEntry }) {
  const { entry } = shown;
  const sourceOf = useImageSource(block.id, entry.id);
  const file = entry.files?.[block.options.imageField!]?.files.find(isShown);
  if (!file) return <NoImage />;
  // The name of the entry stands below it.
  return (
    <Thumbnail
      file={file}
      source={sourceOf(file)}
      alt=""
      fallback={<NoImage />}
      className={IMAGE}
    />
  );
}

/** Of a card beside its name and its image. */
export const cardFields = (block: View, { fields }: ShownEntry): EntryField[] =>
  fields.slice(1).filter(({ id }) => id !== block.options.imageField);

export function EntryCard({
  block,
  shown,
  onOpen,
}: {
  block: View;
  shown: ShownEntry;
  onOpen: (shown: ShownEntry) => void;
}) {
  const { entry, people } = shown;
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      disabled={!hasMore(block, shown)}
      onClick={() => onOpen(shown)}
      className={`${CARD} enabled:hover:border-control w-full text-left focus-visible:-outline-offset-2`}
    >
      {block.options.imageField && <CardImage block={block} shown={shown} />}
      <CardText
        name={nameOf(shown)}
        entry={entry}
        people={people}
        columns={cardFields(block, shown)}
      />
    </button>
  );
}

function Gallery({ block, sections, onOpen }: Shows) {
  const { cardSize = "medium", imageField } = block.options;
  const [some] = sections.flatMap(({ rows }) => rows);
  const style = {
    "--facts": some ? cardFields(block, some).length : 0,
    ...(!imageField && { "--image": "0rem" }),
  } as React.CSSProperties;
  return (
    <ul
      aria-label={block.name}
      style={style}
      // Below the last row nothing keeps a distance.
      className={`${cardList(cardSize)} -mb-3`}
    >
      {sections.flatMap(({ key, title, count, rows }) => [
        ...(title === undefined
          ? []
          : [
              <li key={key} className="flex min-h-9 items-center gap-2">
                <h3 className="font-semibold">
                  <GroupTitle name={title} count={count ?? undefined} />
                </h3>
              </li>,
            ]),
        ...rows.map((shown) => (
          <li key={shown.entry.id} data-card className={ITEM}>
            <EntryCard block={block} shown={shown} onOpen={onOpen} />
          </li>
        )),
      ])}
    </ul>
  );
}
