import { addedDay } from "@/app/_ui/files/adder";
import { iconOf } from "@/app/_ui/files/content-type";
import { fileSize } from "@/app/_ui/files/size";
import type { IconName } from "@/app/_ui/icons";
import { encodeCursor } from "@/lib/api/query";
import { inspectionPath } from "@/lib/auth/routes";
import type { Color, StatusCategory } from "@/lib/catalogs";
import type { FileEntryPage } from "@/lib/files";
import type { BaseEntry } from "@/lib/bases";
import { comparedAs } from "@/lib/bases/entry";
import { entryField } from "@/lib/bases/view-options";
import type {
  InspectedEntries,
  InspectedEntry,
  InspectedTasks,
} from "@/lib/inspection";
import type { Comment } from "@/lib/tasks";
import { resultShownAs } from "../../bases/[baseId]/tabellen/[tableId]/data";
import type { InspectedField } from "./values";
import { deadlineText } from "../../projekte/[projectId]/aufgaben/values";

/** The lists of an inspected area as the browser gets them, one part after the other. */

export const FILES_PER_PART = 100;
export const TASKS_PER_PART = 100;
export const COMMENTS_PER_PART = 20;
export const ENTRIES_PER_PART = 100;

type Part<Item> = { items: Item[]; next: string | null };

export type FileItem = {
  id: string;
  kind: "folder" | "file";
  name: string;
  icon: IconName;
  detail: string;
  /** Not while the virus scan holds it back. */
  canCopy: boolean;
};
export type FilePart = Part<FileItem>;

export const filePart = ({ items, next }: FileEntryPage): FilePart => ({
  items: items.map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    name: entry.name,
    icon: iconOf(entry),
    detail:
      entry.kind === "folder"
        ? "Ordner"
        : `${fileSize(entry.size!)}, ${addedDay(entry)}`,
    canCopy: entry.scanStatus === "clean" || entry.scanStatus === "unscanned",
  })),
  next: next && encodeCursor(next),
});

export type TaskItem = {
  id: string;
  href: string;
  title: string;
  status: { name: string; category: StatusCategory; color: Color };
  /** Who has it and when it is due. */
  detail: string;
};
export type TaskPart = Part<TaskItem>;

export const taskPart = (
  { items, next }: InspectedTasks,
  at: { workspaceId: string; inspectionId: string },
): TaskPart => ({
  items: items.map((task) => ({
    id: task.id,
    href: inspectionPath(at.workspaceId, at.inspectionId, {
      kind: "task",
      id: task.id,
    }),
    title: task.title,
    status: {
      name: task.statusName,
      category: task.statusCategory,
      color: task.statusColor,
    },
    detail: [
      task.assignee?.name,
      task.deadline && deadlineText(task.deadline, task.statusCategory).text,
    ]
      .filter(Boolean)
      .join(", "),
  })),
  next: next && encodeCursor(next),
});

/** How the values of the fields read, with what the inspection knows of them. */
export const inspectedFields = ({
  fields,
  options,
}: Pick<InspectedEntry, "fields" | "options">): InspectedField[] =>
  fields.map((field) => {
    const as = comparedAs(entryField(field));
    return {
      id: field.id,
      name: field.name,
      type: field.type,
      as: as && {
        type: as.type,
        format:
          (field.type === "formula" ? resultShownAs(field) : field)?.format ??
          null,
        options: options[as.fieldId] ?? [],
      },
      isList: as?.list ?? false,
    };
  });

export type EntryPart = Part<BaseEntry> & Pick<InspectedEntries, "people">;

export const entryPart = ({
  items,
  people,
  next,
}: InspectedEntries): EntryPart => ({
  items,
  people,
  next: next && encodeCursor(next),
});

export type CommentItem = Pick<
  Comment,
  "id" | "author" | "body" | "createdAt"
> & {
  time: string;
  isEdited: boolean;
  /** Names of those it mentions, by the id of the account. */
  mentions: Record<string, string>;
};
export type CommentPart = Part<CommentItem>;

export function commentPart(
  {
    items,
    next,
    mentions = {},
  }: Part<
    Pick<Comment, "id" | "author" | "body" | "createdAt" | "editedAt">
  > & {
    mentions?: Record<string, string>;
  },
  timeZone: string,
): CommentPart {
  const time = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone,
  });
  return {
    items: items.map(({ id, author, body, createdAt, editedAt }) => ({
      ...{ id, author, body, createdAt },
      time: time.format(new Date(createdAt)),
      isEdited: editedAt !== null,
      mentions,
    })),
    next,
  };
}
