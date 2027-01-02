import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { fieldText } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/entry-text";
import type { AppEntry, OpenAppPage } from "@/lib/apps";
import { Button } from "../button";
import { EmptyState } from "../empty-state";
import { Field } from "../form";
import { useNear } from "../use-near";
import { AppBlock } from "./block";
import { useAppScene } from "./data";
import { MoreButton } from "./entries-view";
import { ENTRY_PLACE, useEditable } from "./entry-blocks";
import { LoadFailed } from "./frame";
import { AppGrid } from "./grid";
import { useKnownEntry } from "./known";
import { UnsavedInputs } from "./unsaved";
import { useEntries, useRemote, type Load } from "./use-remote";
import { shownEntry } from "./values";

/** Which entry of a page is chosen. Whoever shows the page says where that is kept. */
export type EntryChoice = {
  /** Null while none is. It can be the id of one that is not there. */
  id: string | null;
  open: (entryId: string) => void;
  /** Back to where none is chosen. */
  close: () => void;
};

/** How many entries come at once. */
const PART = 50;
const SEARCH_DELAY_MS = 200;
const MAX_SEARCH = 200;

/** Side by side from the width on at which the blocks of the entry keep their columns beside the list. */
const BESIDE = {
  frame:
    "@min-[44rem]:grid @min-[44rem]:grid-cols-[minmax(11rem,16.25rem)_minmax(32rem,1fr)] @min-[44rem]:items-start @min-[44rem]:gap-4 @min-[60rem]:gap-6",
  list: "@min-[44rem]:sticky @min-[44rem]:top-[calc(var(--top-bar)+1rem)] @min-[44rem]:flex @min-[44rem]:max-h-[max(20rem,calc(100dvh-var(--top-bar)-10rem))]",
  card: "@min-[44rem]:border-line @min-[44rem]:rounded-content @min-[44rem]:bg-bg @min-[44rem]:border @min-[44rem]:p-3.5 @min-[60rem]:p-5",
};

/** Where an app stands on a page, its list must not go on forever above what comes below it. Elsewhere it is not set. */
const BOUNDED = "max-h-(--app-list)";

const isShown = (element: Element | null) =>
  element !== null && element.getClientRects().length > 0;

/** A text that has not changed for a moment. */
function useSettled(text: string): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return settled;
}

/** In place of the blocks of a page, for the entry that is shown, null without any. */
type RenderBlocks = (entry: AppEntry | null) => ReactNode;

/**
 * A page of kind list: its entries to search and choose from, and beside them or in their place the chosen one. With
 * `renderBlocks` both are always there, also when there is nothing to choose from: the blocks themselves count then.
 */
export function ListPage({
  page,
  choice,
  renderBlocks,
}: {
  page: OpenAppPage;
  choice: EntryChoice;
  renderBlocks?: RenderBlocks;
}) {
  const [text, setText] = useState("");
  const q = useSettled(text.trim());
  const entries = useEntries(null, { limit: PART, ...(q && { q }) }, true);
  const { value, isOld } = entries;
  const items = value?.items;

  const details = useRef<HTMLElement>(null);
  // Without a choice nobody sees them on a phone, and nothing is loaded for them there.
  const isDetailed = useNear(details);
  const [first, setFirst] = useState<string | null>(null);
  // It stays the same one as long as it is there, whatever is searched for or comes before it.
  if (items && !isOld && !q && !items.some(({ id }) => id === first)) {
    const next = items[0]?.id ?? null;
    if (next !== first) setFirst(next);
  }
  const shownId = choice.id ?? (isDetailed ? first : null);
  const shown = useKnownEntry(null, shownId);

  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  /** How far down in the window the entry was when it was chosen. */
  const left = useRef<number>(null);
  const before = useRef(choice.id);
  useLayoutEffect(() => {
    const from = before.current;
    before.current = choice.id;
    if (from === choice.id) return;
    if (choice.id !== null) {
      // It begins at its top, also beside a list that stays in sight.
      const { top = 0 } = details.current?.getBoundingClientRect() ?? {};
      if (top < 0) details.current!.scrollIntoView({ block: "start" });
      if (!isShown(list.current)) back.current?.focus({ preventScroll: true });
      return;
    }
    if (isShown(details.current)) return;
    const row = rowOf(list.current, from);
    if (!row) return;
    // By the row and not by the window: what lies above can have another height by now.
    if (left.current === null) row.scrollIntoView({ block: "center" });
    else {
      // A list that scrolls by itself has forgotten how far.
      row.scrollIntoView({ block: "nearest" });
      window.scrollBy(0, row.getBoundingClientRect().top - left.current);
    }
    row.focus({ preventScroll: true });
  }, [choice.id]);

  function open(entryId: string) {
    if (choice.id === null) {
      const row = rowOf(list.current, entryId);
      left.current = row?.getBoundingClientRect().top ?? null;
    }
    choice.open(entryId);
  }

  const isEmpty = items?.length === 0 && !isOld;
  const isGone = entries.state === "gone";
  // Then there is nothing to choose from. The place of the details stays the same element, which is observed.
  const hasNone = isEmpty && !q && text === "" && choice.id === null;
  const showsBoth = renderBlocks !== undefined;
  return (
    <div className="@container min-w-0">
      {isGone && (
        <UnsavedInputs place={ENTRY_PLACE} shownId={null} editable={[]} />
      )}
      <div
        className={
          isGone && !showsBoth
            ? "hidden"
            : `flex min-w-0 flex-col ${showsBoth ? "gap-4" : ""} ${hasNone || isGone ? "" : BESIDE.frame}`
        }
      >
        <div
          ref={list}
          className={
            hasNone || isGone
              ? "hidden"
              : `min-w-0 flex-col gap-2 ${choice.id === null || showsBoth ? "flex" : "hidden"} ${showsBoth ? "max-h-64 overflow-y-auto @min-[44rem]:overflow-visible" : BOUNDED} ${BESIDE.list}`
          }
        >
          {!hasNone && (
            <>
              <div
                role="search"
                onKeyDown={(event) => {
                  if (event.key !== "ArrowDown") return;
                  event.preventDefault();
                  list.current
                    ?.querySelector<HTMLElement>("[data-entry][tabindex='0']")
                    ?.focus();
                }}
              >
                <Field
                  label={`${page.name} suchen`}
                  hideLabel
                  placeholder={`${page.name} suchen`}
                  type="search"
                  autoComplete="off"
                  enterKeyHint="search"
                  maxLength={MAX_SEARCH}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                />
              </div>
              <p
                role="status"
                className={isEmpty && q ? "text-muted px-3 text-sm" : "sr-only"}
              >
                {q && !isOld && items
                  ? foundText(items.length, value.next)
                  : ""}
              </p>
              {entries.state === "failed" && (
                <LoadFailed
                  isOld={value !== null}
                  onRetry={() => entries.run()}
                />
              )}
              <EntryList
                {...{ page, shownId }}
                entries={items ?? NONE}
                isBusy={isOld || entries.state === "busy"}
                more={value?.next && !isOld ? entries.more : undefined}
                hasFailed={entries.state === "failed"}
                onOpen={open}
              />
            </>
          )}
        </div>
        <section
          ref={details}
          aria-label={shown?.entry.name ?? "Eintrag"}
          className={`min-w-0 flex-col gap-3 @min-[44rem]:flex ${choice.id === null && !hasNone && !showsBoth ? "hidden" : "flex"}`}
        >
          {hasNone ? (
            <EmptyState title="Noch keine Einträge">
              Sobald es Einträge für dich gibt, erscheinen sie hier.
            </EmptyState>
          ) : showsBoth ? null : (
            <Button
              ref={back}
              data-edge-back
              look="quiet"
              icon="back"
              onClick={choice.close}
              className="self-start @min-[44rem]:hidden"
            >
              {backText(page.name)}
            </Button>
          )}
          {(!isGone || showsBoth) && (
            <Details
              {...{ page, shownId, renderBlocks }}
              isChosen={choice.id !== null}
              onOpen={open}
            />
          )}
        </section>
      </div>
    </div>
  );
}

const NONE: AppEntry[] = [];

/** "Alle Weine", but never "Alle Meine Bestellungen". */
const backText = (name: string) =>
  /\s/.test(name) ? "Alle Einträge" : `Alle ${name}`;

function foundText(count: number, next: string | null): string {
  if (count === 0) return "Nichts gefunden.";
  if (next) return `Mehr als ${count} Einträge gefunden.`;
  return count === 1 ? "1 Eintrag gefunden." : `${count} Einträge gefunden.`;
}

const rowOf = (within: Element | null, entryId: string | null) =>
  [...(within?.querySelectorAll<HTMLElement>("[data-entry]") ?? [])].find(
    (row) => row.dataset.entry === entryId,
  );

/** Goes on by itself towards its end. The arrow keys lead from entry to entry, and Tab past all of them. */
function EntryList({
  page: { name, subtitleFieldId },
  entries,
  shownId,
  isBusy,
  more,
  hasFailed,
  onOpen,
}: {
  page: OpenAppPage;
  entries: AppEntry[];
  shownId: string | null;
  isBusy: boolean;
  /** Undefined at the end. */
  more?: () => void;
  hasFailed: boolean;
  onOpen: (entryId: string) => void;
}) {
  const end = useRef<HTMLDivElement>(null);
  const isNear = useNear(end);
  const goesOn = isNear && !isBusy && !hasFailed && more !== undefined;
  useEffect(() => {
    if (goesOn) more?.();
    // Once for every part: with it the number of the entries changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goesOn, entries.length]);

  const [focused, setFocused] = useState<string | null>(null);
  const ids = useMemo(() => new Set(entries.map(({ id }) => id)), [entries]);
  const stop =
    [focused, shownId].find((id) => id !== null && ids.has(id)) ??
    entries[0]?.id;

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    const line = (event.target as Element).closest("li");
    const to = {
      ArrowDown: line?.nextElementSibling,
      ArrowUp: line?.previousElementSibling,
      Home: line?.parentElement?.firstElementChild,
      End: line?.parentElement?.lastElementChild,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const row = to?.querySelector<HTMLElement>("[data-entry]");
    if (row) row.focus();
    else if (event.key === "ArrowUp") {
      event.currentTarget.parentElement?.querySelector("input")?.focus();
    }
  }
  return (
    <div
      aria-busy={isBusy}
      // Its own scrolling beside the entry, so that the one stays where it is while the other is read.
      className="flex min-h-0 min-w-0 flex-col gap-2 overflow-y-auto"
      onKeyDown={onKeyDown}
      onFocus={({ target }) => setFocused(target.dataset.entry ?? null)}
      onClick={({ target }) => {
        const row = (target as Element).closest<HTMLElement>("[data-entry]");
        if (row) onOpen(row.dataset.entry!);
      }}
    >
      {entries.length > 0 && (
        <ul aria-label={name} className="flex min-w-0 flex-col gap-0.5">
          {entries.map((entry) => (
            <Row
              key={entry.id}
              entry={entry}
              subtitleFieldId={subtitleFieldId}
              isShown={entry.id === shownId}
              isStop={entry.id === stop}
            />
          ))}
        </ul>
      )}
      <div ref={end}>
        {more && <MoreButton isBusy={isBusy} onMore={more} />}
      </div>
    </div>
  );
}

/** Its look costs nothing as long as it is out of sight, of which there can be thousands. */
const Row = memo(function Row({
  entry,
  subtitleFieldId,
  isShown,
  isStop,
}: {
  entry: AppEntry;
  subtitleFieldId: string | undefined;
  isShown: boolean;
  /** The one that Tab leads to. */
  isStop: boolean;
}) {
  const { fields } = useAppScene();
  const shown = shownEntry(
    entry,
    subtitleFieldId ? [subtitleFieldId] : [],
    fields,
  );
  const [field] = shown.fields;
  const subtitle = field && fieldText(shown.entry, field, shown.people);
  return (
    <li
      className={`[content-visibility:auto] ${subtitle ? "[contain-intrinsic-size:auto_3.5rem]" : "[contain-intrinsic-size:auto_2.75rem]"}`}
    >
      <button
        type="button"
        data-entry={entry.id}
        tabIndex={isStop ? 0 : -1}
        aria-current={isShown || undefined}
        className="hover:bg-hover aria-[current]:bg-accent-soft rounded-control flex min-h-11 w-full min-w-0 flex-col justify-center px-3 py-2 text-left focus-visible:-outline-offset-2"
      >
        <span className="font-semibold wrap-anywhere">
          {entry.name ?? "Ohne Namen"}
        </span>
        {subtitle && (
          <span className="text-muted text-[0.8125rem] leading-5 wrap-anywhere">
            {subtitle}
          </span>
        )}
      </button>
    </li>
  );
});

/** The blocks of the page for the entry that is shown. */
function Details({
  page,
  shownId,
  renderBlocks,
  isChosen,
  onOpen,
}: {
  page: OpenAppPage;
  shownId: string | null;
  renderBlocks: RenderBlocks | undefined;
  isChosen: boolean;
  onOpen: (entryId: string) => void;
}) {
  const { data, known } = useAppScene();
  const { entry: ask } = data;
  const load = useCallback<Load<{ hasEntry: boolean }>>(
    async (signal, _now, round) => {
      if (shownId === null) return { hasEntry: false };
      const entry = await ask(shownId, signal);
      if (entry && !signal.aborted) known.note(null, [entry], round);
      return { hasEntry: entry !== null };
    },
    [ask, known, shownId],
  );
  const { value, state, isOld, run } = useRemote(load, shownId !== null);
  const found = useKnownEntry(null, shownId);
  const isGone = shownId !== null && !isOld && value?.hasEntry === false;
  const entry = isGone ? undefined : found?.entry;
  const editable = useEditable(
    page.blocks.flatMap((block) =>
      block.type === "field" && block.editable ? [block.fieldId] : [],
    ),
  );
  return (
    <>
      <p role="status" className="sr-only">
        {isChosen && entry
          ? `„${entry.name ?? "Ohne Namen"}“ wird angezeigt.`
          : ""}
      </p>
      {state === "failed" && (
        <LoadFailed isOld={entry !== undefined} onRetry={() => run()} />
      )}
      <UnsavedInputs
        place={ENTRY_PLACE}
        shownId={entry?.id ?? null}
        editable={editable}
        opens={(id) =>
          isGone && id === shownId ? undefined : () => onOpen(id)
        }
      />
      {isGone && !renderBlocks ? (
        <EmptyState title="Diesen Eintrag gibt es hier nicht">
          Wähle einen anderen aus der Liste.
        </EmptyState>
      ) : (
        <div
          aria-busy={shownId !== null && !entry && state !== "failed"}
          className="min-w-0"
        >
          <div className={`min-w-0 ${BESIDE.card}`}>
            {renderBlocks ? (
              renderBlocks(entry ?? null)
            ) : (
              <EntryBlocks page={page} entry={entry ?? null} />
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** The blocks of a page of kind list for one entry, null where there is none. */
function EntryBlocks({
  page,
  entry,
}: {
  page: OpenAppPage;
  entry: AppEntry | null;
}) {
  return (
    <AppGrid blocks={page.blocks}>
      {(block) => <AppBlock block={block} entry={entry} />}
    </AppGrid>
  );
}
