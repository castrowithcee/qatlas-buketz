"use client";

import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { SEARCH_MAX_LENGTH, type SearchNote } from "@/lib/search/language";
import { Button } from "../button";
import { EmptyState } from "../empty-state";
import { Icon } from "../icons";
import { useHeightVar } from "../use-height-var";
import {
  countText,
  DELETED,
  inTrash,
  isFiltered,
  SEARCH_TABS,
  searchQuery,
  STATE,
  tabCount,
  TRASH_KINDS,
  type SearchCounts,
  type SearchGroup,
  type SearchState,
} from "./address";
import { openHit } from "./person-hit";
import { SearchFilters } from "./search-filters";
import { SearchHelp } from "./search-help";
import type { TrashActions } from "./restore";
import { SearchResults, type HitPage } from "./search-results";
import { useSearchAddress } from "./use-search-address";

const NOTES: Record<SearchNote, string> = {
  unclosed_quote:
    "Ein Anführungszeichen ist nicht geschlossen. Was danach kommt, gilt als einzelne Wörter.",
  stray_operator: "Ein Zeichen ohne Wort dahinter wurde übergangen.",
  no_terms: "Darin ist nichts, wonach sich suchen lässt.",
  too_long: "Die Eingabe ist zu lang. Gesucht wird nur nach ihrem Anfang.",
};

const PHONE = "(width < 48rem)";

/** The page of the trash has no tab for a kind that has none. */
const tabsOf = (trash: boolean | undefined) =>
  trash
    ? SEARCH_TABS.filter(({ kinds }) => kinds.some((kind) => TRASH_KINDS[kind]))
    : SEARCH_TABS;

function KindTabs({
  tabs,
  tab,
  text,
  trash,
  counts,
  onChange,
}: {
  tabs: typeof SEARCH_TABS;
  tab: string | null;
  /** What the counts are for. */
  text: string;
  /** Whether the counts are of what is in the trash. */
  trash: boolean;
  counts: SearchCounts;
  onChange: (tab: string | null) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Art"
      className="flex min-w-0 [scrollbar-width:none] gap-1 overflow-x-auto max-md:-mx-4 max-md:px-4 max-md:py-1 md:-mx-1 md:px-1 md:py-1"
    >
      {[{ id: null, name: "Alles" }, ...tabs].map(({ id, name }) => {
        const count = tabCount(counts, { tab: id, text }, trash);
        return (
          <button
            key={name}
            type="button"
            aria-pressed={id === tab}
            onClick={() => onChange(id)}
            className={`min-h-target aria-pressed:bg-fg aria-pressed:text-bg hover:not-aria-pressed:bg-hover flex shrink-0 items-center gap-1.5 rounded-full px-3 whitespace-nowrap aria-pressed:font-semibold ${count.count > 0 ? "text-muted" : "text-faint"}`}
          >
            {name}{" "}
            <span className="text-xs font-normal tabular-nums">
              {countText(count)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function NothingFound({
  state,
  hasMoreBelow,
  onChange,
}: {
  state: SearchState;
  hasMoreBelow: boolean;
  onChange: (next: Partial<SearchState>) => void;
}) {
  const filtered = isFiltered(state);
  const deleted = inTrash(state);
  if (!state.text && !state.tab) {
    if (
      deleted &&
      !state.titleOnly &&
      Object.keys(state.filters).every((id) => id === STATE)
    )
      return hasMoreBelow ? (
        <EmptyState title="Keine gelöschten Inhalte">
          Gelöschte Felder stehen darunter.
        </EmptyState>
      ) : (
        <EmptyState title="Der Papierkorb ist leer">
          Was du oder andere löschen, lässt sich hier eine Zeit lang
          zurückholen.
        </EmptyState>
      );
    if (!filtered)
      return (
        <EmptyState title="Noch nichts da">
          Hier steht, was sich in deinen Projekten, Teamspaces, Bases und
          persönlichen Bereichen zuletzt geändert hat.
        </EmptyState>
      );
  }
  const trash = !deleted && state.text !== "";
  return (
    <EmptyState
      title="Nichts gefunden"
      action={
        (trash || filtered) && (
          <div className="flex flex-wrap gap-2">
            {trash && (
              <Button
                icon="trash"
                // The trash does not have every kind.
                onClick={() =>
                  onChange({
                    tab: null,
                    filters: { ...state.filters, [STATE]: [DELETED] },
                  })
                }
              >
                Auch im Papierkorb suchen
              </Button>
            )}
            {filtered && (
              <Button
                onClick={() => onChange({ filters: {}, titleOnly: false })}
              >
                Filter entfernen
              </Button>
            )}
          </div>
        )
      }
    >
      {trash
        ? "Prüfe die Schreibweise, entferne Filter oder suche auch im Papierkorb."
        : "Prüfe die Schreibweise oder entferne Filter."}
    </EmptyState>
  );
}

function headingOf(state: SearchState): ReactNode {
  if (inTrash(state))
    return "Du siehst Gelöschtes aus allen Orten, an denen du bearbeiten darfst.";
  return !state.text && !isFiltered(state) && "Zuletzt geändert";
}

/** A search over everything the account sees. What it searches for stands in the address. */
export function SearchView({
  path,
  loaded,
  groups,
  first,
  counts,
  notes,
  load,
  today,
  trashActions,
  hasMoreBelow = false,
  title,
}: {
  /** Address of the page, without query. */
  path: string;
  /** What the hits are for. */
  loaded: SearchState;
  groups: SearchGroup[];
  first: HitPage;
  counts: SearchCounts;
  notes: SearchNote[];
  /** More hits of the search with this query, null when they cannot be read. */
  load: (query: string, after: string) => Promise<HitPage | null>;
  /** YYYY-MM-DD in UTC */
  today: string;
  trashActions: TrashActions;
  /** The page shows more of the trash below, so it is not empty without a hit. */
  hasMoreBelow?: boolean;
  /** Visible head of a page that is not the search itself. */
  title?: ReactNode;
}) {
  const search = useSearchAddress(path, loaded, searchQuery);
  const { state, text, settled, change } = search;
  const label = loaded.trash ? "Im Papierkorb suchen" : "Alles durchsuchen";
  const query = searchQuery(loaded);
  const keysId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const head = useRef<HTMLDivElement>(null);
  useHeightVar(head, "--search-head");

  // Not on a touch screen, where the keyboard would hide what changed last.
  const isNew = useRef(loaded.text === "");
  useEffect(() => {
    if (isNew.current && window.matchMedia("(pointer: fine)").matches) {
      input.current!.focus({ preventScroll: true });
    }
  }, []);

  const flush = () => change({ text: text.trim() });

  /** From the field down into the hits and back. What is about to be replaced takes no focus. */
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const { altKey, ctrlKey, metaKey, shiftKey, nativeEvent } = event;
    if (altKey || ctrlKey || metaKey || shiftKey || nativeEvent.isComposing)
      return;
    const hits = [
      ...(list.current?.querySelectorAll<HTMLElement>("[data-hit]") ?? []),
    ];
    const inField = event.target === input.current;
    const at = hits.indexOf(event.target as HTMLElement);
    if (!inField && at < 0) return;
    const next = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      ...(!inField && { Home: 0, End: hits.length - 1 }),
    }[event.key];
    if (next === undefined || (inField && next < 0)) return;
    event.preventDefault();
    if (inField && !settled) return flush();
    if (next < 0) return input.current!.focus();
    const hit = hits[next];
    hit?.focus({ preventScroll: true });
    hit?.closest("li")!.scrollIntoView({ block: "nearest" });
  }

  function submit() {
    if (!settled) flush();
    // There the key only closes the keyboard, no hit is marked.
    else if (window.matchMedia(PHONE).matches) input.current!.blur();
    else openHit(list.current?.querySelector("[data-selected]"));
  }

  const found = tabCount(counts, loaded, inTrash(loaded));
  return (
    <div onKeyDown={onKeyDown} className="flex min-w-0 flex-1 flex-col">
      <div
        ref={head}
        className="border-line bg-bg md:rounded-t-content flex flex-col gap-1.5 border-b px-4 pt-2.5 pb-2.5 md:sticky md:top-(--top-bar) md:z-5 md:px-6 md:pt-4.5"
      >
        {title}
        <form
          role="search"
          action={path}
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
          className="border-control bg-bg not-in-data-pointer:focus-within:border-accent in-data-pointer:focus-within:border-muted not-in-data-pointer:focus-within:ring-accent-soft flex min-h-13 items-center gap-3 rounded-[0.8125rem] border pr-2 pl-4 not-in-data-pointer:focus-within:ring-3"
        >
          <Icon name="search" className="text-muted size-5" />
          <input
            ref={input}
            name="q"
            value={text}
            aria-label={label}
            aria-describedby={keysId}
            placeholder={label}
            autoComplete="off"
            enterKeyHint="search"
            maxLength={SEARCH_MAX_LENGTH}
            onChange={(event) => search.type(event.target.value)}
            onBlur={flush}
            className="placeholder:text-faint min-h-12 min-w-0 flex-1 bg-transparent text-lg outline-none"
          />
          <span id={keysId} hidden>
            Pfeil nach unten führt zu den Treffern, die Eingabetaste öffnet den
            ausgewählten.
          </span>
          {[...new URLSearchParams(searchQuery({ ...state, text: "" }))].map(
            ([name, value]) => (
              <input
                key={`${name}=${value}`}
                type="hidden"
                name={name}
                value={value}
              />
            ),
          )}
          {text && (
            <Button
              look="quiet"
              icon="close"
              label="Eingabe löschen"
              onClick={() => {
                search.put("");
                input.current!.focus();
              }}
            />
          )}
        </form>
        <KindTabs
          trash={inTrash(loaded)}
          tabs={tabsOf(loaded.trash)}
          tab={state.tab}
          text={loaded.text}
          counts={counts}
          onChange={(tab) => change({ tab })}
        />
        <SearchFilters groups={groups} state={state} onChange={change}>
          <SearchHelp />
        </SearchFilters>
        {notes.length > 0 && (
          <ul className="text-muted text-[0.8125rem]">
            {notes.map((note) => (
              <li key={note}>{NOTES[note]}</li>
            ))}
          </ul>
        )}
      </div>
      <p role="status" className="sr-only">
        {!search.searching &&
          (found.count === 0
            ? "Nichts gefunden"
            : found.count === 1
              ? "1 Treffer"
              : `${countText(found)} Treffer`)}
      </p>
      <div
        aria-busy={search.searching}
        className="flex flex-1 flex-col transition-opacity aria-busy:opacity-60 aria-busy:delay-300"
      >
        <SearchResults
          key={query}
          ref={list}
          first={first}
          load={(after) => load(query, after)}
          today={today}
          withWorkspace={
            (groups.find(({ id }) => id === "workspace")?.options.length ?? 0) >
            1
          }
          heading={first.items.length > 0 && headingOf(loaded)}
          empty={
            <NothingFound
              state={loaded}
              hasMoreBelow={hasMoreBelow}
              onChange={change}
            />
          }
          trashActions={trashActions}
        />
      </div>
    </div>
  );
}
