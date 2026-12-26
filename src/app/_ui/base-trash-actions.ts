"use server";

import { BASE_PROTECTED } from "./base-locked";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { entryTime } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/entry-time";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import {
  deleteBaseEntries,
  deleteBaseField,
  deleteBaseTable,
  listBaseFields,
  MAX_WRITTEN_ENTRIES,
  previewBaseEntriesDeletion,
  previewBaseFieldDeletion,
  previewBaseTableDeletion,
  restoreBaseEntries,
  restoreBaseField,
  restoreBaseTable,
  type BaseDeletionPreview,
} from "@/lib/bases";
import { restoreNotes, type BaseTarget } from "./base-trash-text";

export type BaseRefusal = {
  status: "refused";
  message: string;
  /** It is not there any more. */
  gone?: true;
  /** What another attempt on the table or field has to be based on. */
  version?: number;
};

const version = z.int().positive();
const place = { baseId: z.guid(), tableId: z.guid() };
const targetSchema = z.discriminatedUnion("kind", [
  z.object({ ...place, kind: z.literal("table"), version }),
  z.object({
    ...place,
    kind: z.literal("field"),
    fieldId: z.guid(),
    version,
  }),
  z.object({
    ...place,
    kind: z.literal("entries"),
    entries: z
      .array(z.object({ id: z.guid(), version }))
      .min(1)
      .max(MAX_WRITTEN_ENTRIES),
  }),
]);

const SIGNED_OUT = "Du bist nicht mehr angemeldet. Lade die Seite neu.";
const INVALID = "Diese Anfrage ist ungültig. Lade die Seite neu.";
const REFUSALS: Record<string, string> = {
  not_found:
    "Das gibt es hier nicht mehr. Jemand hat es inzwischen gelöscht oder wiederhergestellt, oder dir fehlt der Zugriff.",
  no_entry: "Diese Einträge gibt es hier nicht mehr.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  manage:
    "Tabellen und Felder löscht und holt nur zurück, wer die Base verwaltet.",
  archived: "Die Base ist archiviert.",
  ...BASE_PROTECTED,
  name_field:
    "Dieses Feld benennt die Einträge. Stelle zuerst ein anderes nach vorn.",
  other_forbidden:
    "Die Verknüpfung hat ein Gegenfeld in einer Base, die du nicht verwaltest.",
  other_archived:
    "Die Verknüpfung hat ein Gegenfeld in einer archivierten Base.",
  version_conflict:
    "Es wurde inzwischen geändert. Prüfe die Angaben und versuche es erneut.",
};

function refusal(
  status: string,
  kind: BaseTarget["kind"],
  current?: number,
): BaseRefusal {
  return {
    status: "refused",
    message:
      REFUSALS[
        status === "forbidden" && kind !== "entries" ? "manage" : status
      ] ?? INVALID,
    ...((status === "not_found" || status === "no_entry") && { gone: true }),
    ...(current !== undefined && { version: current }),
  };
}

/** The signed-in account and the checked target, or why there is neither. */
async function begin(input: BaseTarget) {
  const actor = await getSessionActor(await headers());
  const target = targetSchema.safeParse(input);
  if (!actor || !target.success) {
    const refused: BaseRefusal = {
      status: "refused",
      message: actor ? INVALID : SIGNED_OUT,
    };
    return { refused };
  }
  return { actor, target: target.data };
}

/**
 * Whether a field of the table links into a base that the account does not see. However many links lead
 * into one in a personal area, they count as one.
 */
async function linksToHidden(actor: Actor, baseId: string, tableId: string) {
  const fields = await listBaseFields(actor, baseId, tableId, {
    limit: 500,
    after: null,
  });
  return !!fields?.items.some(
    ({ link }) => link?.kind === "entry" && link.target === null,
  );
}

export async function previewBaseDeletionAction(input: BaseTarget): Promise<
  | {
      status: "ok";
      preview: BaseDeletionPreview;
      until: string | null;
      /** Its numbers of links, and of entries with one, may be higher in truth. */
      isLeast: boolean;
    }
  | BaseRefusal
> {
  const { actor, target, refused } = await begin(input);
  if (refused) return refused;
  const { baseId, tableId } = target;
  const result =
    target.kind === "table"
      ? await previewBaseTableDeletion(actor, baseId, tableId)
      : target.kind === "field"
        ? await previewBaseFieldDeletion(actor, baseId, tableId, target.fieldId)
        : await previewBaseEntriesDeletion(
            actor,
            baseId,
            tableId,
            target.entries.map(({ id }) => id),
          );
  if (result.status !== "ok") return refusal(result.status, target.kind);
  return {
    status: "ok",
    preview: result,
    until: result.restorableUntil && entryTime(result.restorableUntil),
    isLeast:
      result.linkCount > 0 && (await linksToHidden(actor, baseId, tableId)),
  };
}

export type BaseDeleted = {
  status: "deleted";
  /** What takes it back, with the versions that it has now. */
  back: BaseTarget;
  /** Entries that stay, because they were changed or are gone. */
  kept: number;
};

export async function deleteBaseAction(
  input: BaseTarget,
  /** The page of what goes is left, so it is not read again. */
  leaves = false,
): Promise<BaseDeleted | BaseRefusal> {
  const { actor, target, refused } = await begin(input);
  if (refused) return refused;
  const { kind, baseId, tableId } = target;
  if (target.kind === "entries") {
    const result = await deleteBaseEntries(
      actor,
      baseId,
      tableId,
      target.entries,
    );
    if (result.status !== "written") return refusal(result.status, kind);
    const entries = result.results.flatMap((one) =>
      one.status === "deleted" ? [{ id: one.id, version: one.version }] : [],
    );
    if (entries.length === 0) {
      return refusal(result.results[0]!.status, kind);
    }
    return {
      status: "deleted",
      back: { ...target, entries },
      kept: result.results.length - entries.length,
    };
  }
  let result;
  if (target.kind === "table") {
    result = await deleteBaseTable(actor, baseId, tableId, target.version);
  } else {
    result = await deleteBaseField(
      actor,
      baseId,
      tableId,
      target.fieldId,
      target.version,
    );
  }
  if (result.status !== "deleted") {
    if (result.status !== "version_conflict") {
      return refusal(result.status, kind);
    }
    refresh();
    return refusal(result.status, kind, result.currentVersion);
  }
  if (!leaves) refresh();
  const now = "table" in result ? result.table : result.field;
  return {
    status: "deleted",
    back: { ...target, version: now.version },
    kept: 0,
  };
}

export async function restoreBaseAction(
  input: BaseTarget,
): Promise<
  { status: "restored"; version: number; notes: string[] } | BaseRefusal
> {
  const { actor, target, refused } = await begin(input);
  if (refused) return refused;
  const { kind, baseId, tableId } = target;
  if (target.kind === "entries") {
    const result = await restoreBaseEntries(
      actor,
      baseId,
      tableId,
      target.entries,
    );
    if (result.status !== "written") return refusal(result.status, kind);
    const restored = result.results.filter((one) => one.status === "restored");
    if (restored.length === 0) {
      const first = result.results[0]!;
      return refusal(
        first.status,
        kind,
        "currentVersion" in first ? first.currentVersion : undefined,
      );
    }
    const notes = restoreNotes({
      takenLinks: restored.flatMap((one) => one.takenLinks),
      hiddenTakenLinks: restored.reduce(
        (n, one) => n + one.hiddenTakenLinks,
        0,
      ),
      waitingLinks: restored.reduce((n, one) => n + one.waitingLinks, 0),
      lostLinks: restored.reduce((n, one) => n + one.lostLinks, 0),
    });
    const left = result.results.length - restored.length;
    if (left > 0) {
      notes.unshift(
        `${left.toLocaleString("de-DE")} ${left === 1 ? "Eintrag blieb" : "Einträge blieben"} im Papierkorb.`,
      );
    }
    return { status: "restored", version: restored[0]!.version, notes };
  }
  const result =
    target.kind === "table"
      ? await restoreBaseTable(actor, baseId, tableId, target.version)
      : await restoreBaseField(
          actor,
          baseId,
          tableId,
          target.fieldId,
          target.version,
        );
  if (result.status !== "restored") {
    refresh();
    return refusal(
      result.status,
      kind,
      result.status === "version_conflict" ? result.currentVersion : undefined,
    );
  }
  refresh();
  const now = "table" in result ? result.table : result.field;
  return {
    status: "restored",
    version: now.version,
    notes: restoreNotes(result),
  };
}
