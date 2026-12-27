import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import { recordFileChange } from "@/lib/sync";
import {
  ATTACHMENT_COLUMNS,
  ATTACHMENT_TABLES,
  recordHistory,
  type Attachment,
  type AttachmentField,
} from "@/lib/tasks";
import { NAME_KEY, type FileCursor } from "./index";
import {
  beginUpload,
  releaseUpload,
  type PendingUpload,
  type ReceivedContent,
  type UploadRefusal,
} from "./upload";

/**
 * Files attached to tasks. The place of the file decides: attaching and detaching need project.edit
 * in the project of the task the file lies in, seeing project.view there. Whoever sees the task only
 * through another project must not learn of an attachment, so it appears in the history and the
 * changes of its own project alone, and the version of the task stays. While the virus scan has not
 * released the file, only its uploader sees the attachment, and the history gets its entry later.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FIELDS = Object.keys(ATTACHMENT_COLUMNS) as AttachmentField[];
const columns = (fields: readonly AttachmentField[]) =>
  fields
    .map((field) => `${ATTACHMENT_COLUMNS[field]} AS "${field}"`)
    .join(", ");

async function selectAttachment(
  client: PoolClient,
  attachmentId: string,
): Promise<Attachment | null> {
  const result = await client.query<Attachment>(
    `SELECT ${columns(FIELDS)} FROM ${ATTACHMENT_TABLES} WHERE a.id = $1`,
    [attachmentId],
  );
  return result.rows[0] ?? null;
}

/** Null when the actor does not see the attachment. */
export function getAttachment(
  actor: Actor,
  attachmentId: string,
): Promise<Attachment | null> {
  if (!UUID.test(attachmentId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    selectAttachment(client, attachmentId),
  );
}

export type AttachmentPage = {
  items: Partial<Attachment>[];
  /** Where the next page starts; null on the last page. */
  next: FileCursor | null;
};

/**
 * The attachments of a task by the name of the file. Null when the actor does not see the task. The
 * order of time would need a cursor that tells it.
 */
export function listAttachmentsPage(
  actor: Actor,
  taskId: string,
  input: {
    limit: number;
    after: FileCursor | null;
    fields: readonly AttachmentField[];
  },
): Promise<AttachmentPage | null> {
  if (!UUID.test(taskId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const task = await client.query("SELECT 1 FROM task WHERE id = $1", [
      taskId,
    ]);
    if (!task.rowCount) return null;
    // One extra row tells whether another page follows.
    const result = await client.query<{
      id: string;
      key: string;
      json: Partial<Attachment>;
    }>(
      `SELECT a.id, ${NAME_KEY} AS key,
              (SELECT row_to_json(x) FROM (SELECT ${columns(input.fields)}) x) AS json
         FROM ${ATTACHMENT_TABLES}
        WHERE a.task_id = $1
          AND ($2::text IS NULL OR (${NAME_KEY}, a.id) > ($2::text, $3::uuid))
        ORDER BY ${NAME_KEY}, a.id
        LIMIT $4`,
      [
        taskId,
        input.after?.name ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = result.rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(({ json }) => json),
      next:
        last && result.rows.length > input.limit
          ? { name: last.key, id: last.id }
          : null,
    };
  });
}

type Place = {
  status: "ok";
  taskId: string;
  workspaceId: string;
  projectId: string;
};
type Denied = { status: "not_found" | "forbidden" };

/**
 * The task in one of its projects, or why the actor may not change its attachments there. A project
 * the task is not in is not_found, like a hidden one.
 */
async function findPlace(
  client: PoolClient,
  taskId: string,
  projectId: string,
): Promise<Place | Denied> {
  if (!UUID.test(taskId) || !UUID.test(projectId)) {
    return { status: "not_found" };
  }
  const found = await client.query<
    Omit<Place, "status"> & { editable: boolean }
  >(
    `SELECT t.id AS "taskId", t.workspace_id AS "workspaceId", tp.project_id AS "projectId",
            app.has_place_permission(tp.project_id, 'project.edit')
              AND app.has_task_permission(t.id, 'project.edit') AS editable
       FROM task t JOIN task_project tp ON tp.task_id = t.id
      WHERE t.id = $1 AND tp.project_id = $2`,
    [taskId, projectId],
  );
  if (!found.rows[0]) return { status: "not_found" };
  const { editable, ...place } = found.rows[0];
  return editable ? { status: "ok", ...place } : { status: "forbidden" };
}

/**
 * Keeps the task from being deleted or leaving a project. Call it before the checks: only a query
 * that starts afterwards sees what the wait was for. Locks nothing for whoever may not edit.
 */
const lockTask = (client: PoolClient, taskId: string) =>
  client.query("SELECT 1 FROM task WHERE id = $1 FOR NO KEY UPDATE", [taskId]);

type AttachableFile = {
  id: string;
  name: string;
  projectId: string | null;
  withheld: boolean;
};

/**
 * Keeps the virus scan from releasing or blocking the file until the end of the transaction, so that
 * the release finds every attachment it has to tell of. Null when it was blocked meanwhile. The name
 * is the one everybody sees.
 */
async function lockFile(
  client: PoolClient,
  fileId: string,
): Promise<AttachableFile | null> {
  const file = await client.query<AttachableFile>(
    `SELECT id, name, project_id AS "projectId", only_for IS NOT NULL AS withheld
       FROM file WHERE id = $1 FOR SHARE`,
    [fileId],
  );
  return file.rows[0] ?? null;
}

/** In the history of the project alone, and not at all while the file is withheld. */
async function recordAttachment(
  client: PoolClient,
  place: Place,
  { id, name, withheld }: AttachableFile,
  attached: boolean,
): Promise<void> {
  if (withheld) return;
  const value = { file: id, name };
  await recordHistory(
    client,
    { id: place.taskId, workspaceId: place.workspaceId },
    [
      {
        field: "attachments",
        oldValue: attached ? null : value,
        newValue: attached ? value : null,
        onlyIn: place.projectId,
      },
    ],
  );
}

/** The caller has locked the task and the file and checked the rights. */
async function insertAttachment(
  client: PoolClient,
  place: Place,
  file: AttachableFile,
): Promise<{ attachment: Attachment; added: boolean }> {
  const added = await client.query<{ id: string }>(
    `INSERT INTO task_attachment (task_id, workspace_id, project_id, file_id)
     VALUES ($1, $2, $3, $4) ON CONFLICT (task_id, file_id) DO NOTHING RETURNING id`,
    [place.taskId, place.workspaceId, place.projectId, file.id],
  );
  if (!added.rows[0]) {
    const found = await client.query<{ id: string }>(
      "SELECT id FROM task_attachment WHERE task_id = $1 AND file_id = $2",
      [place.taskId, file.id],
    );
    const attachment = await selectAttachment(client, found.rows[0]!.id);
    return { attachment: attachment!, added: false };
  }
  const { id } = added.rows[0];
  await recordAttachment(client, place, file, true);
  const attachment = (await selectAttachment(client, id))!;
  await recordFileChange(client, {
    fileId: file.id,
    attachmentId: id,
    kind: "upsert",
  });
  return { attachment, added: true };
}

export type AttachFileResult =
  /** Without added the file was attached already, and nothing changed. */
  | { status: "attached"; attachment: Attachment; added: boolean }
  | Denied
  /** The file does not exist for the actor. */
  | { status: "file_not_found" }
  /** The file lies outside the projects of the task. */
  | { status: "file_elsewhere" };

/** Attaches a file that lies in a project of the task already. */
export function attachFile(
  actor: Actor,
  taskId: string,
  fileId: string,
): Promise<AttachFileResult> {
  if (!UUID.test(taskId)) return Promise.resolve({ status: "not_found" });
  if (!UUID.test(fileId)) return Promise.resolve({ status: "file_not_found" });
  return withActingAccount(actor, async (client) => {
    await lockTask(client, taskId);
    const task = await client.query("SELECT 1 FROM task WHERE id = $1", [
      taskId,
    ]);
    if (!task.rowCount) return { status: "not_found" as const };
    const found = await client.query<{ projectId: string | null }>(
      `SELECT project_id AS "projectId" FROM file WHERE id = $1`,
      [fileId],
    );
    if (!found.rows[0]) return { status: "file_not_found" as const };
    // A file of a teamspace lies in no project of any task.
    const { projectId } = found.rows[0];
    if (projectId === null) return { status: "file_elsewhere" as const };
    const place = await findPlace(client, taskId, projectId);
    // Whoever sees the file also sees whether the task is in its project.
    if (place.status === "not_found") {
      return { status: "file_elsewhere" as const };
    }
    if (place.status !== "ok") return place;
    const file = await lockFile(client, fileId);
    if (!file) return { status: "file_not_found" as const };
    // It may have gone elsewhere with a page before the lock.
    if (file.projectId !== projectId) {
      return { status: "file_elsewhere" as const };
    }
    const result = await insertAttachment(client, place, file);
    return { status: "attached" as const, ...result };
  });
}

export type DetachFileResult = { status: "detached" } | Denied;

/** Ends the attachment. The file stays where it is. */
export function detachFile(
  actor: Actor,
  attachmentId: string,
): Promise<DetachFileResult> {
  if (!UUID.test(attachmentId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const found = await selectAttachment(client, attachmentId);
    if (!found) return { status: "not_found" as const };
    await lockTask(client, found.task);
    const place = await findPlace(client, found.task, found.project);
    if (place.status !== "ok") return place;
    const file = await lockFile(client, found.file);
    // Somebody else may have ended it before the lock.
    if (!file || !(await selectAttachment(client, attachmentId))) {
      return { status: "not_found" as const };
    }
    await recordAttachment(client, place, file, false);
    const ended = await client.query(
      "DELETE FROM task_attachment WHERE id = $1",
      [attachmentId],
    );
    if (ended.rowCount !== 1) {
      throw new Error("The attachment could not be ended");
    }
    await recordFileChange(client, {
      fileId: file.id,
      attachmentId,
      kind: "delete",
    });
    return { status: "detached" as const };
  });
}

/** Where a new file goes and what it is called. The task has to be in the project. */
export type AttachmentTarget = {
  taskId: string;
  projectId: string;
  name: string;
};
/** Only the server knows it, it must not reach a client. */
export type PendingAttachment = PendingUpload & {
  taskId: string;
  projectId: string;
};

/**
 * Like beginUpload, for a file that is attached with its release. Pass the result on to
 * receiveUpload, releaseAttachment and, if it fails, discardUpload.
 */
export async function beginAttachment(
  actor: Actor,
  { taskId, projectId, name }: AttachmentTarget,
  size: number | null = null,
): Promise<{ status: "begun"; upload: PendingAttachment } | UploadRefusal> {
  const place = await withActingAccount(actor, (client) =>
    findPlace(client, taskId, projectId),
  );
  if (place.status !== "ok") return place;
  const begun = await beginUpload(actor, { projectId, name }, size);
  return begun.status === "begun"
    ? { status: "begun", upload: { ...begun.upload, taskId, projectId } }
    : begun;
}

export type ReleaseAttachmentResult =
  { status: "released"; attachment: Attachment } | UploadRefusal;

/**
 * Like releaseUpload, and attaches the file in the same transaction: either both exist afterwards
 * or none. The rights are checked again.
 */
export function releaseAttachment(
  actor: Actor,
  upload: PendingAttachment,
  content: ReceivedContent,
): Promise<ReleaseAttachmentResult> {
  return withSharedTransaction(actor, async (client) => {
    await lockTask(client, upload.taskId);
    const place = await findPlace(client, upload.taskId, upload.projectId);
    if (place.status !== "ok") return place;
    const released = await releaseUpload(actor, upload, content);
    if (released.status !== "released") return released;
    // Its own row, so the lock is there already.
    const file = (await lockFile(client, released.file.id))!;
    const { attachment } = await insertAttachment(client, place, file);
    return { status: "released" as const, attachment };
  });
}
