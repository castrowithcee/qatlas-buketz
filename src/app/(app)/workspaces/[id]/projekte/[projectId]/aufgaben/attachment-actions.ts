"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import {
  fileCursorSchema,
  fileUsageCursorSchema,
} from "@/lib/api/endpoints/dateien";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import {
  attachFile,
  detachFile,
  listFilesPage,
  listFileUsages,
  type FileCursor,
  type FileUsage,
  type FileUsageCursor,
} from "@/lib/files";
import { SHOWS_BOARDS } from "@/app/_ui/shows-boards";
import {
  baseTablePath,
  boardPath,
  pagePath,
  taskPath,
} from "@/lib/auth/routes";
import { createPage, prepareFilePage, type FilePageRefusal } from "@/lib/pages";
import { ConversionError } from "@/lib/pages/collab";
import type { NoteCode } from "@/lib/pages/format/read-context";
import type { PageSymbol } from "@/lib/symbols/rules";
import type { CommentTarget } from "./comment-actions";
import { loadTaskForm } from "./data";

export type AttachmentAnswer =
  { status: "done" } | { status: "refused"; message: string };

const SIGNED_OUT = "Du bist nicht mehr angemeldet. Melde dich erneut an.";
const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const GONE = "Die Aufgabe gibt es hier nicht mehr.";

const refused = (message: string): AttachmentAnswer => ({
  status: "refused",
  message,
});
const text = (form: FormData, name: string) => String(form.get(name) ?? "");
const sessionActor = async () => getSessionActor(await headers());

/** Whether the task of the address is part of the project and the actor sees it. */
async function isHere(
  who: Actor,
  { workspaceId, projectId, taskId }: CommentTarget,
) {
  const data = await loadTaskForm(who, workspaceId, projectId, taskId);
  return !!data?.task;
}

export async function detachAttachmentAction(
  _previous: AttachmentAnswer | null,
  form: FormData,
): Promise<AttachmentAnswer> {
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const result = await detachFile(who, text(form, "attachmentId"));
  if (result.status === "forbidden") return refused(FORBIDDEN);
  // Ended by somebody else is what was asked for as well.
  refresh();
  return { status: "done" };
}

export async function attachFileAction(
  _previous: AttachmentAnswer | null,
  form: FormData,
): Promise<AttachmentAnswer> {
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const result = await attachFile(
    who,
    text(form, "taskId"),
    text(form, "fileId"),
  );
  switch (result.status) {
    case "attached":
      refresh();
      return { status: "done" };
    case "forbidden":
      return refused(FORBIDDEN);
    case "not_found":
      return refused(GONE);
    default:
      return refused("Diese Datei gibt es hier nicht mehr.");
  }
}

export type ProjectFiles = {
  items: { id: string; name: string }[];
  next: FileCursor | null;
};

/** The files of the opened project that can be attached; null when they cannot be read. */
export async function projectFilesAction(
  target: CommentTarget,
  after: FileCursor | null,
): Promise<ProjectFiles | null> {
  const who = await sessionActor();
  if (!who || !(await isHere(who, target))) return null;
  const cursor = fileCursorSchema.safeParse(after);
  const page = await listFilesPage(
    who,
    { kind: "project", id: target.projectId },
    {
      limit: 100,
      after: cursor.success ? cursor.data : null,
      fields: ["id", "name"],
    },
  );
  return (
    page && {
      items: page.items.map(({ id, name }) => ({ id: id!, name: name! })),
      next: page.next,
    }
  );
}

export type FileUsages = {
  items: {
    kind: FileUsage["kind"];
    id: string;
    title: string;
    /** Of a page. */
    symbol: PageSymbol | null;
    placeName: string;
    /** Null for what the interface does not open. */
    href: string | null;
  }[];
  /** Only with the first page. */
  hidden?: number;
  next: FileUsageCursor | null;
};

/** Where a file is used; null when it cannot be read. */
export async function fileUsagesAction(
  workspaceId: string,
  fileId: string,
  after: FileUsageCursor | null,
): Promise<FileUsages | null> {
  const who = await sessionActor();
  if (!who) return null;
  const cursor = fileUsageCursorSchema.safeParse(after);
  const list = await listFileUsages(who, fileId, {
    limit: 25,
    after: cursor.success ? cursor.data : null,
  });
  return (
    list && {
      ...list,
      items: list.items.map((usage) => ({
        kind: usage.kind,
        id: usage.id,
        title: usage.title,
        symbol: usage.symbol,
        placeName: usage.placeName,
        href: usagePath(workspaceId, usage),
      })),
    }
  );
}

/** An entry has no address of its own yet, so it is the one of its table. */
function usagePath(
  workspaceId: string,
  { kind, id, placeKind, placeId, tableId }: FileUsage,
): string | null {
  if (tableId) return baseTablePath(workspaceId, placeId, tableId);
  if (kind === "task") return taskPath(workspaceId, placeId, id);
  // Neither of them lies in a base.
  if (placeKind === "base") return null;
  const place = { kind: placeKind, id: placeId };
  if (kind === "page") return pagePath(workspaceId, place, id);
  return SHOWS_BOARDS ? boardPath(workspaceId, place, id) : null;
}

export type FilePageAnswer =
  | {
      status: "done";
      title: string;
      href: string;
      notes: { code: NoteCode; line: number }[];
      omittedNotes: number;
    }
  | { status: "refused"; message: string };

const NOT_A_PAGE: Record<FilePageRefusal["status"], string> = {
  not_found: "Diese Datei gibt es hier nicht mehr.",
  forbidden: FORBIDDEN,
  blocked: "Der Virenscan hat die Datei gesperrt.",
  invalid: "Die Datei ist keine Markdown-Datei in UTF-8.",
  too_large: "Die Datei ist größer als 1 MB.",
  revision_expired: "Die Seite ließ sich nicht anlegen.",
  unknown_revision: "Die Seite ließ sich nicht anlegen.",
  unknown_target:
    "Die Datei verweist auf etwas, das es nicht gibt oder das du nicht siehst.",
  refused: "Der Inhalt der Datei lässt sich nicht als Seite übernehmen.",
};

/** A new page in the place of the file, which may be another project of the task. */
export async function createPageFromFileAction(
  fileId: string,
): Promise<FilePageAnswer> {
  const no = (message: string) => ({ status: "refused" as const, message });
  const who = await sessionActor();
  if (!who) return no(SIGNED_OUT);
  try {
    const prepared = await prepareFilePage(who, fileId);
    if (prepared.status !== "prepared") return no(NOT_A_PAGE[prepared.status]);
    const { workspaceId, place, page } = prepared.draft;
    const result = await createPage(who, place, page);
    switch (result.status) {
      case "created":
        break;
      case "archived":
        return no("Dieser Ort ist archiviert und nimmt keine Seiten auf.");
      case "invalid":
        return no("Hier gibt es keinen aktiven Seitentyp.");
      default:
        return no(NOT_A_PAGE[result.status]);
    }
    refresh();
    const { notes, omittedNotes } = page.content;
    return {
      status: "done",
      title: result.page.title,
      href: pagePath(workspaceId, place, result.page.id),
      notes: notes.map(({ code, line }) => ({ code, line })),
      omittedNotes,
    };
  } catch (error) {
    if (!(error instanceof ConversionError)) throw error;
    return no("Die Umwandlung ist gerade nicht möglich. Versuche es erneut.");
  }
}
