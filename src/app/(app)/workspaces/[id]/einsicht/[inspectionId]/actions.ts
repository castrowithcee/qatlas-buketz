"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { SHOWS_BOARDS } from "@/app/_ui/shows-boards";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { fileEntryCursorSchema } from "@/lib/api/endpoints/dateiablage";
import { decodeCursor } from "@/lib/api/query";
import { getSessionActor } from "@/lib/auth/access";
import {
  boardPath,
  filePath,
  pagePath,
  projectPath,
  taskPath,
  teamspacePath,
} from "@/lib/auth/routes";
import {
  copyInspectedBoard,
  copyInspectedFile,
  copyInspectedPage,
  copyInspectedTask,
  listInspectedComments,
  listInspectedFiles,
  listInspectedTasks,
  type CopyInspectedResult,
  type CopyTarget,
  type InspectedPlace,
} from "@/lib/inspection";
import { omittedText } from "@/lib/inspection/text";
import {
  COMMENTS_PER_PART,
  commentPart,
  FILES_PER_PART,
  filePart,
  taskPart,
  TASKS_PER_PART,
  type CommentPart,
  type FilePart,
  type TaskPart,
} from "./parts";

// None of these may call refresh(): it would load the shown object once more, and that is noted.

const taskCursorSchema = z.object({ key: z.string().nullable(), id: z.uuid() });

const sessionActor = async () => getSessionActor(await headers());

export type CopyKind = "page" | "task" | "board" | "file";
export type CopyAnswer =
  | {
      status: "copied";
      /** Of the copy, or of its place when the copy has no page of its own. */
      href: string;
      omitted: string | null;
    }
  | { status: "error"; message: string; isGone: boolean };

const REFUSED: Record<
  Exclude<CopyInspectedResult["status"], "copied">,
  string
> = {
  not_open: "Das gibt es hier nicht mehr, oder der Zugriff ist zu Ende.",
  place_not_found: "Den gewählten Ort gibt es nicht mehr.",
  place_forbidden: "An diesem Ort darfst du nichts anlegen.",
  place_archived: "Der gewählte Ort ist archiviert.",
  too_large: "Das ist zu groß zum Kopieren.",
  unreadable: "Der gespeicherte Inhalt lässt sich nicht lesen.",
  storage_failed:
    "Eine Datei ließ sich nicht speichern. Versuche es später noch einmal.",
  try_again: "Das hat gerade nicht geklappt. Versuche es noch einmal.",
};

export async function copyInspectedAction(
  workspaceId: string,
  inspectionId: string,
  { kind, id }: { kind: CopyKind; id: string },
  target: CopyTarget,
): Promise<CopyAnswer> {
  const actor = await sessionActor();
  if (!actor) {
    return {
      status: "error",
      message: "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.",
      isGone: true,
    };
  }
  const result = await {
    page: () => copyInspectedPage(actor, inspectionId, id, target),
    board: () => copyInspectedBoard(actor, inspectionId, id, target),
    file: () => copyInspectedFile(actor, inspectionId, id, target),
    task: () => copyInspectedTask(actor, inspectionId, id, target.id),
  }[kind]();
  if (result.status !== "copied") {
    return {
      status: "error",
      message: REFUSED[result.status],
      isGone: result.status === "not_open",
    };
  }
  const place = target.kind === "project" ? projectPath : teamspacePath;
  const href = {
    page: pagePath(workspaceId, target, result.id),
    task: taskPath(workspaceId, target.id, result.id),
    file: filePath(workspaceId, target, result.id),
    board: SHOWS_BOARDS
      ? boardPath(workspaceId, target, result.id)
      : place(workspaceId, target.id),
  }[kind];
  return { status: "copied", href, omitted: omittedText(result.omitted) };
}

/** Folders and files of a folder, or the next part of them. Null once nothing is open any more. */
export async function inspectedFilesAction(
  inspectionId: string,
  place: InspectedPlace,
  folderId: string | null,
  after: string | null,
): Promise<FilePart | null> {
  const actor = await sessionActor();
  const page =
    actor &&
    (await listInspectedFiles(actor, inspectionId, place, {
      folderId,
      limit: FILES_PER_PART,
      after: after === null ? null : decodeCursor(after, fileEntryCursorSchema),
    }));
  return page && filePart(page);
}

export async function inspectedTasksAction(
  workspaceId: string,
  inspectionId: string,
  projectId: string,
  after: string,
): Promise<TaskPart | null> {
  const actor = await sessionActor();
  const page =
    actor &&
    (await listInspectedTasks(actor, inspectionId, projectId, {
      limit: TASKS_PER_PART,
      after: decodeCursor(after, taskCursorSchema),
    }));
  return page && taskPart(page, { workspaceId, inspectionId });
}

export async function inspectedCommentsAction(
  inspectionId: string,
  taskId: string,
  after: string,
): Promise<CommentPart | null> {
  const actor = await sessionActor();
  const page =
    actor &&
    (await listInspectedComments(actor, inspectionId, taskId, {
      descending: true,
      limit: COMMENTS_PER_PART,
      after,
    }));
  return actor && page?.status === "ok"
    ? commentPart(page, await getTimeZone(actor))
    : null;
}
