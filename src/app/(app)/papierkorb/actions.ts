"use server";

import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import { z } from "zod";
import type {
  Restoration,
  RestorePreview,
  RestoreRefusal,
} from "@/app/_ui/search/restore";
import {
  deleteBaseAction,
  restoreBaseAction,
} from "@/app/_ui/base-trash-actions";
import type { BaseTarget } from "@/app/_ui/base-trash-text";
import { COPY_ONLY } from "@/app/_ui/copy-instead";
import { seenShares } from "@/app/_ui/ending-shares";
import { seenPublic } from "@/app/_ui/public-change-note";
import { seenFiles, shownFiles } from "@/app/_ui/moving-files";
import { PAGES_RESTRICTED, PAGES_STAY } from "@/app/_ui/page-locked";
import type { HitPage } from "@/app/_ui/search/search-results";
import type { Actor } from "@/lib/auth/actor";
import {
  deleteBoard,
  previewBoardRestoration,
  restoreBoard,
} from "@/lib/boards";
import { deleteFiles, previewFileRestoration, restoreFiles } from "@/lib/files";
import {
  deletePage,
  previewPageRestoration,
  publicReturnOf,
  restorePage,
  type PagePlace,
} from "@/lib/pages";
import { ConversionError } from "@/lib/pages/collab";
import { deletePlace, restorePlace } from "@/lib/places";
import { listRestoreTargets, type RestoreTarget } from "@/lib/search";
import { deleteTask, previewTaskRestoration, restoreTask } from "@/lib/tasks";
import { currentActor } from "../own-workspaces";
import { loadHits } from "../suche/data";
import { StorageLimitError } from "@/lib/db/storage-limit";
import { STORAGE_LIMIT_MESSAGE } from "@/app/_ui/storage-limit-text";

const restorationSchema = z.object({
  kind: z.enum(["task", "page", "board", "file"]),
  id: z.guid(),
  workspaceId: z.guid(),
  version: z.int().positive(),
  targetId: z.guid().optional(),
  seen: z.string().max(10_000).optional(),
  copyLeft: z.boolean().optional(),
});

type Input = z.infer<typeof restorationSchema>;

/** A place only comes back as itself. */
const placeRestorationSchema = restorationSchema
  .pick({ id: true, version: true })
  .extend({
    kind: z.enum(["project", "teamspace", "base"]),
    targetId: z.undefined().optional(),
  });

const refused = (
  message: string,
  more?: Pick<RestoreRefusal, "gone" | "version">,
): RestoreRefusal => ({ status: "refused", message, ...more });

const INVALID = "Diese Anfrage ist ungültig. Lade die Seite neu.";
const SIGNED_OUT = "Du bist nicht mehr angemeldet. Lade die Seite neu.";
const GONE =
  "Nichts wurde wiederhergestellt. Es liegt nicht mehr in deinem Papierkorb: Jemand hat es inzwischen wiederhergestellt oder endgültig gelöscht, oder du darfst dort nicht mehr bearbeiten.";
const BUSY =
  "Das geht gerade nicht, weil zu viel zu tun ist. Nichts wurde wiederhergestellt. Versuche es gleich noch einmal.";
const NO_TARGET =
  "Nichts wurde wiederhergestellt. Dorthin geht es nicht mehr, weil es den Ort nicht mehr gibt oder dir dort das Recht fehlt. Wähle einen anderen Ort.";

const baseRestorationSchema = z.object({
  kind: z.enum(["base_table", "base_field", "base_entry"]),
  id: z.guid(),
  version: z.int().positive(),
  within: z.object({ baseId: z.guid(), tableId: z.guid().optional() }),
});

/** The hit as the operations of its base take it. */
function baseTargetOf({
  kind,
  id,
  version,
  within: { baseId, tableId },
}: z.infer<typeof baseRestorationSchema>): BaseTarget {
  if (kind === "base_table") {
    return { kind: "table", baseId, tableId: id, version };
  }
  return kind === "base_field"
    ? { kind: "field", baseId, tableId: tableId!, fieldId: id, version }
    : {
        kind: "entries",
        baseId,
        tableId: tableId!,
        entries: [{ id, version }],
      };
}

type Refused = Exclude<
  | Awaited<ReturnType<typeof restorePage>>
  | Awaited<ReturnType<typeof restorePlace>>
  | Awaited<ReturnType<typeof restoreTask>>
  | Awaited<ReturnType<typeof previewTaskRestoration>>
  | Awaited<ReturnType<typeof previewPageRestoration>>
  | Awaited<ReturnType<typeof restoreBoard>>
  | Awaited<ReturnType<typeof previewBoardRestoration>>
  | Awaited<ReturnType<typeof restoreFiles>>
  | Awaited<ReturnType<typeof previewFileRestoration>>,
  { status: "restored" | "ok" }
>;

function refusalOf(refusal: Refused): RestoreRefusal {
  switch (refusal.status) {
    case "not_found":
      refresh();
      return refused(GONE, { gone: true });
    case "version_conflict":
      refresh();
      return refused(
        "Es wurde inzwischen geändert. Nichts wurde wiederhergestellt. Versuche es erneut.",
        { version: refusal.currentVersion },
      );
    case "archived":
      return refused(
        "Der Ort ist inzwischen archiviert. Nichts wurde wiederhergestellt.",
      );
    case "restricted":
      return refused(PAGES_RESTRICTED);
    case "managers_only":
      return refused(PAGES_STAY);
    case "copy_only":
      return refused(
        `${COPY_ONLY} Nichts wurde wiederhergestellt. Stelle es am bisherigen Ort wieder her und kopiere es von dort.`,
      );
    case "too_many_pages":
    case "too_many_subtasks":
      return refused(
        "Mit allem darunter ist es zu viel auf einmal. Nichts wurde wiederhergestellt.",
      );
    case "too_much_to_copy":
      return refused(
        "Es sind zu viele oder zu große Dateien, um sie auf einmal zu kopieren. Nichts wurde wiederhergestellt.",
      );
    case "pages_unchangeable":
      return refused(
        "Eine der Seiten lässt sich nicht so ändern, dass sie Kopien zeigt. Nichts wurde wiederhergestellt.",
      );
    case "pages_locked":
      return refused(
        "Eine der Seiten ist gesperrt und kann deshalb keine Kopien zeigen. Nichts wurde wiederhergestellt.",
      );
    case "copy_failed":
      return refused(
        "Die Dateien ließen sich nicht kopieren. Nichts wurde wiederhergestellt. Versuche es erneut.",
      );
    case "subtasks_forbidden":
      return refused(
        "Für einzelne Unteraufgaben fehlt dir das Recht. Nichts wurde wiederhergestellt.",
      );
    case "former_projects_forbidden": {
      const named = refusal.projects.map(({ name }) => `„${name}“`);
      if (refusal.hidden > 0) {
        named.push(`${refusal.hidden} weitere, die du nicht siehst`);
      }
      return refused(
        `Dafür müsste die Aufgabe Projekte verlassen, in denen du das nicht darfst: ${named.join(", ")}. Nichts wurde wiederhergestellt.`,
      );
    }
    case "elsewhere":
      return refused(
        "Es ist gerade an einen anderen Ort gekommen. Nichts wurde wiederhergestellt. Versuche es erneut.",
      );
    case "attached": {
      const named = refusal.tasks.slice(0, 3).map(({ title }) => `„${title}“`);
      if (refusal.total > named.length) {
        named.push(`${refusal.total - named.length} weitere`);
      }
      return refused(
        `Die Datei hängt an Aufgaben, die nicht am gewählten Ort sind: ${named.join(", ")}. Nichts wurde wiederhergestellt. Stelle sie am bisherigen Ort wieder her oder nimm die Aufgaben zuerst in das gewählte Projekt auf.`,
      );
    }
    default:
      return refused(NO_TARGET);
  }
}

/** The target among the places that the account may edit in; it decides the kind of the place. */
async function targetOf(actor: Actor, { kind, workspaceId, targetId }: Input) {
  const targets = await listRestoreTargets(actor, workspaceId);
  return targets.find(
    (target) =>
      target.id === targetId &&
      (kind === "file" ||
        target.kind === "project" ||
        (kind !== "task" && target.kind !== "base")),
  );
}

const contentPlace = ({ kind, id }: RestoreTarget): PagePlace => {
  if (kind === "base") throw new Error("A base takes only files");
  return { kind, id };
};

/** What needs the content of pages, for which there may be no time. */
async function reading<T>(work: Promise<T>): Promise<T | RestoreRefusal> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof ConversionError) return refused(BUSY);
    if (error instanceof StorageLimitError) {
      return refused(STORAGE_LIMIT_MESSAGE);
    }
    throw error;
  }
}

async function previewOf(
  actor: Actor,
  input: Input,
): Promise<RestorePreview | RestoreRefusal> {
  const target = await targetOf(actor, input);
  if (!target) return refused(NO_TARGET);
  let below, newReaders, losingReaders, releasesAssignee, files, losesAccess;
  let endingShares, newHistoryReaders, publicChange, unselectableFields;
  if (input.kind === "task") {
    const result = await previewTaskRestoration(actor, input.id, target.id);
    if (result.status !== "ok") return refusalOf(result);
    ({ subtasks: below, newReaders, releasesAssignee } = result);
  } else if (input.kind === "file") {
    const result = await previewFileRestoration(actor, [input.id], target);
    if (result.status !== "ok") return refusalOf(result);
    ({ newReaders, losesAccess } = result);
    below = 0;
    releasesAssignee = false;
  } else if (input.kind === "board") {
    const result = await previewBoardRestoration(
      actor,
      input.id,
      contentPlace(target),
    );
    if (result.status !== "ok") return refusalOf(result);
    ({ newReaders, losingReaders } = result);
    files = shownFiles(result.files);
    below = 0;
    releasesAssignee = false;
  } else {
    const result = await previewPageRestoration(
      actor,
      input.id,
      contentPlace(target),
    );
    if (result.status !== "ok") return refusalOf(result);
    below = result.pages - 1;
    newReaders = result.newReaders;
    losingReaders = result.losingReaders;
    releasesAssignee = false;
    files = shownFiles(result.files);
    ({ endingShares, newHistoryReaders, publicChange, unselectableFields } =
      result);
  }
  const readers = newReaders.map(({ id }) => id).sort();
  const shown = JSON.stringify([
    target.id,
    below,
    readers,
    losingReaders?.map(({ id }) => id).sort(),
    releasesAssignee,
    newHistoryReaders?.map(({ id }) => id).sort(),
    files && seenFiles(files),
    endingShares && seenShares(endingShares),
    publicChange && seenPublic(publicChange),
    losesAccess,
    unselectableFields?.map(({ id }) => id),
  ]);
  return {
    status: "preview",
    // Hashed: with many readers the list would pass the limit of the input.
    seen: createHash("sha256").update(shown).digest("base64url"),
    below,
    newReaders,
    losingReaders,
    releasesAssignee,
    files,
    endingShares,
    publicChange,
    newHistoryReaders,
    unselectableFields,
    losesAccess,
  };
}

export async function previewRestoreAction(
  input: Restoration,
): Promise<RestorePreview | RestoreRefusal> {
  const actor = await currentActor();
  if (!actor) return refused(SIGNED_OUT);
  const parsed = restorationSchema.safeParse(input);
  if (!parsed.success || !parsed.data.targetId) return refused(INVALID);
  return reading(previewOf(actor, parsed.data));
}

export async function restoreAction(
  input: Restoration,
): Promise<
  | { status: "restored"; version: number; notes?: string[] }
  | RestorePreview
  | RestoreRefusal
> {
  const actor = await currentActor();
  if (!actor) return refused(SIGNED_OUT);
  const inBase = baseRestorationSchema.safeParse(input);
  if (inBase.success) {
    return restoreBaseAction(baseTargetOf(inBase.data));
  }
  const place = placeRestorationSchema.safeParse(input);
  if (place.success) {
    const { kind, id, version } = place.data;
    const result = await restorePlace(kind, actor, id, version);
    if (result.status !== "restored") return refusalOf(result);
    refresh();
    return { status: "restored", version: result.place.version };
  }
  const parsed = restorationSchema.safeParse(input);
  if (!parsed.success) return refused(INVALID);
  const { kind, id, version, targetId, seen, copyLeft } = parsed.data;
  if (targetId) {
    const preview = await reading(previewOf(actor, parsed.data));
    if (preview.status !== "preview") return preview;
    if (preview.seen !== seen) {
      return {
        ...preview,
        message:
          "Seit der Vorschau hat sich etwas geändert. Prüfe sie und bestätige erneut.",
      };
    }
  } else if (kind === "page") {
    // Back where it was needs no preview, unless everybody could read it there.
    const place = await publicReturnOf(actor, id);
    if (place) {
      return reading(previewOf(actor, { ...parsed.data, targetId: place }));
    }
  }
  let result;
  let restored = version;
  if (kind === "task") {
    result = await restoreTask(actor, id, version, targetId);
    if (result.status === "restored") restored = result.task.version;
  } else {
    const target = targetId ? await targetOf(actor, parsed.data) : undefined;
    if (targetId && !target) return refused(NO_TARGET);
    // The version of a file only counts its contents, which do not change in the trash.
    result =
      kind === "file"
        ? await restoreFiles(actor, [id], target)
        : await reading<
            Awaited<ReturnType<typeof restorePage | typeof restoreBoard>>
          >(
            (kind === "board" ? restoreBoard : restorePage)(
              actor,
              id,
              version,
              target && contentPlace(target),
              { copyLeft },
            ),
          );
    if (result.status === "refused") return result;
    if ("page" in result) restored = result.page.version;
    if ("board" in result) restored = result.board.version;
  }
  if (result.status !== "restored") return refusalOf(result);
  refresh();
  return { status: "restored", version: restored };
}

/** Deletes again what was just restored, unless it was changed since. */
export async function takeBackRestoreAction(
  input: Pick<Restoration, "kind" | "id" | "version" | "within">,
): Promise<{ ok: boolean; message: string }> {
  const actor = await currentActor();
  if (!actor) return { ok: false, message: SIGNED_OUT };
  const inBase = baseRestorationSchema.safeParse(input);
  if (inBase.success) {
    const answer = await deleteBaseAction(baseTargetOf(inBase.data));
    return answer.status === "deleted"
      ? { ok: true, message: "Es liegt wieder im Papierkorb." }
      : { ok: false, message: answer.message };
  }
  const place = placeRestorationSchema.safeParse(input);
  const parsed = restorationSchema
    .pick({ kind: true, id: true, version: true })
    .safeParse(input);
  let status;
  if (place.success) {
    const { kind, id, version } = place.data;
    ({ status } = await deletePlace(kind, actor, id, version));
  } else if (parsed.success) {
    const { kind, id, version } = parsed.data;
    ({ status } =
      kind === "task"
        ? await deleteTask(actor, id, version)
        : kind === "page"
          ? await deletePage(actor, id, version)
          : kind === "board"
            ? await deleteBoard(actor, id, version)
            : await deleteFiles(actor, [id]));
  } else return { ok: false, message: INVALID };
  refresh();
  if (status === "deleted") {
    return { ok: true, message: "Es liegt wieder im Papierkorb." };
  }
  return {
    ok: false,
    message:
      status === "version_conflict"
        ? "Es wurde inzwischen geändert und bleibt deshalb wiederhergestellt."
        : "Das lässt sich nicht mehr zurücknehmen. Es bleibt wiederhergestellt.",
  };
}

/** The places into which something of this workspace can be restored. */
export async function restoreTargetsAction(
  workspaceId: string,
): Promise<RestoreTarget[] | null> {
  const actor = await currentActor();
  const id = z.guid().safeParse(workspaceId);
  if (!actor || !id.success) return null;
  return listRestoreTargets(actor, id.data);
}

/** More hits of the trash with this query; null when they cannot be read. */
export async function moreTrashAction(
  query: string,
  after: string,
): Promise<HitPage | null> {
  const actor = await currentActor();
  if (!actor) return null;
  const { first } = await loadHits(
    actor,
    new URLSearchParams(String(query)),
    String(after),
    true,
  );
  return first;
}
