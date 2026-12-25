"use server";

import { BASE_PROTECTED } from "@/app/_ui/base-locked";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { HISTORY_PAGE } from "@/app/_ui/history/items";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  getBaseHistoryChange,
  getBaseUndo,
  listBaseEntryHistory,
  listBaseHistory,
  listBaseHistoryChanges,
  previewBaseUndo,
  undoBaseHistory,
  type BaseEntryRef,
  type BaseHistoryChange,
  type BaseUndo,
  type BaseUndoPreview,
  type BaseUndoTarget,
} from "@/lib/bases";
import { askedFilter, toHistoryFilter, type AskedFilter } from "./filter";
import { CHANGES_PAGE } from "./pages";

async function sessionActor() {
  const actor = await getSessionActor(await headers());
  if (!actor) redirect(SIGN_IN_PATH);
  return actor;
}

export async function olderLinesAction(
  baseId: string,
  filter: AskedFilter,
  after: string,
) {
  const result = await listBaseHistory(await sessionActor(), baseId, {
    ...toHistoryFilter(askedFilter(filter)),
    limit: HISTORY_PAGE,
    after,
  });
  return result.status === "ok"
    ? { items: result.items, next: result.next }
    : null;
}

export async function lineChangesAction(
  baseId: string,
  lineId: string,
  after: string | null,
) {
  const result = await listBaseHistoryChanges(
    await sessionActor(),
    baseId,
    lineId,
    { limit: CHANGES_PAGE, after },
  );
  return result.status === "ok"
    ? { items: result.items, next: result.next }
    : null;
}

export async function wholeChangeAction(
  baseId: string,
  operationId: string,
  entryId: string,
): Promise<BaseHistoryChange | null> {
  const result = await getBaseHistoryChange(
    await sessionActor(),
    baseId,
    operationId,
    entryId,
  );
  return result.status === "ok" ? result.change : null;
}

export async function olderEntryHistoryAction(
  entry: BaseEntryRef,
  after: string,
) {
  const result = await listBaseEntryHistory(await sessionActor(), entry, {
    limit: CHANGES_PAGE,
    after,
  });
  return result.status === "ok"
    ? { items: result.items, next: result.next }
    : null;
}

const REFUSED: Record<string, string> = {
  not_found: "Diese Base gibt es nicht mehr.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  archived: "Die Base ist archiviert.",
  ...BASE_PROTECTED,
  no_line: "Diesen Vorgang gibt es nicht mehr.",
  conversion: "Eine Umwandlung lässt sich nicht zurücknehmen.",
  invalid_state: "Die Vorschau ist veraltet. Öffne sie neu.",
};
const refused = (status: string) =>
  REFUSED[status] ?? "Das Zurücknehmen ist gerade nicht möglich.";

export async function previewUndoAction(
  baseId: string,
  target: BaseUndoTarget,
): Promise<{ preview: BaseUndoPreview } | { error: string }> {
  const result = await previewBaseUndo(await sessionActor(), baseId, target);
  return result.status === "ok"
    ? { preview: result.preview }
    : { error: refused(result.status) };
}

export async function undoAction(
  baseId: string,
  target: BaseUndoTarget,
  state: string,
): Promise<{ undo: BaseUndo } | { error: string }> {
  const result = await undoBaseHistory(await sessionActor(), baseId, {
    ...target,
    state,
  });
  if (result.status !== "ok") return { error: refused(result.status) };
  refresh();
  return { undo: result.undo };
}

/** Refreshes the page once the undo is over. */
export async function undoStandAction(
  baseId: string,
  undoId: string,
): Promise<BaseUndo | null> {
  const result = await getBaseUndo(await sessionActor(), baseId, undoId);
  const undo = result.status === "ok" ? result.undo : null;
  if (undo && undo.status !== "running") refresh();
  return undo;
}
