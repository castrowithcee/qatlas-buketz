"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import { flushSync } from "react-dom";
import { Button, buttonClass } from "@/app/_ui/button";
import { NO_CONDITIONS } from "@/app/_ui/conditions";
import { DeleteBaseSheet } from "@/app/_ui/delete-base";
import { useDisplay } from "@/app/_ui/display-context";
import { shownColumns } from "@/app/_ui/display-options";
import { EmptyState } from "@/app/_ui/empty-state";
import { followChanges, type Change } from "@/app/_ui/follow-changes";
import { readFieldValue } from "@/app/_ui/field-value";
import { Notice } from "@/app/_ui/form";
import { offerUndo, type UndoOffer } from "@/app/_ui/undo";
import { isItemOver } from "@/app/_ui/item-view";
import { noteName } from "@/app/_ui/picked-people";
import { baseFieldsPath, baseTablePath } from "@/lib/auth/routes";
import type { BaseEntry } from "@/lib/bases";
import { MAX_WRITTEN_ENTRIES } from "@/lib/bases/rules";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import { holdsNoValue } from "@/lib/fields/value";
import { duplicateEntryAction, findNamedAction } from "../../../entry-actions";
import { useOfferMainAction } from "../../main-action";
import type { FirstEntries } from "./data";
import { EntryBoard } from "./entry-board";
import { EntryChart } from "./entry-chart";
import { EntryLines, type EditedArea, type LinesHandle } from "./entry-lines";
import { ConversionNotes } from "./felder/conversion-notes";
import type { ReadText } from "./entry-description";
import { EntryItem } from "./entry-item";
import { useEntrySteps } from "./entry-steps";
import { countText, entryName, valueTexts, type Texts } from "./entry-text";
import {
  CalculationTooLong,
  EntryWindows,
  type LoadEntries,
} from "./entry-windows";
import { NO_ANSWER } from "./field-files";
import type { Behind, Lane } from "./lanes";
import { linesOf, pageOf, placesOn, type Section } from "./lines";
import { moveEntry } from "./move-entry";
import { NewEntry } from "./new-entry";
import { pastedNames, planCells } from "./paste";
import { presetsOf } from "./presets";
import { ReportBox, type Report } from "./report";
import {
  requestParams,
  TOO_SLOW,
  type AskedPart,
  type EntriesAnswer,
} from "./request";
import { SourceContext, type EntrySource } from "./source";
import { readTsv } from "./tsv";
import type { EntryField, TablePlace } from "./types";
import { useChosen } from "./use-chosen";
import { useEntryAddress } from "./use-entry-address";
import { ValueHost } from "./value-host";
import { WithoutAccountBar } from "./without-account-bar";
import {
  cardImageOf,
  chartDataQuery,
  dataQuery,
  onlyWithoutAccount,
  summaryQuery,
  toDisplay,
  withLanes,
} from "./view-options";
import {
  outcomeText,
  undoOf,
  writeJobs,
  type Job,
  type Problem,
} from "./write-entries";

// The same as `max-md`.
const PHONE = "(width < 48rem)";

/** Asks the route of the table, with the parameters that its address has for this. */
const loaderOf =
  (path: string, data: string, part: AskedPart | null): LoadEntries =>
  async (request, signal, query = data) => {
    const params = new URLSearchParams(query);
    for (const [name, value] of requestParams({ ...request, part })) {
      params.append(name, value);
    }
    const response = await fetch(`${path}/eintraege?${params}`, { signal });
    if (response.status === 422) {
      const { error } = (await response.json()) as { error?: string };
      if (error === TOO_SLOW) throw new CalculationTooLong();
    }
    // Signed out, the proxy leads to the sign-in page.
    if (!response.ok || response.redirected) {
      throw new Error(`Entries answered ${response.status}`);
    }
    const answer = (await response.json()) as EntriesAnswer;
    // Also of entries that are not kept, such as those chosen out of sight.
    answer.people.forEach(noteName);
    return answer;
  };

const BUSY = "Hier wird noch gespeichert. Versuche es gleich erneut.";
const NO_ENTRY: Report = {
  text: "Diesen Eintrag gibt es hier nicht, oder du hast keinen Zugriff darauf.",
  isError: true,
};

/** A new entry that is being entered, with what it gets from the place where it is added. */
type Adding = { presets: Texts; group?: Section; elsewhere: boolean };

const NONE: ReadonlySet<string> = new Set();
const NOTHING_CHOSEN = { hasSome: false, isOnly: false };

const NOWHERE = {
  id: null,
  isPage: false,
  view: "",
  close: () => {},
  openOver: () => {},
};

/** What a board says of a table without a field that its columns could stand for. */
function NoLanes({
  place: { workspaceId, baseId, tableId },
}: {
  place: TablePlace;
}) {
  const canChangeFields = useDisplay()!.columnActions !== undefined;
  return (
    <EmptyState
      title="Für ein Kanban fehlt ein Feld"
      action={
        canChangeFields && (
          <Link
            href={baseFieldsPath(workspaceId, baseId, tableId)}
            className={buttonClass()}
          >
            Zu den Feldern
          </Link>
        )
      }
    >
      Seine Spalten entstehen aus einer Einfachauswahl oder einer Person. Diese
      Tabelle hat noch kein solches Feld.
    </EmptyState>
  );
}

/**
 * The entries of a table as the open view shows them, below the bar that chooses it. A phone has a
 * line for each that opens a sheet.
 */
export function EntryTable({
  place,
  canEdit,
  canComment,
  fields,
  first,
  options,
  maxBytes,
  tableName,
  withoutAccount = NOTHING_CHOSEN,
  read = null,
  onOpenElsewhere,
}: {
  place: TablePlace;
  canEdit: boolean;
  canComment: boolean;
  fields: EntryField[];
  /** What the server rendered. */
  first: FirstEntries;
  /** What `first` was loaded with. The bar can be ahead of it. */
  options: BaseViewOptions;
  maxBytes: number;
  tableName: string;
  /** Whether there are entries that somebody added without an account, and whether only those are shown. */
  withoutAccount?: { hasSome: boolean; isOnly: boolean };
  /** The description of the entry in the address. */
  read?: ReadText | null;
  /**
   * For a table within another page, whose address is not its own: leads to an entry. Such a table takes neither
   * the main action of the page nor what is pasted beside it.
   */
  onOpenElsewhere?: (entryId: string) => void;
}) {
  const isEmbedded = onOpenElsewhere !== undefined;
  const display = useDisplay()!;
  const loaded = toDisplay({ options });
  const { isOnly } = withoutAccount;
  const data = onlyWithoutAccount(
    first.chart ? chartDataQuery(loaded) : dataQuery(loaded),
    isOnly,
  );
  // Another filter, order or grouping is another list, everything else keeps what is loaded.
  const begin = (part: AskedPart | null = null, from = first) => ({
    data,
    first,
    /** Of a chart, whose list is that of the entries behind it. */
    part,
    windows: new EntryWindows(
      from,
      loaderOf(
        baseTablePath(place.workspaceId, place.baseId, place.tableId),
        data,
        part,
      ),
    ),
  });
  const [list, setList] = useState(() => begin());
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
    !first.chart && Object.keys(summaries).length > 0
      ? onlyWithoutAccount(summaryQuery({ ...loaded, summaries }), isOnly)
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
  const {
    presentation = "table",
    imageField,
    cardSize = "medium",
  } = display.options;
  const isBoard = presentation === "board";
  const isChart = presentation === "chart";
  /** The bar is ahead: a chart comes without entries, and entries without a chart. */
  const isSwitching = isChart !== (first.chart !== undefined);
  const own = useEntryAddress();
  const address = isEmbedded ? { ...NOWHERE, open: onOpenElsewhere } : own;
  const { id } = address;
  const steps = useEntrySteps({
    id,
    windows,
    shown,
    // A board shows the entries of all groups.
    closed: isBoard ? NONE : closed,
    onStep: address.open,
  });
  /** What the server rendered, or what the entry was when it was opened. */
  const given = first.entry?.id === id ? first.entry : steps.known;
  const opened = shown.opened?.id === id ? shown.opened : null;
  /** Outlives the list, which another filter replaces. */
  const [seen, setSeen] = useState<BaseEntry | null>(null);
  const openedEntry =
    id === null || opened?.state === "lost" || opened?.state === "unknown"
      ? null
      : (opened?.entry ??
        // Until the page comes to life. The entries of the list come without their descriptions.
        (address.isPage && !shown.opened ? given : undefined) ??
        windows.find(id) ??
        given ??
        (seen?.id === id ? seen : null));
  if (seen !== openedEntry) setSeen(openedEntry);
  const lastEntry = useEffectEvent(() => openedEntry);
  useEffect(() => {
    windows.open(id, lastEntry());
  }, [windows, id]);
  function open(entry: BaseEntry, key?: string) {
    steps.begin(entry, key);
    address.open(entry.id);
  }
  function showPart(part: AskedPart | null, count: number) {
    if (part && id !== null) address.close();
    const { chart, stand } = shown;
    setList(
      begin(part, { ...first, chart, windows: [], stand: { ...stand, count } }),
    );
  }
  const [isWriting, setWriting] = useState(false);
  const writing = useRef(false);
  /** Says why there is no copy, else it is open. */
  async function duplicate(entry: BaseEntry): Promise<string | null> {
    if (writing.current) {
      return BUSY;
    }
    writing.current = true;
    setWriting(true);
    try {
      const { tableId } = place;
      const answer = await duplicateEntryAction({
        workspaceId,
        baseId,
        tableId,
        entryId: entry.id,
      }).catch(() => null);
      if (!answer) return NO_ANSWER;
      if (answer.status === "refused") return answer.message;
      // So that its place is known.
      await windows.refresh();
      latest.current.open(answer.entry);
      return null;
    } finally {
      writing.current = false;
      setWriting(false);
    }
  }
  const latest = useRef({ open, address, duplicate, windows });
  useEffect(() => {
    latest.current = { open, address, duplicate, windows };
  });
  // Always the same, so that not every row renders anew.
  const onOpen = useCallback(
    (entry: BaseEntry, key: string) => latest.current.open(entry, key),
    [],
  );
  const [deleting, setDeleting] = useState<BaseEntry[] | null>(null);
  const source = useMemo<EntrySource>(
    () => ({
      place,
      canEdit,
      canComment,
      fields,
      people,
      find: windows.find,
      ...(canEdit && {
        duplicate: (entry) => latest.current.duplicate(entry),
        remove: setDeleting,
      }),
      put(entry, isQuiet) {
        windows.put(entry);
        if (!isQuiet) void windows.refresh();
      },
      follow: (entry) => windows.follow(entry),
      open(entryId) {
        const entry = windows.find(entryId);
        if (entry) latest.current.open(entry);
        else latest.current.address.open(entryId);
      },
      reload: () => void windows.refresh(),
      maxBytes,
    }),
    [place, canEdit, canComment, fields, people, windows, maxBytes],
  );

  const toggle = (key: string) =>
    setClosed((now) => {
      const next = new Set(now);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const lines = useRef<LinesHandle>(null);

  const [adding, setAdding] = useState<Adding | null>(null);
  const isOwnOrder = options.sort.length === 0 && !options.group;
  const presetsFor = (section?: Section) =>
    presetsOf(options, fields, people, place.accountId, section?.group?.value);
  /** By an entry that is a whole page. */
  const isCovered = () => address.isPage || isItemOver("whole");
  // At once, because phones open the keyboard only while the tap is handled.
  const add = () => {
    flushSync(() =>
      setAdding({
        presets: presetsFor() ?? {},
        elsewhere: !isOwnOrder || isChart || isCovered(),
      }),
    );
  };
  useOfferMainAction(canEdit && !isEmbedded ? "Eintrag" : null, add);
  const addTo = (section: Section) => {
    const presets = canEdit && section.group ? presetsFor(section) : null;
    return presets
      ? () => setAdding({ presets, group: section, elsewhere: true })
      : undefined;
  };
  const latestAdd = useRef(addTo);
  useEffect(() => {
    latestAdd.current = addTo;
  });
  const onAddTo = useCallback(
    (section: Section) => latestAdd.current(section)?.(),
    [],
  );

  async function created(entry: BaseEntry) {
    const group = adding?.group;
    const key = group?.key;
    setAdding(null);
    if (key !== undefined && closed.has(key)) toggle(key);
    // A column of a board can have had none yet.
    const section = isChart
      ? undefined
      : (shown.sections.find((one) => one.key === (key ?? "")) ?? group);
    // Without a sorting it comes last.
    await windows.refresh(section ? [pageOf(section, section.count)] : []);
    // The first entry of all brings the lines with it.
    flushSync(() => setAdding(null));
    const at = windows.locate(entry.id, key);
    // A phone has only the sheet for its values, and so has one that is out of sight.
    if (!at || isChart || isCovered() || window.matchMedia(PHONE).matches)
      open(entry);
    else lines.current?.goTo(entry.id, at.page.section.key, at.offset);
  }

  const chosen = useChosen(windows);
  const [report, setReport] = useState<Report | null>(null);
  /** The same when there is no such entry and when the account does not see it. */
  const isUnknown =
    id !== null &&
    !openedEntry &&
    opened?.state !== "lost" &&
    (opened?.state === "unknown" || first.entry === null);
  /** Changes many values, one after the other: each builds on how the entries are by then. */
  async function change(
    plan: () => Promise<{ jobs: Job[]; problems: Problem[]; notes: string[] }>,
  ) {
    if (writing.current) return;
    writing.current = true;
    setWriting(true);
    setReport(null);
    try {
      const planned = await plan().catch(() => null);
      if (!planned) {
        setReport({
          text: "Nichts wurde geändert, weil die Einträge nicht geladen wurden. Prüfe die Verbindung und versuche es erneut.",
          isError: true,
        });
        return;
      }
      const { jobs, problems, notes } = planned;
      const outcome = await writeJobs(place, fields, jobs);
      chosen.update(outcome.changed);
      const left = [...problems, ...outcome.problems];
      const hasUndo = outcome.back.length > 0;
      if (hasUndo) {
        const { text, undo } = undoOf(place, fields, outcome);
        offerUndo({
          text,
          async undo() {
            const answer = await undo();
            // It told of what is no longer so.
            if (answer.ok) setReport(null);
            return answer;
          },
        });
      }
      // Its offer says what was done, as long as there is nothing else to say.
      if (!hasUndo || left.length + notes.length > 0) {
        setReport({
          text:
            outcome.refused !== undefined
              ? `Nichts wurde geändert. ${outcome.refused}`
              : left.length > 0
                ? `${outcomeText(outcome)} Nicht übernommen: ${left.length.toLocaleString("de-DE")}.`
                : outcomeText(outcome),
          isError: outcome.refused !== undefined,
          problems: left,
          notes,
        });
      }
      await windows.refresh();
    } finally {
      writing.current = false;
      setWriting(false);
    }
  }
  /** The last move of a card that succeeded. */
  const lastMove = useRef<UndoOffer>(null);
  /** Brings an entry to another place of a board. False when it did not, which then is said. */
  async function move(
    entry: BaseEntry,
    to: Lane,
    behind?: Behind,
  ): Promise<boolean> {
    const refuse = (text: string) => {
      setReport({ text, isError: true });
      return false;
    };
    /** The id of what is only known by its place in the column. Empty, which is refused, when it is gone. */
    async function idAt(offset: number) {
      const place = { section: to.section, offset };
      const found = await windows.collect([place]).catch(() => null);
      return found && (found[0]?.id ?? "");
    }
    if (writing.current) return refuse(BUSY);
    writing.current = true;
    setWriting(true);
    setReport(null);
    let offer: UndoOffer | null = null;
    try {
      const after = typeof behind === "number" ? await idAt(behind) : behind;
      if (typeof behind === "number" && after === null) {
        return refuse(NO_ANSWER);
      }
      const { fieldId } = options.group!;
      const name = entryName(entry, fields, people);
      const from = windows.locate(entry.id)?.page.section.key;
      const onBack = async (back: BaseEntry) => {
        const { windows } = latest.current;
        windows.put(back, from);
        await windows.refresh();
      };
      const answer = await moveEntry(
        place,
        fieldId,
        entry,
        name,
        to,
        after,
        onBack,
      );
      if ("refused" in answer) refuse(answer.refused);
      else {
        lastMove.current = offer = answer.offer;
        // It can be moved on before the board is up to date.
        windows.put(answer.entry, to.key);
      }
    } finally {
      writing.current = false;
      setWriting(false);
    }
    // Also after a refusal, which can come from what somebody else did.
    await windows.refresh();
    // Only now it stands where the message says. Another one can have been moved meanwhile.
    if (offer && offer === lastMove.current) offerUndo(offer);
    return offer !== null;
  }
  const most = MAX_WRITTEN_ENTRIES.toLocaleString("de-DE");
  function changeCells(
    { lines, cells, top, bottom, left, right }: EditedArea,
    text: string | null,
  ) {
    const pasted = text === null ? [[""]] : readTsv(text);
    // A single value goes into every marked cell.
    const isOne =
      lines.count > 0 && pasted.length === 1 && pasted[0]!.length === 1;
    const places = placesOn(
      lines,
      top,
      isOne ? bottom : lines.count - 1,
      isOne ? MAX_WRITTEN_ENTRIES + 1 : pasted.length,
    );
    const size = isOne ? places.length : pasted.length;
    if (size > MAX_WRITTEN_ENTRIES) {
      return setReport({
        text: `Nichts wurde geändert. Es gehen höchstens ${most} Zeilen auf einmal${isOne ? "" : `, in der Zwischenablage sind ${size.toLocaleString("de-DE")}`}.`,
        isError: true,
      });
    }
    void change(async () => {
      const entries = await windows.collect(places);
      const columns = cells.slice(left, isOne ? right + 1 : undefined);
      const rows = isOne
        ? entries.map(() => columns.map(() => pasted[0]![0]!))
        : pasted;
      const names = pastedNames(rows, columns);
      const found = names.length > 0 ? await findNamedAction(place, names) : [];
      if (!found) throw new Error("The names were not looked up");
      return planCells({
        rows,
        entries,
        cells: columns,
        canAdd: isOwnOrder,
        presets: presetsFor() ?? {},
        fields,
        people: [
          ...found,
          ...people.filter(({ id }) => !found.some((one) => one.id === id)),
        ],
      });
    });
  }
  const changeChosen = (field: EntryField, texts: string[]) =>
    change(async () => {
      const entered = valueTexts(
        field,
        readFieldValue(field.type, texts),
        people,
      ).join(", ");
      const jobs = [...chosen.entries.values()].map((held): Job => {
        const loaded = windows.find(held.id);
        const entry = loaded && loaded.version > held.version ? loaded : held;
        return {
          label: `„${entryName(entry, fields, people)}“`,
          entry,
          values: { [field.id]: texts },
          entered: { [field.id]: entered },
        };
      });
      return { jobs, problems: [], notes: [] };
    });

  const isList = presentation !== "table";
  const isCards = isBoard || presentation === "gallery";
  const image = cardImageOf(fields, { presentation, imageField });
  // The bar can be ahead, then the entries still come without the groups that a board needs.
  const lanes = isBoard
    ? withLanes(options, fields, presentation).group
    : undefined;
  const lacksLanes = isBoard && !lanes && !isSwitching;
  const isReady = !isSwitching && lanes?.fieldId === options.group?.fieldId;
  const laneField =
    lanes && isReady
      ? fields.find(({ id }) => id === lanes.fieldId)
      : undefined;
  const wanted = shownColumns(display.choices, display.options).join();
  // The same array as long as it holds the same, so that the rows need not render again.
  const columns = useMemo(
    () =>
      wanted.split(",").flatMap((id) => {
        const field = fields.find((one) => one.id === id);
        if (!field || field === image || field === laneField) return [];
        // A card is pressed itself.
        return isCards && holdsNoValue(field.type) ? [] : [field];
      }),
    [wanted, fields, image, laneField, isCards],
  );
  const hasConditions = options.filter.conditions.length > 0;
  const isFiltered = hasConditions || isOnly;
  const hasWithoutAccount =
    withoutAccount.hasSome ||
    isOnly ||
    // One that has just come in.
    [...shown.pages.values()].some(({ entries }) =>
      entries.some((entry) => entry.withoutAccount),
    );
  const newEntry = adding && canEdit && (
    <NewEntry
      presets={adding.presets}
      elsewhere={adding.elsewhere}
      onCreated={(entry) => void created(entry)}
      onClose={() => setAdding(null)}
    />
  );
  // An empty table has no cell that could take the rows of a spreadsheet.
  const onPaste = useEffectEvent((event: ClipboardEvent) => {
    const text = event.clipboardData?.getData("text/plain");
    const focused = document.activeElement;
    const isTaken =
      focused && focused !== document.body && !focused.matches("a, button");
    if (event.defaultPrevented || !text || isTaken) return;
    event.preventDefault();
    const lines = linesOf(shown.sections);
    const cells = isList ? fields : [fields[0]!, ...columns];
    changeCells({ lines, cells, top: 0, bottom: 0, left: 0, right: 0 }, text);
  });
  /** Of all that the view has, whatever part of a chart is open. */
  const count = shown.chart?.count ?? shown.stand.count;
  const takesRows =
    count === 0 &&
    !isFiltered &&
    canEdit &&
    isOwnOrder &&
    !adding &&
    !isEmbedded;
  useEffect(() => {
    if (!takesRows) return;
    const listen = (event: ClipboardEvent) => onPaste(event);
    document.addEventListener("paste", listen);
    return () => document.removeEventListener("paste", listen);
  }, [takesRows]);
  const nothingFits = !hasConditions ? (
    <EmptyState title="Keine Einträge ohne Konto">
      Hier stehen die Einträge, die jemand ohne Konto über eine öffentliche App
      erfasst hat. Gerade gibt es keine.
    </EmptyState>
  ) : (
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
  );
  const inline = Boolean(newEntry) && !adding?.elsewhere;
  const item = id !== null && (openedEntry || opened?.state === "lost") && (
    <EntryItem
      id={id}
      opened={
        opened
          ? { ...opened, entry: openedEntry }
          : { entry: openedEntry, state: "there" }
      }
      address={address}
      steps={steps}
      tableName={tableName}
      read={read && first.entry?.id === id ? read : null}
      hasFailed={shown.failed}
    />
  );
  const isEmpty = count === 0 && !inline;
  const entries = (
    <section
      data-wide={isEmbedded ? undefined : true}
      aria-label="Einträge"
      aria-busy={isWriting}
      className={`flex min-w-0 flex-col gap-2 aria-busy:cursor-progress ${isEmbedded ? "md:min-h-40 md:flex-1" : ""}`}
    >
      <p role="status" className="sr-only">
        {isWriting && "Wird gespeichert …"}
      </p>
      {hasWithoutAccount && !isEmbedded && (
        <WithoutAccountBar
          isOnly={isOnly}
          onDeleted={() => {
            chosen.clear();
            void windows.refresh();
          }}
        />
      )}
      {isUnknown && <ReportBox report={NO_ENTRY} onClose={address.close} />}
      {report && <ReportBox report={report} onClose={() => setReport(null)} />}
      {shown.failed && (
        <div role="status" className="flex flex-wrap items-center gap-2">
          <Notice tone="error">
            {shown.isTooSlow
              ? "Die Berechnung der Formeln dauert zu lange. Verkleinere den Filter oder vereinfache die Formel."
              : "Nicht alle Einträge wurden geladen. Was du siehst, ist möglicherweise nicht aktuell."}
          </Notice>
          <Button onClick={() => void windows.refresh()}>
            Erneut versuchen
          </Button>
        </div>
      )}
      {shown.stand.pendingEntries !== undefined && (
        <p className="text-muted text-sm">
          Formeln werden neu berechnet, noch{" "}
          {countText(shown.stand.pendingEntries)}. Filter, Sortierung, Gruppen
          und Zusammenfassungen können bis dahin abweichen.
        </p>
      )}
      <ConversionNotes fields={fields} />
      <ValueHost
        isQuiet={openedEntry !== null}
        focus={(id) => lines.current?.focus(id)}
      >
        {lacksLanes && <NoLanes place={place} />}
        {isEmpty && isFiltered && isList && !lacksLanes && nothingFits}
        {isEmpty && !isFiltered && !lacksLanes && (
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
            {takesRows &&
              " Zeilen aus einer Tabellenkalkulation kannst du hier direkt einfügen."}
          </EmptyState>
        )}
        {(isSwitching || (lanes && !isReady)) && (
          <p role="status" className="text-muted text-sm">
            {isBoard ? "Spalten werden geladen …" : "Ansicht wird geladen …"}
          </p>
        )}
        {isChart && shown.chart && (!isEmpty || list.part) && (
          <EntryChart
            chart={shown.chart}
            options={options}
            part={list.part}
            isCovered={id !== null}
            tableName={tableName}
            windows={windows}
            shown={shown}
            onOpen={open}
            onPart={showPart}
          />
        )}
        {laneField && (
          <EntryBoard
            ref={lines}
            windows={windows}
            shown={shown}
            field={laneField}
            isDescending={options.group?.descending}
            image={image}
            columns={columns}
            isOrdered={options.sort.length === 0}
            summaryOptions={summaries}
            onOpen={onOpen}
            onAdd={onAddTo}
            onMove={move}
          />
        )}
        {!isBoard &&
          !isChart &&
          !isSwitching &&
          (!isEmpty || (isFiltered && !isList)) && (
            <EntryLines
              key={presentation}
              ref={lines}
              windows={windows}
              shown={shown}
              columns={columns}
              isList={isList}
              cards={
                presentation === "gallery"
                  ? { size: cardSize, image }
                  : undefined
              }
              group={options.group}
              summaryOptions={summaries}
              closed={closed}
              onToggle={toggle}
              onOpen={onOpen}
              onAdd={addTo}
              chosen={chosen}
              onChange={changeChosen}
              onEdit={changeCells}
              onNote={(text) => setReport({ text })}
              footer={
                isEmpty
                  ? nothingFits
                  : inline
                    ? newEntry
                    : canEdit && (
                        <Button look="quiet" icon="plus" onClick={add}>
                          Eintrag
                        </Button>
                      )
              }
            />
          )}
      </ValueHost>
    </section>
  );
  return (
    <SourceContext value={source}>
      {/* Opened by its address it stands in the place of the others. */}
      {item && address.isPage ? null : entries}
      {!inline && newEntry}
      {item}
      {deleting && (
        <DeleteBaseSheet
          target={{
            kind: "entries",
            baseId,
            tableId: place.tableId,
            entries: deleting.map((held) => {
              const loaded = windows.find(held.id);
              const { id, version } =
                loaded && loaded.version > held.version ? loaded : held;
              return { id, version };
            }),
          }}
          name={entryName(deleting[0]!, fields, people)}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            chosen.clear();
            if (deleting.some((one) => one.id === id)) address.close();
            void windows.refresh();
          }}
        />
      )}
    </SourceContext>
  );
}
