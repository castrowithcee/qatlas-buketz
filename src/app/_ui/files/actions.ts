"use server";

import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import { z } from "zod";
import { currentActor } from "@/app/(app)/own-workspaces";
import { entryTime } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/entry-time";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import type { Actor } from "@/lib/auth/actor";
import {
  copyFiles,
  createFileFolder,
  deleteFileFolder,
  deleteFiles,
  discardCopies,
  moveFiles,
  prepareFilesCopy,
  previewFileDeletion,
  previewFileMove,
  renameFile,
  renameFileFolder,
  restoreFiles,
  restoreFileVersion,
  type CopyFilesRefusal,
  type FileDeletionRefusal,
  type FileMovePreview,
  type MoveFilesRefusal,
  type MoveFilesRequest,
  type UsageSummary,
} from "@/lib/files";
import {
  FILE_MOVE_MAX_ITEMS,
  FILE_MOVE_MAX_TOTAL,
  FILE_NAME_MAX_LENGTH,
  FOLDER_MAX_DEPTH,
} from "@/lib/files/rules";
import { COPY_MAX_BYTES, COPY_MAX_FILES } from "@/lib/pages/rules";
import type { CopyOnly } from "@/lib/places/target";
import { COPY_ONLY, type CopyOffer } from "../copy-instead";
import { placeOf } from "./subject";
import { StorageLimitError } from "@/lib/db/storage-limit";
import { STORAGE_LIMIT_MESSAGE } from "../storage-limit-text";

const NAME = z.string().max(1_000);
const ITEM = z.object({ kind: z.enum(["file", "folder"]), id: z.guid() });
const PLACE = z.object({
  kind: z.enum(["project", "teamspace", "personal", "base"]),
  id: z.guid(),
});
const SPOT = PLACE.extend({ folderId: z.guid().nullable() });
/** The client leaves the address, which names what goes: a refresh would find nothing there. */
const leaves = z.boolean().optional();
const REQUEST = z.discriminatedUnion("intent", [
  z.object({
    intent: z.literal("rename"),
    item: ITEM,
    name: NAME,
    /** What the change is based on: the name of a file, the version of a folder. */
    base: z.union([NAME, z.int().positive()]),
  }),
  z.object({
    intent: z.literal("folder"),
    place: PLACE,
    parentId: z.guid().nullable(),
    name: NAME,
  }),
  z.object({
    intent: z.literal("remove"),
    item: ITEM,
    seen: z.string().max(100).optional(),
    leaves,
  }),
  z.object({ intent: z.literal("restore"), ids: z.array(z.guid()).max(100) }),
  z.object({
    intent: z.literal("restoreVersion"),
    id: z.guid(),
    number: z.int().positive().max(2_147_483_647),
    /** The current version. */
    version: z.int().positive(),
  }),
  z.object({
    intent: z.enum(["preview", "move"]),
    items: z.array(ITEM).max(FILE_MOVE_MAX_ITEMS),
    target: SPOT,
    seen: z.string().max(100).optional(),
    leaves,
  }),
  z.object({
    intent: z.literal("copy"),
    items: z.array(ITEM).max(FILE_MOVE_MAX_ITEMS),
    target: SPOT,
  }),
  z.object({
    intent: z.literal("back"),
    items: z.array(ITEM.extend({ from: SPOT })).max(FILE_MOVE_MAX_ITEMS),
    /** Where the move put them. */
    target: SPOT,
    leaves,
  }),
]);
export type FileRequest = z.infer<typeof REQUEST>;
type Asked<I extends FileRequest["intent"]> = Extract<
  FileRequest,
  { intent: I }
>;
export type FileItem = z.infer<typeof ITEM>;
export type FileSpot = z.infer<typeof SPOT>;
export type MovedItem = Asked<"back">["items"][number];

export type FileAnswer =
  | {
      status: "done";
      /** After a move: where each was. */
      moved?: MovedItem[];
      /** After the deletion of a folder: what a new one like it needs. */
      folder?: { place: Asked<"folder">["place"]; parentId: string | null };
      /** After a copy: how many files were left out, because the virus scan has not released them. */
      skipped?: number;
    }
  | CopyOffer
  | {
      status: "refused";
      message: string;
      /** As it is now, for another attempt to rename. */
      base?: string | number;
    }
  /** The file is in use, which has to be confirmed. */
  | {
      status: "usages";
      seen: string;
      usages: UsageSummary;
      until: string | null;
      message: string;
    }
  | (Pick<
      Extract<FileMovePreview, { status: "ok" }>,
      "files" | "folders" | "newReaders" | "losesAccess" | "usages"
    > & { status: "preview"; seen: string; message: string });

const refused = (message: string, base?: string | number): FileAnswer => ({
  status: "refused",
  message,
  ...(base !== undefined && { base }),
});
function done(more: Partial<FileAnswer> = {}, leaves = false): FileAnswer {
  if (!leaves) refresh();
  return { status: "done", ...more } as FileAnswer;
}
/** Why nothing happened, along with the current state. */
function stale(message: string): FileAnswer {
  refresh();
  return refused(message);
}

const GONE = {
  file: "Diese Datei gibt es nicht mehr, oder du siehst sie nicht.",
  folder: "Diesen Ordner gibt es nicht mehr, oder du siehst ihn nicht.",
};
const INCOMPLETE = "Die Anfrage ist unvollständig. Lade die Seite neu.";
const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const BAD_NAME = `Der Name ist leer, länger als ${FILE_NAME_MAX_LENGTH} Zeichen oder enthält einen Schrägstrich oder ein Steuerzeichen.`;
const CHANGED =
  "Seit der Vorschau hat sich etwas geändert. Prüfe sie und bestätige erneut.";
const PLACE_GONE =
  "Dort lässt sich nichts ablegen, weil es den Ort nicht mehr gibt oder dir dort das Recht fehlt.";
const ARCHIVED = "Der Ort ist archiviert und nimmt nichts auf.";
const READ_ONLY =
  "Die Base ist archiviert. Was darin liegt, lässt sich nur lesen.";
const TOO_DEEP = `Ordner lassen sich höchstens ${FOLDER_MAX_DEPTH} Ebenen tief ineinander legen.`;
const FOLDER_GONE =
  "Den Ordner, in den es sollte, gibt es dort nicht mehr. Wähle ein anderes Ziel.";

const seenOf = (shown: unknown[]) =>
  createHash("sha256").update(JSON.stringify(shown)).digest("base64url");
const usageKey = ({ items, total, hidden }: UsageSummary) => [
  items.map(({ id }) => id),
  total,
  hidden,
];

async function rename(
  actor: Actor,
  { item, name, base }: Asked<"rename">,
): Promise<FileAnswer> {
  if (typeof base !== (item.kind === "file" ? "string" : "number")) {
    return refused(INCOMPLETE);
  }
  const result =
    item.kind === "file"
      ? await renameFile(actor, item.id, { name, currentName: String(base) })
      : await renameFileFolder(actor, item.id, { name, version: Number(base) });
  switch (result.status) {
    case "renamed":
      return done();
    case "invalid":
      return refused(BAD_NAME);
    case "name_conflict":
      return refused(
        `Die Datei heißt inzwischen „${result.currentName}“. Bestätige erneut, um deinen Namen zu übernehmen.`,
        result.currentName,
      );
    case "version_conflict":
      return refused(
        "Der Ordner wurde inzwischen umbenannt oder verschoben. Bestätige erneut, um deinen Namen zu übernehmen.",
        result.currentVersion,
      );
    case "forbidden":
      return refused(FORBIDDEN);
    case "archived":
      return refused(READ_ONLY);
    default:
      return refused(GONE[item.kind]);
  }
}

async function addFolder(
  actor: Actor,
  { place, parentId, name }: Asked<"folder">,
): Promise<FileAnswer> {
  const result = await createFileFolder(actor, place, { name, parentId });
  switch (result.status) {
    case "created":
      return done();
    case "invalid":
      return refused(BAD_NAME);
    case "archived":
      return refused(ARCHIVED);
    case "unknown_parent":
      return refused(FOLDER_GONE);
    case "too_deep":
      return refused(TOO_DEEP);
    case "forbidden":
      return refused(FORBIDDEN);
    default:
      return refused(PLACE_GONE);
  }
}

function notDeleted({ status }: FileDeletionRefusal): FileAnswer {
  switch (status) {
    case "forbidden":
      return refused(FORBIDDEN);
    case "archived":
      return refused(READ_ONLY);
    case "elsewhere":
      return stale(
        "Die Datei ist gerade an einen anderen Ort gekommen. Nichts wurde gelöscht. Versuche es erneut.",
      );
    default:
      return stale(GONE.file);
  }
}

/** Deletes at once what nothing uses, else after exactly its usages were confirmed. */
async function remove(
  actor: Actor,
  { item, seen, leaves }: Asked<"remove">,
): Promise<FileAnswer> {
  if (item.kind === "folder") {
    const result = await deleteFileFolder(actor, item.id);
    switch (result.status) {
      case "deleted": {
        const { parentId } = result.folder;
        const { kind, id } = placeOf({ ...result.folder, placeName: "" });
        return done({ folder: { place: { kind, id }, parentId } }, leaves);
      }
      case "not_empty":
        return stale(
          "Der Ordner ist nicht leer. Verschiebe oder lösche zuerst, was darin liegt.",
        );
      case "forbidden":
        return refused(FORBIDDEN);
      case "archived":
        return refused(READ_ONLY);
      default:
        return stale(GONE.folder);
    }
  }
  const preview = await previewFileDeletion(actor, [item.id]);
  if (preview.status !== "ok") return notDeleted(preview);
  const { usages, restorableUntil } = preview;
  if (usages.total + usages.hidden > 0) {
    const now = seenOf(usageKey(usages));
    if (seen !== now) {
      return {
        status: "usages",
        seen: now,
        usages,
        until: restorableUntil && entryTime(restorableUntil),
        message:
          seen === undefined
            ? ""
            : "Wo die Datei verwendet wird, hat sich inzwischen geändert. Prüfe es und bestätige erneut.",
      };
    }
  }
  const result = await deleteFiles(actor, [item.id]);
  return result.status === "deleted" ? done({}, leaves) : notDeleted(result);
}

const attachedTo = ({
  tasks,
  total,
}: Extract<MoveFilesRefusal, { status: "attached" }>) =>
  [
    ...tasks.map(
      ({ title, isInTrash }) =>
        `„${title}“${isInTrash ? " (im Papierkorb)" : ""}`,
    ),
    ...(total > tasks.length ? [`${total - tasks.length} weitere`] : []),
  ].join(", ");

async function restore(actor: Actor, ids: string[]): Promise<FileAnswer> {
  const result = await restoreFiles(actor, ids);
  if (result.status === "restored") return done();
  if (result.status === "archived") return refused(READ_ONLY);
  return stale(
    result.status === "elsewhere"
      ? "Gerade hat sich der Ort geändert. Versuche es erneut."
      : "Das lässt sich nicht mehr wiederherstellen. Die Frist ist abgelaufen, es wurde bereits wiederhergestellt, oder dir fehlt das Recht.",
  );
}

function notMoved(refusal: MoveFilesRefusal): FileAnswer {
  switch (refusal.status) {
    case "not_found":
      return stale(
        "Das gibt es nicht mehr, oder du siehst es nicht. Nichts wurde verschoben.",
      );
    case "forbidden":
      return refused(FORBIDDEN);
    case "archived":
      return refused("Einer der Orte ist archiviert. Nichts wurde verschoben.");
    case "unknown_folder":
      return refused(FOLDER_GONE);
    case "cycle":
      return refused(
        "Ein Ordner kann nicht in sich selbst oder in einem seiner Unterordner liegen.",
      );
    case "too_deep":
      return refused(`${TOO_DEEP} Nichts wurde verschoben.`);
    case "too_many":
      return refused(
        `Das ist zu viel auf einmal: höchstens ${FILE_MOVE_MAX_TOTAL.toLocaleString("de-DE")} Dateien und Ordner wechseln zusammen den Ort. Verschiebe es in mehreren Schritten.`,
      );
    case "elsewhere":
      return stale(
        "Es wurde inzwischen weiter verschoben. Es bleibt, wo es ist.",
      );
    case "copy_only":
      return refused(`${COPY_ONLY} Nichts wurde verschoben.`);
    case "attached":
      return refused(
        `Nichts wurde verschoben. Dateien davon hängen an Aufgaben, die nicht am neuen Ort sind: ${attachedTo(refusal)}. Nimm die Aufgaben zuerst in das neue Projekt auf oder löse die Dateien von ihnen.`,
      );
    default:
      return refused(PLACE_GONE);
  }
}

const requestOf = (
  items: FileItem[],
  target: FileSpot,
  from?: MoveFilesRequest["from"],
): MoveFilesRequest => {
  const ids = (kind: FileItem["kind"]) =>
    items.flatMap((item) => (item.kind === kind ? [item.id] : []));
  return { files: ids("file"), folders: ids("folder"), target, from };
};

const offerCopy = ({ newReaders }: CopyOnly): FileAnswer => ({
  status: "copy",
  newReaders,
});

/**
 * Shows what a move does, and does it once exactly that is confirmed. When the same people see
 * everything afterwards, a move happens at once.
 */
async function move(
  actor: Actor,
  { intent, items, target, seen, leaves }: Asked<"move" | "preview">,
): Promise<FileAnswer> {
  const request = requestOf(items, target);
  const preview = await previewFileMove(actor, request);
  if (preview.status === "copy_only") return offerCopy(preview);
  if (preview.status !== "ok") return notMoved(preview);
  const { files, folders, newReaders, losesAccess, usages } = preview;
  const now = seenOf([
    target.id,
    files,
    folders,
    newReaders.map(({ id }) => id).sort(),
    losesAccess,
    usageKey(usages),
  ]);
  const isPlain = newReaders.length === 0 && !losesAccess;
  if (intent === "preview" || (seen === undefined ? !isPlain : seen !== now)) {
    return {
      status: "preview",
      seen: now,
      files,
      folders,
      newReaders,
      losesAccess,
      usages,
      message: seen === undefined ? "" : CHANGED,
    };
  }
  const result = await moveFiles(actor, request);
  if (result.status === "copy_only") return offerCopy(result);
  return result.status === "moved"
    ? done({ moved: result.items }, leaves)
    : notMoved(result);
}

function notCopied({ status }: CopyFilesRefusal): FileAnswer {
  switch (status) {
    case "not_found":
      return stale(
        "Das gibt es nicht mehr, oder du siehst es nicht. Nichts wurde kopiert.",
      );
    case "archived":
      return refused(ARCHIVED);
    case "unknown_folder":
      return refused(FOLDER_GONE);
    case "too_deep":
      return refused(`${TOO_DEEP} Nichts wurde kopiert.`);
    case "too_many":
    case "too_much_to_copy":
      return refused(
        `Das ist zu viel auf einmal: höchstens ${COPY_MAX_FILES} Dateien und ebenso viele Ordner mit zusammen ${COPY_MAX_BYTES / 1024 / 1024} MB. Nichts wurde kopiert. Kopiere es in mehreren Schritten.`,
      );
    case "not_released":
      return refused(
        "Der Virenscan hat das noch nicht freigegeben. Nichts wurde kopiert. Versuche es später erneut.",
      );
    case "elsewhere":
      return stale(
        "Gerade hat sich etwas geändert. Nichts wurde kopiert. Versuche es erneut.",
      );
    case "copy_failed":
      return refused(
        "Die Dateien ließen sich nicht kopieren. Nichts wurde kopiert. Versuche es erneut.",
      );
    default:
      return refused(PLACE_GONE);
  }
}

async function copy(
  actor: Actor,
  { items, target }: Asked<"copy">,
): Promise<FileAnswer> {
  const prepared = await prepareFilesCopy(actor, requestOf(items, target));
  if (prepared.status !== "prepared") return notCopied(prepared);
  try {
    const result = await copyFiles(actor, prepared);
    return result.status === "copied"
      ? done({ skipped: result.skipped })
      : notCopied(result);
  } finally {
    await discardCopies(actor, prepared.copies);
  }
}

/** Takes a move back, everything that is still where it put it. */
async function putBack(
  actor: Actor,
  { items, target, leaves }: Asked<"back">,
): Promise<FileAnswer> {
  const groups = Map.groupBy(items, ({ from }) => JSON.stringify(from));
  for (const group of groups.values()) {
    const result = await moveFiles(
      actor,
      requestOf(group, group[0]!.from, {
        placeId: target.id,
        folderId: target.folderId,
      }),
    );
    if (result.status !== "moved") {
      refresh();
      return notMoved(result);
    }
  }
  return done({}, leaves);
}

async function restoreVersion(
  actor: Actor,
  { id, number, version }: Asked<"restoreVersion">,
): Promise<FileAnswer> {
  const result = await restoreFileVersion(actor, id, number, version);
  switch (result.status) {
    case "released":
      return done();
    case "version_conflict":
      return stale(
        "Inzwischen gibt es eine neuere Version. Prüfe sie und wiederhole das Wiederherstellen.",
      );
    case "forbidden":
      return refused(FORBIDDEN);
    case "archived":
      return refused(ARCHIVED);
    case "invalid":
      return refused(
        "Diese Version ist größer, als ein Upload sein darf, und lässt sich nicht wiederherstellen.",
      );
    default:
      return stale(GONE.file);
  }
}

/** Copies and earlier versions take storage, which the workspace may refuse. */
async function storing(work: Promise<FileAnswer>): Promise<FileAnswer> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof StorageLimitError) {
      return refused(STORAGE_LIMIT_MESSAGE);
    }
    throw error;
  }
}

/** Everything the menus of files and folders do, and what their sheets show before. */
export async function fileAction(input: FileRequest): Promise<FileAnswer> {
  const actor = await currentActor();
  if (!actor) return refused(SIGNED_OUT);
  const parsed = REQUEST.safeParse(input);
  if (!parsed.success) return refused(INCOMPLETE);
  const asked = parsed.data;
  switch (asked.intent) {
    case "rename":
      return rename(actor, asked);
    case "folder":
      return addFolder(actor, asked);
    case "remove":
      return remove(actor, asked);
    case "restore":
      return restore(actor, asked.ids);
    case "copy":
      return storing(copy(actor, asked));
    case "back":
      return putBack(actor, asked);
    case "restoreVersion":
      return storing(restoreVersion(actor, asked));
    default:
      return move(actor, asked);
  }
}
