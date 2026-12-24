import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  announceComment,
  changeOwnComment,
  deleteStoredComment,
  INVALID_COMMENT,
  selectComment,
  selectCommentPage,
  type CommentKind,
  type CommentListInput,
  type CommentPage,
  type CommentRefusal,
  type InvalidComment,
} from "@/lib/comments";
import { withActingAccount } from "@/lib/db";
import { recordChange } from "@/lib/sync";
import { isComment } from "@/lib/tasks/rules";
import { entryActor, instant, type EntryActor } from "@/lib/tasks/sql";
import { UUID } from "./shared";

/**
 * Comments on an entry, by the same rules as those of a task. Whoever sees the base reads them, writing
 * needs project.comment there and a base that is not archived. A comment is an object of its own and
 * changes nothing of the entry.
 */

/** An entry with the table and base it is asked for in. In any other it does not exist. */
export type BaseEntryRef = { baseId: string; tableId: string; entryId: string };

export type BaseComment = {
  id: string;
  /** Id of the entry. */
  entry: string;
  author: EntryActor;
  /** Markdown, untrusted. Null once the comment is deleted. */
  body: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  version: number;
};

const KIND: CommentKind<BaseComment> = {
  table: "base_comment",
  objectColumn: "entry_id",
  columns: `c.id, c.entry_id AS entry, ${entryActor("c")} AS author,
  CASE WHEN c.deleted_at IS NULL THEN c.body END AS body,
  ${instant("c.created_at")} AS "createdAt", ${instant("c.edited_at")} AS "editedAt",
  ${instant("c.deleted_at")} AS "deletedAt", c.version`,
  may: (permission) => `app.has_place_permission(c.base_id, '${permission}')`,
  async record(client, { id, version }) {
    const { rows } = await client.query<{
      workspaceId: string;
      baseId: string;
    }>(
      `SELECT workspace_id AS "workspaceId", base_id AS "baseId" FROM base_comment WHERE id = $1`,
      [id],
    );
    const { workspaceId, baseId } = rows[0]!;
    await recordChange(client, {
      workspaceId,
      projectId: baseId,
      objectType: "base_comment",
      objectId: id,
      kind: "upsert",
      version,
    });
  },
};

/** The workspace of the entry; null when it does not exist there for the actor. */
async function findEntry(
  client: PoolClient,
  { baseId, tableId, entryId }: BaseEntryRef,
): Promise<string | null> {
  if (![baseId, tableId, entryId].every((id) => UUID.test(id))) return null;
  const { rows } = await client.query<{ workspaceId: string }>(
    `SELECT workspace_id AS "workspaceId" FROM base_entry
      WHERE id = $1 AND table_id = $2 AND base_id = $3 AND app.sees_base_entry(id)`,
    [entryId, tableId, baseId],
  );
  return rows[0]?.workspaceId ?? null;
}

/** Whether the entry exists there for the actor. */
export const seesBaseEntry = (
  actor: Actor,
  ref: BaseEntryRef,
): Promise<boolean> =>
  withActingAccount(
    actor,
    async (client) => (await findEntry(client, ref)) !== null,
  );

async function findComment(
  client: PoolClient,
  ref: BaseEntryRef,
  commentId: string,
): Promise<BaseComment | null> {
  if (!UUID.test(commentId) || !(await findEntry(client, ref))) return null;
  const comment = await selectComment(client, KIND, commentId);
  return comment?.entry === ref.entryId.toLowerCase() ? comment : null;
}

/** Null when the comment does not exist at this entry for the actor. */
export const getBaseComment = (
  actor: Actor,
  ref: BaseEntryRef,
  commentId: string,
): Promise<BaseComment | null> =>
  withActingAccount(actor, (client) => findComment(client, ref, commentId));

export type ListBaseCommentsResult =
  CommentPage<BaseComment> | { status: "not_found" };

/** The comments of an entry by their time, deleted ones included. after is the id of a comment. */
export function listBaseComments(
  actor: Actor,
  ref: BaseEntryRef,
  input: CommentListInput,
): Promise<ListBaseCommentsResult> {
  return withActingAccount<ListBaseCommentsResult>(actor, async (client) =>
    (await findEntry(client, ref))
      ? selectCommentPage(client, KIND, ref.entryId, input)
      : { status: "not_found" },
  );
}

type Closed = { status: "forbidden" } | { status: "archived" };

/** Keeps the base open until the end of the transaction, or tells why nothing can be written. */
async function holdEntry(
  client: PoolClient,
  { entryId }: BaseEntryRef,
): Promise<Closed | null> {
  const { rows } = await client.query<{ open: boolean | null }>(
    "SELECT app.hold_commented_entry($1) AS open",
    [entryId],
  );
  const { open } = rows[0]!;
  if (open) return null;
  return { status: open === null ? "forbidden" : "archived" };
}

export type AddBaseCommentResult =
  | { status: "created"; comment: BaseComment }
  | { status: "not_found" }
  | Closed
  | InvalidComment;

export async function addBaseComment(
  actor: Actor,
  ref: BaseEntryRef,
  body: string,
): Promise<AddBaseCommentResult> {
  if (!isComment(body)) return INVALID_COMMENT;
  return withActingAccount<AddBaseCommentResult>(actor, async (client) => {
    const workspaceId = await findEntry(client, ref);
    if (!workspaceId) return { status: "not_found" };
    const closed = await holdEntry(client, ref);
    if (closed) return closed;
    const id = randomUUID();
    await client.query(
      "INSERT INTO base_comment (id, entry_id, body) VALUES ($1, $2, $3)",
      [id, ref.entryId, body],
    );
    const comment = await announceComment(client, actor, KIND, workspaceId, id);
    return { status: "created", comment };
  });
}

export type BaseCommentRefusal = CommentRefusal | Closed;
export type ChangeBaseCommentResult =
  | { status: "changed"; comment: BaseComment }
  | InvalidComment
  | BaseCommentRefusal;
export type DeleteBaseCommentResult =
  { status: "deleted"; comment: BaseComment } | BaseCommentRefusal;

/** Changes the text of an own comment, see changeOwnComment. */
export async function changeBaseComment(
  actor: Actor,
  ref: BaseEntryRef,
  commentId: string,
  input: { body: string; version: number },
): Promise<ChangeBaseCommentResult> {
  if (!isComment(input.body)) return INVALID_COMMENT;
  return withActingAccount<ChangeBaseCommentResult>(actor, async (client) => {
    if (!(await findComment(client, ref, commentId))) {
      return { status: "not_found" };
    }
    return (
      (await holdEntry(client, ref)) ??
      changeOwnComment(client, actor, KIND, commentId, input)
    );
  });
}

/** Deletes the text for good and leaves an entry without content, see deleteStoredComment. */
export function deleteBaseComment(
  actor: Actor,
  ref: BaseEntryRef,
  commentId: string,
  version: number,
): Promise<DeleteBaseCommentResult> {
  return withActingAccount<DeleteBaseCommentResult>(actor, async (client) => {
    if (!(await findComment(client, ref, commentId))) {
      return { status: "not_found" };
    }
    return (
      (await holdEntry(client, ref)) ??
      deleteStoredComment(client, KIND, commentId, version)
    );
  });
}
