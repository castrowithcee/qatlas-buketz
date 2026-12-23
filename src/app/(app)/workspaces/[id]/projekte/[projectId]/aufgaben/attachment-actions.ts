"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { fileCursorSchema } from "@/lib/api/endpoints/dateien";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import {
  attachFile,
  detachFile,
  listFilesPage,
  type FileCursor,
} from "@/lib/files";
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
