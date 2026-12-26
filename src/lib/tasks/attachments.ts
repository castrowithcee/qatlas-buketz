import {
  FILE_WITH_VERSION,
  FINDING_SQL,
  type Finding,
  type ScanStatus,
} from "@/lib/files/shown";
import { entryActor, instant, type EntryActor } from "./sql";

/**
 * A file attached to a task. It lies in one of the projects of the task, and only who sees that
 * project learns of it. The operations are in src/lib/files.
 */
export type Attachment = {
  id: string;
  task: string;
  /** The project of the file. */
  project: string;
  file: string;
  /** Of the current version of the file, like the next four. */
  name: string;
  contentType: string;
  /** In bytes. */
  size: number;
  fileVersion: number;
  scanStatus: ScanStatus;
  /** Why the file is blocked. Only for whoever uploaded it. */
  finding: Finding | null;
  attachedBy: EntryActor;
  /** Calendar date in UTC. */
  attachedOn: string;
  /** Null without project.history in the project of the file, and in one that keeps its history. */
  attachedAt: string | null;
};
export type AttachmentField = keyof Attachment;
export type TaskAttachment = Omit<Attachment, "task">;

export const ATTACHMENT_TABLES = `task_attachment a
  JOIN (${FILE_WITH_VERSION}) ON f.id = a.file_id`;

export const ATTACHMENT_COLUMNS: Record<AttachmentField, string> = {
  id: "a.id",
  task: "a.task_id",
  project: "a.project_id",
  file: "f.id",
  name: "v.name",
  contentType: "v.content_type",
  // The driver returns bigint as text.
  size: "v.size::double precision",
  fileVersion: "v.number",
  scanStatus: "v.scan_state",
  finding: FINDING_SQL,
  attachedBy: entryActor("a"),
  attachedOn: "to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')",
  attachedAt: `CASE WHEN app.has_place_permission(a.project_id, 'project.history')
                         AND app.sees_object_past(a.file_id, a.created_at)
                    THEN ${instant("a.created_at")} END`,
};

/** SQL for the attachments of the task t that the actor sees, in the order they were made. */
export const ATTACHMENT_SQL = `(SELECT COALESCE(json_agg(json_build_object(${Object.entries(
  ATTACHMENT_COLUMNS,
)
  .filter(([field]) => field !== "task")
  .map(([field, sql]) => `'${field}', ${sql}`)
  .join(", ")}) ORDER BY a.created_at, a.id), '[]'::json)
    FROM ${ATTACHMENT_TABLES} WHERE a.task_id = t.id)`;
