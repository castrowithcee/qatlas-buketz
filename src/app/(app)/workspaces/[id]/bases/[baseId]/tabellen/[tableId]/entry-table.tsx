"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { Button } from "@/app/_ui/button";
import { NO_CONDITIONS } from "@/app/_ui/conditions";
import { useDisplay } from "@/app/_ui/display-context";
import { EmptyState } from "@/app/_ui/empty-state";
import { followChanges, type Change } from "@/app/_ui/follow-changes";
import { Notice } from "@/app/_ui/form";
import { baseTablePath } from "@/lib/auth/routes";
import type { BaseEntry } from "@/lib/bases";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import { useOfferMainAction } from "../../main-action";
import type { FirstEntries } from "./data";
import { EntryLines, type LinesHandle } from "./entry-lines";
import { EntrySheet } from "./entry-sheet";
import type { Texts } from "./entry-text";
import { EntryWindows, type LoadEntries } from "./entry-windows";
import { pageOf, type Section } from "./lines";
import { NewEntry } from "./new-entry";
import { presetsOf } from "./presets";
import { requestParams, type EntriesAnswer } from "./request";
import { SourceContext, type EntrySource } from "./source";
import type { EntryField, TablePlace } from "./types";
import { ValueHost } from "./value-host";
import { dataQuery, summaryQuery, toDisplay } from "./view-options";

// The same as `max-md`.
const PHONE = "(width < 48rem)";

/** Asks the route of the table, with the parameters that its address has for this. */
const loaderOf =
  (path: string, data: string): LoadEntries =>
  async (request, signal, query = data) => {
    const params = new URLSearchParams(query);
    for (const [name, value] of requestParams(request)) {
      params.append(name, value);
    }
    const response = await fetch(`${path}/eintraege?${params}`, { signal });
    // Signed out, the proxy leads to the sign-in page.
    if (!response.ok || response.redirected) {
      throw new Error(`Entries answered ${response.status}`);
    }
    return (await response.json()) as EntriesAnswer;
  };

/** A new entry that is being entered, with what it gets from the place where it is added. */
type Adding = { presets: Texts; group?: string; elsewhere: boolean };

/**
 * The entries of a table as the open view shows them, below the bar that chooses it. A phone has a
 * line for each that opens a sheet.
 */
export function EntryTable({
  place,
  canEdit,
  fields,
  first,
  options,
}: {
  place: TablePlace;
  canEdit: boolean;
  fields: EntryField[];
  /** What the server rendered. */
  first: FirstEntries;
  /** What `first` was loaded with. The bar can be ahead of it. */
  options: BaseViewOptions;
}) {
  const display = useDisplay()!;
  const loaded = toDisplay({ options });
  const data = dataQuery(loaded);
  // Another filter, order or grouping is another list, everything else keeps what is loaded.
  const begin = () => ({
    data,
    first,
    windows: new EntryWindows(
      first,
      loaderOf(
        baseTablePath(place.workspaceId, place.baseId, place.tableId),
        data,
      ),
    ),
  });
  const [list, setList] = useState(begin);
  /** The keys of the closed groups. */
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  if (list.data !== data) {
    setList(begin());
    setClosed(new Set());
  }
  const { windows } = list;
  const shown = useSyncExternalStore(
    windows.subscribe,
    windows.read,
    windows.read,
  );

  useEffect(() => () => windows.stop(), [windows]);
  // The page was loaded anew, such as after a change of a field.
  const known = useRef(first);
  useEffect(() => {
    if (known.current === first) return;
    known.current = first;
    if (list.first !== first) void windows.refresh();
  }, [first, list, windows]);
  const { summaries = {} } = display.options;
  const summed =
    Object.keys(summaries).length > 0
      ? summaryQuery({ ...loaded, summaries })
      : "";
  useEffect(() => windows.setSummaries(summed), [windows, summed]);

  const { workspaceId, baseId } = place;
  useEffect(() => {
    const following = followChanges({
      workspaceId,
      // What an entry shows can come from other tables of the base.
      concerns: (change: Change) =>
        change.type === "base_entry" && change.baseId === baseId,
      refresh: () =>
        void windows.refresh().finally(() => following.refreshed()),
      // The page says it.
      onConnection: () => {},
    });
    return following.stop;
  }, [workspaceId, baseId, windows]);

  const people = useMemo(
    () => [
      ...first.people,
      ...[...shown.people.values()].filter(
        ({ id }) => !first.people.some((one) => one.id === id),
      ),
    ],
    [first.people, shown.people],
  );
  const source = useMemo<EntrySource>(
    () => ({
      place,
      canEdit,
      fields,
      people,
      find: windows.find,
      put(entry) {
        windows.put(entry);
        void windows.refresh();
      },
    }),
    [place, canEdit, fields, people, windows],
  );

  const toggle = (key: string) =>
    setClosed((now) => {
      const next = new Set(now);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const lines = useRef<LinesHandle>(null);
  const [opened, setOpened] = useState<BaseEntry | null>(null);
  useEffect(() => {
    windows.open(opened);
  }, [windows, opened]);
  const open = opened && (windows.find(opened.id) ?? opened);

  const [adding, setAdding] = useState<Adding | null>(null);
  const isOwnOrder = options.sort.length === 0 && !options.group;
  const presetsFor = (section?: Section) =>
    presetsOf(options, fields, people, place.accountId, section?.group?.value);
  // At once, because phones open the keyboard only while the tap is handled.
  const add = () =>
    flushSync(() =>
      setAdding({ presets: presetsFor() ?? {}, elsewhere: !isOwnOrder }),
    );
  useOfferMainAction(canEdit ? "Eintrag" : null, add);
  const addTo = (section: Section) => {
    const presets = canEdit && section.group ? presetsFor(section) : null;
    return presets
      ? () => setAdding({ presets, group: section.key, elsewhere: true })
      : undefined;
  };

  async function created(entry: BaseEntry) {
    const key = adding?.group;
    setAdding(null);
    if (key !== undefined && closed.has(key)) toggle(key);
    const section = shown.sections.find((one) => one.key === (key ?? ""));
    // Without a sorting it comes last.
    await windows.refresh(section ? [pageOf(section, section.count)] : []);
    // The first entry of all brings the lines with it.
    flushSync(() => setAdding(null));
    const at = windows.locate(entry.id, key);
    // A phone has only the sheet for its values, and so has one that is out of sight.
    if (!at || window.matchMedia(PHONE).matches) setOpened(entry);
    else lines.current?.goTo(entry.id, at.page.section.key, at.offset);
  }

  const isList = display.options.presentation === "list";
  const chosen = display.options.fields;
  // The same array as long as it holds the same, so that the rows need not render again.
  const columns = useMemo(
    () =>
      chosen === null
        ? fields.slice(1)
        : chosen.flatMap((id) => fields.find((field) => field.id === id) ?? []),
    [chosen, fields],
  );
  const isFiltered = options.filter.conditions.length > 0;
  const newEntry = adding && canEdit && (
    <NewEntry
      presets={adding.presets}
      elsewhere={adding.elsewhere}
      onCreated={(entry) => void created(entry)}
      onClose={() => setAdding(null)}
    />
  );
  const inline = Boolean(newEntry) && !adding?.elsewhere;
  const isEmpty = shown.stand.count === 0 && !inline;
  return (
    <SourceContext value={source}>
      <section
        data-wide
        aria-label="Einträge"
        className="flex min-w-0 flex-col gap-2"
      >
        {shown.failed && (
          <div role="status" className="flex flex-wrap items-center gap-2">
            <Notice tone="error">
              Nicht alle Einträge wurden geladen. Was du siehst, ist
              möglicherweise nicht aktuell.
            </Notice>
            <Button onClick={() => void windows.refresh()}>
              Erneut versuchen
            </Button>
          </div>
        )}
        <ValueHost
          isQuiet={open !== null}
          focus={(id) => lines.current?.focus(id)}
        >
          {isEmpty && isFiltered && (
            <EmptyState
              title="Kein Eintrag passt zum Filter"
              action={
                <Button
                  onClick={() =>
                    display.onChange({
                      ...display.options,
                      conditions: NO_CONDITIONS,
                    })
                  }
                >
                  Filter entfernen
                </Button>
              }
            >
              Ändere den Filter oder entferne ihn, um alle Einträge zu sehen.
            </EmptyState>
          )}
          {isEmpty && !isFiltered && (
            <EmptyState
              title="Noch keine Einträge"
              action={
                canEdit && (
                  <Button icon="plus" onClick={add}>
                    Eintrag anlegen
                  </Button>
                )
              }
            >
              Ein Eintrag ist eine Zeile dieser Tabelle, etwa ein Gerät oder ein
              Kunde.
            </EmptyState>
          )}
          {!isEmpty && (
            <EntryLines
              // Another list begins at its top.
              key={`${isList ? "list" : "table"} ${data}`}
              ref={lines}
              windows={windows}
              shown={shown}
              columns={columns}
              isList={isList}
              group={options.group}
              summaryOptions={summaries}
              closed={closed}
              onToggle={toggle}
              onOpen={setOpened}
              onAdd={addTo}
              footer={
                inline
                  ? newEntry
                  : canEdit && (
                      <Button look="quiet" icon="plus" onClick={add}>
                        Eintrag
                      </Button>
                    )
              }
            />
          )}
          {!inline && newEntry}
        </ValueHost>
        {open && (
          <EntrySheet
            key={open.id}
            entry={open}
            onClose={() => setOpened(null)}
          />
        )}
      </section>
    </SourceContext>
  );
}
