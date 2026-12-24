import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { requestMissingPreviews, textLinkAddresses } from "@/lib/link-previews";
import { notifyMentions } from "@/lib/notifications";
import { COMMENT_MAX_LENGTH } from "@/lib/tasks/rules";

/**
 * What comments have in common, whatever they are written on. Tasks and the entries of bases use it,
 * each with its own table. The caller has checked that the actor sees the object.
 */

type StoredComment = {
  id: string;
  /** Markdown, untrusted. Null once the comment is deleted. */
  body: string | null;
  version: number;
};

/** All SQL in it is constant, about the comment c. */
export type CommentKind<C extends StoredComment> = {
  table: "task_comment" | "base_comment";
  /** The column with the object of a comment. */
  objectColumn: "task_id" | "entry_id";
  columns: string;
  /** Whether the actor has the permission at the object. */
  may(permission: "project.comment" | "project.manage"): string;
  /** Whether somebody wrote it here at all, true unless there are imported ones. */
  writtenHere?: string;
  /** Records a change. A deleted comment stays readable as such. */
  record(client: PoolClient, comment: C): Promise<void>;
};

export async function selectComment<C extends StoredComment>(
  client: PoolClient,
  kind: CommentKind<C>,
  commentId: string,
): Promise<C | null> {
  const result = await client.query<C>(
    `SELECT ${kind.columns} FROM ${kind.table} c WHERE c.id = $1`,
    [commentId],
  );
  return result.rows[0] ?? null;
}

export type CommentListInput = {
  descending: boolean;
  limit: number;
  after: string | null;
  /** Whether the page begins with the comment `after` itself. */
  including?: boolean;
};
export type CommentPage<C> =
  | { status: "ok"; items: C[]; next: string | null }
  | { status: "invalid_cursor" };

/** The comments of an object by their time, deleted ones included. after is the id of a comment. */
export async function selectCommentPage<C extends StoredComment>(
  client: PoolClient,
  kind: CommentKind<C>,
  objectId: string,
  input: CommentListInput,
): Promise<CommentPage<C>> {
  if (input.after !== null) {
    const last = await client.query(
      `SELECT 1 FROM ${kind.table} WHERE ${kind.objectColumn} = $1 AND id = $2`,
      [objectId, input.after],
    );
    if (!last.rowCount) return { status: "invalid_cursor" };
  }
  const [compare, direction] = input.descending ? ["<", "DESC"] : [">", "ASC"];
  const result = await client.query<C>(
    `SELECT ${kind.columns} FROM ${kind.table} c
      WHERE c.${kind.objectColumn} = $1
        AND ($2::uuid IS NULL OR (c.created_at, c.id) ${compare}${input.including ? "=" : ""}
             (SELECT l.created_at, l.id FROM ${kind.table} l WHERE l.id = $2))
      ORDER BY c.created_at ${direction}, c.id ${direction}
      LIMIT $3`,
    [objectId, input.after, input.limit + 1],
  );
  const items = result.rows.slice(0, input.limit);
  return {
    status: "ok",
    items,
    next: result.rows.length > input.limit ? items.at(-1)!.id : null,
  };
}

export type InvalidComment = {
  status: "invalid";
  field: "body";
  message: string;
};
/** For a text that isComment refuses. */
export const INVALID_COMMENT: InvalidComment = {
  status: "invalid",
  field: "body",
  message: `The comment is empty, longer than ${COMMENT_MAX_LENGTH} characters or holds characters that cannot be stored.`,
};

/** Tells whoever is mentioned anew, and everybody else of the change. */
async function announce<C extends StoredComment>(
  client: PoolClient,
  actor: Actor,
  kind: CommentKind<C>,
  workspaceId: string,
  comment: C,
  before = "",
): Promise<void> {
  const body = comment.body!;
  await notifyMentions(client, kind.table, comment.id, body, before);
  await kind.record(client, comment);
  await requestMissingPreviews(
    client,
    actor,
    workspaceId,
    textLinkAddresses(body),
  );
}

/** Shows a comment that was just inserted. The caller has checked its text with isComment. */
export async function announceComment<C extends StoredComment>(
  client: PoolClient,
  actor: Actor,
  kind: CommentKind<C>,
  workspaceId: string,
  commentId: string,
): Promise<C> {
  const comment = (await selectComment(client, kind, commentId))!;
  await announce(client, actor, kind, workspaceId, comment);
  return comment;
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

async function selectAccess<C extends StoredComment>(
  client: PoolClient,
  { table, may, writtenHere = "true" }: CommentKind<C>,
  commentId: string,
): Promise<CommentAccess | null> {
  const result = await client.query<CommentAccess>(
    `SELECT c.workspace_id AS "workspaceId", c.deleted_at IS NOT NULL AS deleted,
            ${may("project.comment")} AS "mayComment",
            ${may("project.manage")} AS "mayManage",
            ${writtenHere}
              AND c.created_by IS NOT DISTINCT FROM app.acting_account() AS "ownAccount",
            ${writtenHere}
              AND c.created_by IS NOT DISTINCT FROM app.acting_account()
              AND c.created_by_token IS NOT DISTINCT FROM app.acting_token() AS "sameActor"
       FROM ${table} c WHERE c.id = $1`,
    [commentId],
  );
  return result.rows[0] ?? null;
}

/** already_deleted: there is nothing left to change. */
export type CommentRefusal =
  { status: "not_found" | "forbidden" | "already_deleted" } | VersionConflict;

/**
 * Changes the text of an own comment. What an agent wrote only the same token changes, and what
 * the account wrote in person only the account in person. Otherwise the author shown would not be
 * the one whose words they are. An imported comment is nobody's own. The caller has checked the text
 * with isComment.
 */
export async function changeOwnComment<C extends StoredComment>(
  client: PoolClient,
  actor: Actor,
  kind: CommentKind<C>,
  commentId: string,
  input: { body: string; version: number },
): Promise<{ status: "changed"; comment: C } | CommentRefusal> {
  const access = await selectAccess(client, kind, commentId);
  if (!access) return { status: "not_found" };
  if (!access.mayComment || !access.sameActor) return { status: "forbidden" };
  if (access.deleted) return { status: "already_deleted" };
  const conflict = await lockVersion(
    client,
    kind.table,
    commentId,
    input.version,
  );
  if (conflict) return conflict;
  const before = (await selectComment(client, kind, commentId))!.body!;
  const changed = await client.query(
    `UPDATE ${kind.table} SET body = $2, edited_at = clock_timestamp()
      WHERE id = $1 AND body <> $2`,
    [commentId, input.body],
  );
  const comment = (await selectComment(client, kind, commentId))!;
  if (changed.rowCount) {
    await announce(client, actor, kind, access.workspaceId, comment, before);
  }
  return { status: "changed", comment };
}

/**
 * Deletes the text for good and leaves an entry without content. Own comments, including those of
 * the own agents, need project.comment, all others project.manage.
 */
export async function deleteStoredComment<C extends StoredComment>(
  client: PoolClient,
  kind: CommentKind<C>,
  commentId: string,
  version: number,
): Promise<{ status: "deleted"; comment: C } | CommentRefusal> {
  const access = await selectAccess(client, kind, commentId);
  if (!access) return { status: "not_found" };
  if (!access.mayManage && !(access.mayComment && access.ownAccount)) {
    return { status: "forbidden" };
  }
  if (access.deleted) return { status: "already_deleted" };
  const conflict = await lockVersion(client, kind.table, commentId, version);
  if (conflict) return conflict;
  await client.query(
    `UPDATE ${kind.table} SET body = '', deleted_at = clock_timestamp() WHERE id = $1`,
    [commentId],
  );
  const comment = (await selectComment(client, kind, commentId))!;
  await kind.record(client, comment);
  return { status: "deleted", comment };
}
