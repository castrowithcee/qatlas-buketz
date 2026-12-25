import { useMemo, useState, type ReactNode } from "react";
import type { AppEditorDraft, AppEntry, OpenAppPage } from "@/lib/apps";
import type { AppPage } from "@/lib/apps/format";
import { AppSceneProvider, type AppData } from "../apps/data";
import { gapReasons } from "../apps/gap-notes";
import { KnownEntries } from "../apps/known";
import { ListPage } from "../apps/list-page";
import { useRound } from "../apps/round";
import { Icon } from "../icons";
import { draftAppData } from "./draft-data";

/** The same value as long as the key is. */
function useKept<T>(key: string, make: () => T): T {
  const [held, setHeld] = useState(() => ({ key, value: make() }));
  if (held.key === key) return held.value;
  const next = { key, value: make() };
  setHeld(next);
  return next.value;
}

/** A page of the draft with its entries. `children` lays out its blocks, for the chosen entry on a page of kind list. */
export function EditorPage({
  workspaceId,
  appId,
  page,
  draft,
  children,
}: {
  workspaceId: string;
  appId: string;
  page: AppPage;
  draft: AppEditorDraft;
  /** Undefined on a page of kind free. */
  children: (entry: AppEntry | null | undefined) => ReactNode;
}) {
  const { id, name, kind } = page;
  const stored = draft.document.pages.find((one) => one.id === id);
  const drawn = draft.pages.find((one) => one.id === id);
  // The server knows nothing of the page yet, or another table of it.
  const isWaiting =
    page.kind === "list" &&
    !(stored?.kind === "list" && stored.tableId === page.tableId);

  // The server reads the stored draft: what a request answers depends on nothing that is not saved yet. The list and
  // the entry are loaded anew when something else is stored of them, and all that stays the same is left alone.
  const list =
    stored?.kind === "list"
      ? JSON.stringify([stored.tableId, stored.subtitleFieldId, stored.own])
      : String(stored !== undefined);
  const bound = (stored?.blocks ?? []).flatMap((block) =>
    block.type === "field" || block.type === "linked" ? block.fieldId : [],
  );
  const shown = [...new Set(bound)].sort().join();
  const base = useMemo(
    () => draftAppData(workspaceId, appId, id),
    [workspaceId, appId, id],
  );
  const entries = useKept<AppData["entries"]>(
    list,
    () =>
      (...asked) =>
        base.entries(...asked),
  );
  const entry = useKept<AppData["entry"]>(
    `${list} ${shown}`,
    () =>
      (...asked) =>
        base.entry(...asked),
  );
  const data = useMemo(
    () => ({ ...base, entries, entry }),
    [base, entries, entry],
  );
  const round = useRound();
  const [known] = useState(() => new KnownEntries());
  const { fields, timeZone, gaps } = draft;
  const scene = useMemo(
    () => ({ data, fields, timeZone, round, known }),
    [data, fields, timeZone, round, known],
  );

  const [chosen, setChosen] = useState<string | null>(null);
  const listed = useMemo<OpenAppPage>(
    () => ({
      ...{ id, name, kind, blocks: drawn?.blocks ?? [] },
      ...(drawn?.subtitleFieldId && { subtitleFieldId: drawn.subtitleFieldId }),
    }),
    [id, name, kind, drawn],
  );
  const reasons = gapReasons(
    gaps.filter(({ pageId, blockId }) => pageId === id && blockId === null),
  );
  return (
    <AppSceneProvider value={scene}>
      {reasons.map((reason) => (
        <p
          key={reason}
          className="bg-notice-soft text-notice rounded-content flex gap-2 px-3 py-2 text-sm"
        >
          <Icon name="warning" className="mt-0.5 size-4" />
          <span className="min-w-0 wrap-anywhere">{reason}</span>
        </p>
      ))}
      {isWaiting ? (
        <>
          <p className="text-muted text-sm">
            Zeigt ihre Einträge, sobald gespeichert ist.
          </p>
          {children(null)}
        </>
      ) : kind === "list" ? (
        <ListPage
          page={listed}
          choice={{
            id: chosen,
            open: setChosen,
            close: () => setChosen(null),
          }}
          renderBlocks={children}
        />
      ) : (
        children(undefined)
      )}
    </AppSceneProvider>
  );
}
