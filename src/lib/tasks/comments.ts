import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { requestMissingPreviews, textLinkAddresses } from "@/lib/link-previews";
import { notifyMentions } from "@/lib/notifications";
import { recordTaskPart } from "./record";
import { COMMENT_MAX_LENGTH, isComment } from "./rules";
import { entryActor, instant, type EntryActor } from "./sql";

/**
 * Comments of a task. Whoever sees the task reads them, writing needs project.comment in one of
 * its projects. A comment is an object of its own and does not change the version of the task.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Wrote the comment in the source of an import. Untrusted, and no account of this name. */
export type ImportedAuthor = {
  type: "import";
  name: string;
  importedBy: EntryActor;
};

export type Comment = {
  id: string;
  task: string;
  author: EntryActor | ImportedAuthor;
  /** Markdown, untrusted. Null once the comment is deleted. */
  body: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  version: number;
};

export const COMMENT_COLUMNS = `c.id, c.task_id AS task,
  CASE WHEN c.imported_author IS NULL THEN ${entryActor("c")}
       ELSE json_build_object('type', 'import', 'name', c.imported_author,
                              'importedBy', ${entryActor("c")}) END AS author,
  CASE WHEN c.deleted_at IS NULL THEN c.body END AS body,
  ${instant("c.created_at")} AS "createdAt", ${instant("c.edited_at")} AS "editedAt",
  ${instant("c.deleted_at")} AS "deletedAt", c.version`;

async function selectComment(
  client: PoolClient,
  commentId: string,
): Promise<Comment | null> {
  const result = await client.query<Comment>(
    `SELECT ${COMMENT_COLUMNS} FROM task_comment c WHERE c.id = $1`,
    [commentId],
  );
  return result.rows[0] ?? null;
}

/** What the actor may do with the comments of a task; null when it does not see the task. */
export function getCommentRights(
  actor: Actor,
  taskId: string,
): Promise<{ comment: boolean; manage: boolean } | null> {
  if (!UUID.test(taskId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const result = await client.query<{ comment: boolean; manage: boolean }>(
      `SELECT app.has_task_permission(id, 'project.comment') AS comment,
              app.has_task_permission(id, 'project.manage') AS manage
         FROM task WHERE id = $1`,
      [taskId],
    );
    return result.rows[0] ?? null;
  });
}

/** Null when the actor does not see the task of the comment. */
export function getComment(
  actor: Actor,
  commentId: string,
): Promise<Comment | null> {
  if (!UUID.test(commentId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) => selectComment(client, commentId));
}

export type ListCommentsResult =
  | { status: "ok"; items: Comment[]; next: string | null }
  | { status: "not_found" | "invalid_cursor" };

/** The comments of a task by their time, deleted ones included. after is the id of a comment. */
export function listComments(
  actor: Actor,
  taskId: string,
  input: {
    descending: boolean;
    limit: number;
    after: string | null;
    /** Whether the page begins with the comment `after` itself. */
    including?: boolean;
  },
): Promise<ListCommentsResult> {
  if (!UUID.test(taskId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const task = await client.query("SELECT 1 FROM task WHERE id = $1", [
      taskId,
    ]);
    if (!task.rowCount) return { status: "not_found" as const };
    if (input.after !== null) {
      const last = await client.query(
        "SELECT 1 FROM task_comment WHERE task_id = $1 AND id = $2",
        [taskId, input.after],
      );
      if (!last.rowCount) return { status: "invalid_cursor" as const };
    }
    const [compare, direction] = input.descending
      ? ["<", "DESC"]
      : [">", "ASC"];
    const result = await client.query<Comment>(
      `SELECT ${COMMENT_COLUMNS} FROM task_comment c
        WHERE c.task_id = $1
          AND ($2::uuid IS NULL OR (c.created_at, c.id) ${compare}${input.including ? "=" : ""}
               (SELECT l.created_at, l.id FROM task_comment l WHERE l.id = $2))
        ORDER BY c.created_at ${direction}, c.id ${direction}
        LIMIT $3`,
      [taskId, input.after, input.limit + 1],
    );
    const items = result.rows.slice(0, input.limit);
    return {
      status: "ok" as const,
      items,
      next: result.rows.length > input.limit ? items.at(-1)!.id : null,
    };
  });
}

/** Records a change. A deleted comment stays readable as such. Call it last. */
const recordComment = (client: PoolClient, comment: Comment) =>
  recordTaskPart(client, comment.task, "task_comment", comment);

export type InvalidComment = {
  status: "invalid";
  field: "body";
  message: string;
};
const INVALID: InvalidComment = {
  status: "invalid",
  field: "body",
  message: `The comment is empty, longer than ${COMMENT_MAX_LENGTH} characters or holds characters that cannot be stored.`,
};

export type AddCommentResult =
  | { status: "created"; comment: Comment }
  | { status: "not_found" | "forbidden" }
  | InvalidComment;

export async function addComment(
  actor: Actor,
  taskId: string,
  body: string,
): Promise<AddCommentResult> {
  if (!isComment(body)) return INVALID;
  if (!UUID.test(taskId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const access = await client.query<{
      workspaceId: string;
      allowed: boolean;
    }>(
      `SELECT workspace_id AS "workspaceId",
              app.has_task_permission(id, 'project.comment') AS allowed
         FROM task WHERE id = $1`,
      [taskId],
    );
    if (!access.rows[0]) return { status: "not_found" as const };
    const { workspaceId, allowed } = access.rows[0];
    if (!allowed) return { status: "forbidden" as const };
    const added = await client.query<{ id: string }>(
      `INSERT INTO task_comment (task_id, workspace_id, body) VALUES ($1, $2, $3)
       RETURNING id`,
      [taskId, workspaceId, body],
    );
    const comment = (await selectComment(client, added.rows[0]!.id))!;
    await notifyMentions(client, comment.id, body);
    await recordComment(client, comment);
    await requestMissingPreviews(
      client,
      actor,
      workspaceId,
      textLinkAddresses(body),
    );
    return { status: "created" as const, comment };
  });
}

/** Checked by isComment, with the name and the time (ISO 8601) of the source. */
export type ImportedComment = {
  author: string;
  createdAt: string;
  body: string;
};
export type ImportCommentsResult =
  | {
      status: "created";
      /** In the order of the input. */
      ids: string[];
    }
  | { status: "not_found" | "forbidden" };

/**
 * For the import, in its transaction: adds comments that others wrote elsewhere. They keep their
 * author and time, belong to nobody here and cannot be changed. Needs the same permission as writing.
 */
export async function importComments(
  client: PoolClient,
  actor: Actor,
  taskId: string,
  comments: ImportedComment[],
): Promise<ImportCommentsResult> {
  const access = await client.query<{ workspaceId: string; allowed: boolean }>(
    `SELECT workspace_id AS "workspaceId",
            app.has_task_permission(id, 'project.comment') AS allowed
       FROM task WHERE id = $1`,
    [taskId],
  );
  if (!access.rows[0]) return { status: "not_found" };
  const { workspaceId, allowed } = access.rows[0];
  if (!allowed) return { status: "forbidden" };
  const added = comments.map((comment) => ({ ...comment, id: randomUUID() }));
  await client.query(
    `INSERT INTO task_comment (id, task_id, workspace_id, body, created_at, imported_author)
     SELECT c.id, $1::uuid, $2::uuid, c.body, c."createdAt", c.author
       FROM jsonb_to_recordset($3::jsonb)
         AS c (id uuid, body text, "createdAt" timestamptz, author text)`,
    [taskId, workspaceId, JSON.stringify(added)],
  );
  for (const { id } of added) {
    await recordTaskPart(client, taskId, "task_comment", { id, version: 1 });
  }
  await requestMissingPreviews(
    client,
    actor,
    workspaceId,
    added.flatMap(({ body }) => textLinkAddresses(body)),
  );
  return { status: "created", ids: added.map(({ id }) => id) };
}

type CommentAccess = {
  workspaceId: string;
  deleted: boolean;
  mayComment: boolean;
  mayManage: boolean;
  ownAccount: boolean;
  /** Written by the same token, or both times by the account in person. */
  sameActor: boolean;
};

async function selectAccess(
  client: PoolClient,
  commentId: string,
): Promise<CommentAccess | null> {
  if (!UUID.test(commentId)) return null;
  const result = await client.query<CommentAccess>(
    `SELECT workspace_id AS "workspaceId", deleted_at IS NOT NULL AS deleted,
            app.has_task_permission(task_id, 'project.comment') AS "mayComment",
            app.has_task_permission(task_id, 'project.manage') AS "mayManage",
            imported_author IS NULL
              AND created_by IS NOT DISTINCT FROM app.acting_account() AS "ownAccount",
            imported_author IS NULL
              AND created_by IS NOT DISTINCT FROM app.acting_account()
              AND created_by_token IS NOT DISTINCT FROM app.acting_token() AS "sameActor"
       FROM task_comment WHERE id = $1`,
    [commentId],
  );
  return result.rows[0] ?? null;
}

/** already_deleted: there is nothing left to change. */
export type CommentRefusal =
  { status: "not_found" | "forbidden" | "already_deleted" } | VersionConflict;
export type ChangeCommentResult =
  { status: "changed"; comment: Comment } | InvalidComment | CommentRefusal;
export type DeleteCommentResult =
  { status: "deleted"; comment: Comment } | CommentRefusal;

/**
 * Changes the text of an own comment. What an agent wrote only the same token changes, and what
 * the account wrote in person only the account in person. Otherwise the author shown would not be
 * the one whose words they are. An imported comment is nobody's own.
 */
export async function changeComment(
  actor: Actor,
  commentId: string,
  input: { body: string; version: number },
): Promise<ChangeCommentResult> {
  if (!isComment(input.body)) return INVALID;
  return withActingAccount(actor, async (client) => {
    const access = await selectAccess(client, commentId);
    if (!access) return { status: "not_found" as const };
    if (!access.mayComment || !access.sameActor) {
      return { status: "forbidden" as const };
    }
    if (access.deleted) return { status: "already_deleted" as const };
    const conflict = await lockVersion(
      client,
      "task_comment",
      commentId,
      input.version,
    );
    if (conflict) return conflict;
    const before = (await selectComment(client, commentId))!.body!;
    const changed = await client.query(
      `UPDATE task_comment SET body = $2, edited_at = clock_timestamp()
        WHERE id = $1 AND body <> $2`,
      [commentId, input.body],
    );
    const comment = (await selectComment(client, commentId))!;
    if (changed.rowCount) {
      await notifyMentions(client, commentId, input.body, before);
      await recordComment(client, comment);
      await requestMissingPreviews(
        client,
        actor,
        access.workspaceId,
        textLinkAddresses(input.body),
      );
    }
    return { status: "changed" as const, comment };
  });
}

/**
 * Deletes the text for good and leaves an entry without content. Own comments, including those of
 * the own agents, need project.comment, all others project.manage.
 */
export function deleteComment(
  actor: Actor,
  commentId: string,
  version: number,
): Promise<DeleteCommentResult> {
  return withActingAccount(actor, async (client) => {
    const access = await selectAccess(client, commentId);
    if (!access) return { status: "not_found" as const };
    if (!access.mayManage && !(access.mayComment && access.ownAccount)) {
      return { status: "forbidden" as const };
    }
    if (access.deleted) return { status: "already_deleted" as const };
    const conflict = await lockVersion(
      client,
      "task_comment",
      commentId,
      version,
    );
    if (conflict) return conflict;
    await client.query(
      "UPDATE task_comment SET body = '', deleted_at = clock_timestamp() WHERE id = $1",
      [commentId],
    );
    const comment = (await selectComment(client, commentId))!;
    await recordComment(client, comment);
    return { status: "deleted" as const, comment };
  });
}
