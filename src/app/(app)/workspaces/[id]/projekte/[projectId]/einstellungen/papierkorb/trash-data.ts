import { boardTrashCursorSchema } from "@/lib/api/endpoints/boards";
import type { Actor } from "@/lib/auth/actor";
import { listTrashedBoards, type BoardTrashCursor } from "@/lib/boards";
import { trashCursorSchema } from "@/lib/api/endpoints/aufgaben";
import { pageTrashCursorSchema } from "@/lib/api/endpoints/projektwissen";
import { fileTrashCursorSchema } from "@/lib/api/endpoints/dateipapierkorb";
import { decodeCursor, encodeCursor } from "@/lib/api/query";
import { workflowCursorSchema } from "@/lib/api/endpoints/workflows";
import {
  listTrashedWorkflows,
  type WorkflowCursor,
} from "@/lib/workflows/lists";
import { loadWorkflowTexts } from "@/lib/workflows/texts";
import { getLocale } from "next-intl/server";
import type { Locale } from "@/i18n/locales";
import { listTrashedFiles, type FileTrashCursor } from "@/lib/files";
import {
  listTrashedPages,
  type PageTrashCursor,
  type TrashedPage,
} from "@/lib/pages";
import {
  listTrashedTasks,
  type TrashCursor,
  type TrashedTask,
} from "@/lib/tasks";
import { entryTime } from "../../aufgaben/detail/entry-time";

export const TRASH_PAGE = 20;

const day = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "short",
  timeZone: "UTC",
});
const utcDay = (date: string) => day.format(new Date(date));

/** When something was deleted and until when it can come back. */
export const deletionTimes = ({
  deletedAt,
  deletedOn,
  restorableUntil,
}: Pick<TrashedPage, "deletedAt" | "deletedOn" | "restorableUntil">) => ({
  // Without the history only dates are there, in UTC.
  deletedAt: deletedAt ? entryTime(deletedAt) : utcDay(deletedOn),
  until: restorableUntil && (deletedAt ? entryTime : utcDay)(restorableUntil),
});

const shown = (
  item: Pick<
    TrashedTask | TrashedPage,
    | "id"
    | "title"
    | "version"
    | "deletedBy"
    | "deletedWith"
    | "deletedAt"
    | "deletedOn"
    | "restorableUntil"
  > & { shortId?: string },
) => ({
  id: item.id,
  shortId: item.shortId,
  title: item.title,
  version: item.version,
  deletedBy: item.deletedBy,
  ...deletionTimes(item),
  deletedWith: item.deletedWith,
});

/** A page of the deleted tasks; null without access or for a cursor that is none. */
export async function trashPage(
  actor: Actor,
  projectId: string,
  after: string | null,
) {
  let cursor: TrashCursor | null = null;
  if (after !== null) {
    try {
      cursor = decodeCursor(after, trashCursorSchema);
    } catch {
      return null;
    }
  }
  const page = await listTrashedTasks(actor, projectId, {
    limit: TRASH_PAGE,
    after: cursor,
  });
  if (page.status !== "ok") return null;
  return {
    items: page.items.map(shown),
    next: page.next && encodeCursor(page.next),
  };
}

export type TrashPage = NonNullable<Awaited<ReturnType<typeof trashPage>>>;

/** The same of the deleted pages. */
export async function pageTrashPage(
  actor: Actor,
  projectId: string,
  after: string | null,
): Promise<TrashPage | null> {
  let cursor: PageTrashCursor | null = null;
  if (after !== null) {
    try {
      cursor = decodeCursor(after, pageTrashCursorSchema);
    } catch {
      return null;
    }
  }
  const page = await listTrashedPages(
    actor,
    { kind: "project", id: projectId },
    { limit: TRASH_PAGE, after: cursor },
  );
  if (page.status !== "ok") return null;
  return {
    items: page.items.map(shown),
    next: page.next && encodeCursor(page.next),
  };
}

/** The same of the deleted files. */
export async function fileTrashPage(
  actor: Actor,
  projectId: string,
  after: string | null,
): Promise<TrashPage | null> {
  let cursor: FileTrashCursor | null = null;
  if (after !== null) {
    try {
      cursor = decodeCursor(after, fileTrashCursorSchema);
    } catch {
      return null;
    }
  }
  const page = await listTrashedFiles(
    actor,
    { kind: "project", id: projectId },
    { limit: TRASH_PAGE, after: cursor },
  );
  if (page.status !== "ok") return null;
  return {
    items: page.items.map((file) =>
      shown({ ...file, title: file.name, deletedWith: null }),
    ),
    next: page.next && encodeCursor(page.next),
  };
}

/** The same of the deleted boards. */
export async function boardTrashPage(
  actor: Actor,
  projectId: string,
  after: string | null,
): Promise<TrashPage | null> {
  let cursor: BoardTrashCursor | null = null;
  if (after !== null) {
    try {
      cursor = decodeCursor(after, boardTrashCursorSchema);
    } catch {
      return null;
    }
  }
  const page = await listTrashedBoards(
    actor,
    { kind: "project", id: projectId },
    { limit: TRASH_PAGE, after: cursor },
  );
  if (page.status !== "ok") return null;
  return {
    items: page.items.map((board) =>
      shown({ ...board, title: board.name, deletedWith: null }),
    ),
    next: page.next && encodeCursor(page.next),
  };
}

/** The same of the deleted workflows. Null also for those who may not manage the project. */
export async function workflowTrashPage(
  actor: Actor,
  projectId: string,
  after: string | null,
): Promise<TrashPage | null> {
  let cursor: WorkflowCursor | null = null;
  if (after !== null) {
    try {
      cursor = decodeCursor(after, workflowCursorSchema);
    } catch {
      return null;
    }
  }
  const page = await listTrashedWorkflows(
    actor,
    { kind: "project", id: projectId },
    { limit: TRASH_PAGE, after: cursor },
  );
  if (page.status !== "ok") return null;
  const t = await loadWorkflowTexts((await getLocale()) as Locale);
  return {
    items: page.items.map((workflow) =>
      shown({
        ...workflow,
        // Most rules have no name, they are called after what sets them off.
        title:
          workflow.name ||
          (workflow.trigger
            ? `${t("trash.unnamed")}: ${t(`steps.${workflow.trigger}.label`)}`
            : t("trash.unnamed")),
        deletedWith: null,
      }),
    ),
    next: page.next && encodeCursor(page.next),
  };
}
