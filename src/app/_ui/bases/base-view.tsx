"use client";

import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  changePageViewAction,
  createPageViewAction,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/actions";
import type { EmbeddedBase } from "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/load";
import { fetchEmbedded } from "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/request";
import { ChartControls } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/chart-controls";
import { EntryTable } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/entry-table";
import {
  entriesQuery,
  entryDisplay,
  shownDisplay,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/view-options";
import { basePath, baseTablePath, ENTRY_PARAM } from "@/lib/auth/routes";
import { Button } from "../button";
import { ConditionSheet } from "../condition-chips";
import { NO_CONDITIONS } from "../conditions";
import { DisplayContext } from "../display-context";
import { filterCount, type DisplayOptions } from "../display-options";
import { EmptyState } from "../empty-state";
import { Notice } from "../form";
import { rememberOpened } from "../history/history-link";
import { Menu, type MenuItem } from "../menu";
import { PublicBases, STAND_LABELS } from "../public-bases";
import { Sheet } from "../sheet";
import { FilterChips, ViewMenus } from "../view-menus";
import { BaseFrame, BaseName } from "./base-frame";
import { ViewChoice } from "./view-choice";

const NO_ANSWER =
  "Der Server hat nicht geantwortet. Die Anzeige gilt nur in deinem Fenster.";

/**
 * The entries of a base in a block of a page, with the parts of its own table. What is chosen in its bar is
 * kept in the view that was made for this block, by who may edit the page, and else only in this window.
 */
export function BaseView({
  workspaceId,
  pageId,
  baseId,
  viewId,
  name,
  setView,
  isPageLocked = false,
  round,
}: {
  workspaceId: string;
  pageId: string;
  baseId: string;
  viewId?: string;
  /** Until more is known. */
  name: string;
  setView?: (viewId: string) => void;
  isPageLocked?: boolean;
  /** Counts the changes after which all of it is loaded anew. */
  round: number;
}) {
  const router = useRouter();
  const [answer, setAnswer] = useState<EmbeddedBase | null>(null);
  const [problem, setProblem] = useState<"hidden" | "failed" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  /** What was chosen last, ahead of the server. */
  const [ahead, setAhead] = useState<DisplayOptions | null>(null);
  /** Something else than the view holds, for this window alone. */
  const [isOwn, setOwn] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const [isChoosing, setChoosing] = useState(false);
  const [isNesting, setNesting] = useState(false);
  const [isPublishing, setPublishing] = useState(false);

  /** The query of what is shown in place of the view, null for the view. */
  const query = useRef<string | null>(null);
  const loading = useRef<AbortController>(null);
  const load = useCallback(async () => {
    loading.current?.abort();
    const control = new AbortController();
    loading.current = control;
    try {
      const found = await fetchEmbedded(
        workspaceId,
        baseId,
        { pageId, viewId, query: query.current },
        control.signal,
      );
      if (control.signal.aborted) return;
      setAnswer(found);
      setAhead(null);
      setProblem(found ? null : "hidden");
    } catch {
      if (!control.signal.aborted) setProblem("failed");
    }
  }, [workspaceId, baseId, pageId, viewId]);
  const shownView = useRef(viewId);
  useEffect(() => {
    if (shownView.current !== viewId) {
      // What was chosen for another view, perhaps of another table.
      shownView.current = viewId;
      query.current = null;
      setOwn(false);
      setMessage(null);
    }
    void load();
    // The answer also says whether the view can be changed.
  }, [load, viewId, round, isPageLocked]);
  useEffect(() => () => loading.current?.abort(), []);

  const { base, table, view, shown } = answer ?? {};
  const tableId = table?.id;
  const accountId = answer?.accountId;
  // The same one as long as it is the same table, so that not every row renders anew.
  const place = useMemo(
    () => ({
      accountId: accountId ?? "",
      workspaceId,
      baseId,
      tableId: tableId ?? "",
    }),
    [accountId, workspaceId, baseId, tableId],
  );
  const display = useMemo(
    () => ahead ?? (shown ? shownDisplay(shown, shown.fields) : null),
    [ahead, shown],
  );
  const people =
    shown && shown.first !== "too_slow" ? shown.first.people : NOBODY;
  const choices =
    shown && display && entryDisplay(shown.fields, people, baseId, display);

  const canPlace =
    answer?.canChangeView === true && setView !== undefined && !isPageLocked;
  /** The view as the last answer or the last change left it, which the next change is based on. */
  const stored = useRef<{ id: string; version: number } | null>(null);
  const isSaving = useRef(false);
  // Before anything can be chosen: without it a choice is shown, but not kept.
  useLayoutEffect(() => {
    const now = stored.current;
    // An answer can be older than the change that was sent with it.
    if (isSaving.current) return;
    if (now && now.id === view?.id && now.version > view.version!) return;
    stored.current =
      view?.kind === "page" ? { id: view.id!, version: view.version! } : null;
  }, [view]);
  /** The query that is still to be kept. */
  const wanted = useRef<string | null>(null);
  async function save() {
    if (isSaving.current) return;
    isSaving.current = true;
    try {
      while (wanted.current !== null && stored.current && tableId) {
        const next = wanted.current;
        const { id, version } = stored.current;
        const result = await changePageViewAction({
          pageId,
          baseId,
          tableId,
          viewId: id,
          version,
          query: next,
        }).catch(() => null);
        if (result?.status !== "done") {
          wanted.current = null;
          setMessage(result?.message ?? NO_ANSWER);
          if (result?.isStale) {
            query.current = null;
            void load();
          } else setOwn(true);
          return;
        }
        stored.current = result.view;
        if (wanted.current === next) wanted.current = query.current = null;
      }
      const { id } = stored.current ?? {};
      // It came from another page with its block, which now has one of its own.
      if (id && id !== viewId) setView!(id);
    } finally {
      isSaving.current = false;
    }
  }
  function change(next: DisplayOptions) {
    const lacksLanes =
      next.presentation === "board" && choices!.lanes.length === 0;
    query.current = entriesQuery(next);
    setAhead(next);
    setMessage(null);
    if (canPlace && view?.kind === "page" && !lacksLanes) {
      setOwn(false);
      wanted.current = query.current;
      void save();
    } else setOwn(true);
    void load();
  }
  function discard() {
    query.current = null;
    setOwn(false);
    setMessage(null);
    void load();
  }
  /** Makes a view for this place of what is shown. */
  async function keep() {
    if (isBusy) return;
    setBusy(true);
    setMessage(null);
    const result = await createPageViewAction({
      pageId,
      baseId,
      tableId: tableId!,
      query: entriesQuery(display!),
    }).catch(() => null);
    setBusy(false);
    if (result?.status === "done") setView!(result.view.id);
    else setMessage(result?.message ?? NO_ANSWER);
  }

  const path = table && baseTablePath(workspaceId, baseId, table.id);
  const addressOf = (more: Partial<DisplayOptions> = {}) =>
    path && display
      ? path + entriesQuery({ ...display, ...more })
      : basePath(workspaceId, baseId);
  function go(href: string) {
    rememberOpened(href);
    router.push(href);
  }
  /** With what is shown here, so that the entries before and behind it are the same there. */
  function openEntry(entryId: string) {
    const href = addressOf();
    go(`${href}${href.includes("?") ? "&" : "?"}${ENTRY_PARAM}=${entryId}`);
  }

  if (problem === "hidden") {
    // Nothing more comes, so the page keeps no room for it.
    return (
      <p data-live-bar aria-busy={false}>
        Base: Keine Berechtigung
      </p>
    );
  }
  if (!answer || !base) {
    return (
      <BaseFrame
        name={name}
        isBusy={!problem}
        bar={<BaseName workspaceId={workspaceId} id={baseId} name={name} />}
      >
        {problem && <Failed onRetry={() => void load()} />}
      </BaseFrame>
    );
  }
  const isOfPlace = view!.kind === "page";
  const viewName = isOfPlace
    ? "Eigene Ansicht"
    : (view!.name ?? "Alle Einträge");
  const items: MenuItem[] = [
    { id: "open", label: "In Bases öffnen", icon: "database" },
    ...(canPlace
      ? [
          {
            id: "choose",
            label: "Andere Ansicht wählen",
            icon: "table" as const,
          },
          ...(isOfPlace || !table
            ? []
            : [
                {
                  id: "keep",
                  label: "Eigene Ansicht nur für diese Stelle",
                  icon: "plus" as const,
                  disabled: isBusy,
                },
              ]),
        ]
      : []),
    ...(answer.publicStand
      ? [
          {
            id: "public",
            icon: "globe" as const,
            text: "Auf der öffentlichen Seite",
            label: (
              <>
                Auf der öffentlichen Seite
                <span className="text-muted block text-[0.8125rem]">
                  {STAND_LABELS[answer.publicStand]}
                </span>
              </>
            ),
          },
        ]
      : []),
  ];
  const lacksLanes =
    display?.presentation === "board" && choices?.lanes.length === 0;
  return (
    <DisplayContext
      value={
        choices && display
          ? { choices, options: display, onChange: change }
          : null
      }
    >
      <BaseFrame
        name={base.name}
        hasMargin={answer.canEdit}
        bar={
          <>
            <BaseName
              workspaceId={workspaceId}
              id={baseId}
              name={base.name}
              symbol={base.symbol}
            />
            <span className="text-muted min-w-0 text-[0.8125rem] wrap-anywhere">
              {[
                table?.name,
                table && viewName,
                base.archived && "archiviert",
                base.protection !== "none" && "gesperrt",
                answer.publicStand &&
                  answer.publicStand !== "private" &&
                  "öffentlich",
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <span className="ml-auto flex items-center">
              {choices && display && (
                <ViewMenus
                  choices={choices}
                  options={display}
                  onChange={change}
                  onNest={() => setNesting(true)}
                />
              )}
              <Menu
                label={`Base „${base.name}“ auf dieser Seite`}
                look="quiet"
                items={items}
                onSelect={(id) => {
                  if (id === "choose") setChoosing(true);
                  else if (id === "keep") void keep();
                  else if (id === "public") setPublishing(true);
                  else {
                    go(
                      addressOf({
                        view: view!.kind === "saved" ? view!.id! : undefined,
                      }),
                    );
                  }
                }}
              />
            </span>
          </>
        }
      >
        {problem && <Failed onRetry={() => void load()} />}
        {answer.viewUnavailable && (
          <Notice>
            Diese Ansicht ist nicht verfügbar. Du siehst die normale Anzeige.
          </Notice>
        )}
        {shown && shown.missing.length > 0 && (
          <Notice>
            Beim Öffnen übergangen, weil nicht mehr verfügbar:{" "}
            {shown.missing.join(", ")}.
          </Notice>
        )}
        {message && <Notice tone="error">{message}</Notice>}
        {choices && display && filterCount(choices, display) > 0 && (
          <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto py-0.5 md:flex-wrap">
            <FilterChips
              choices={choices}
              options={display}
              onChange={change}
              onNest={() => setNesting(true)}
            />
          </div>
        )}
        {isOwn && (
          <div
            role="status"
            className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1"
          >
            <span className="text-muted min-w-0 flex-1 basis-40">
              Nur in deinem Fenster so angezeigt.
            </span>
            <Button look="quiet" onClick={discard}>
              Verwerfen
            </Button>
            {canPlace && !isOfPlace && !lacksLanes && (
              <Button disabled={isBusy} onClick={() => void keep()}>
                Als Ansicht dieser Stelle sichern
              </Button>
            )}
          </div>
        )}
        {canPlace && display && choices && <ChartControls />}
        {!shown ? (
          <EmptyState title="Noch keine Tabellen">
            Diese Base hat noch keine Tabelle. Die erste erscheint hier von
            selbst.
          </EmptyState>
        ) : shown.first === "too_slow" ? (
          <EmptyState title="Die Berechnung dauert zu lange">
            Filter, Sortierung oder Gruppen brauchen eine Formel für zu viele
            Einträge. Verkleinere den Filter oder vereinfache die Formel.
          </EmptyState>
        ) : (
          <EntryTable
            key={tableId}
            place={place}
            canEdit={answer.canEdit}
            canComment={false}
            fields={shown.fields}
            first={shown.first}
            options={shown.options}
            maxBytes={answer.maxBytes}
            tableName={table!.name}
            onOpenElsewhere={openEntry}
          />
        )}
        {isNesting && choices?.conditions && display && (
          <ConditionSheet
            fields={choices.conditions}
            filter={display.conditions ?? NO_CONDITIONS}
            onFilter={(conditions) => change({ ...display, conditions })}
            onClose={() => setNesting(false)}
          />
        )}
        {isPublishing && (
          <Sheet
            title={`„${base.name}“ auf der öffentlichen Seite`}
            onClose={() => setPublishing(false)}
          >
            <PublicBases
              pageId={pageId}
              block={{ baseId, viewId }}
              onChange={() => void load()}
            />
          </Sheet>
        )}
        {isChoosing && (
          <Sheet
            title="Andere Ansicht wählen"
            footer={null}
            onClose={() => setChoosing(false)}
          >
            <ViewChoice
              pageId={pageId}
              baseId={baseId}
              onChoose={(id) => {
                setChoosing(false);
                if (id) setView!(id);
              }}
            />
          </Sheet>
        )}
      </BaseFrame>
    </DisplayContext>
  );
}

const NOBODY: [] = [];

const Failed = ({ onRetry }: { onRetry: () => void }) => (
  <div className="flex flex-wrap items-center gap-2">
    <Notice tone="error">
      Die Base konnte nicht geladen werden. Was du siehst, ist möglicherweise
      nicht aktuell.
    </Notice>
    <Button onClick={onRetry}>Erneut versuchen</Button>
  </div>
);
