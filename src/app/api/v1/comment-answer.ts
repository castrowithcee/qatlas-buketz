import {
  COMMENT_CORE_FIELDS,
  entryCursorSchema,
  type commentListQuerySchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import type {
  CommentListInput,
  CommentPage,
  CommentRefusal,
} from "@/lib/comments";

/** Answers about comments, the same for those of a task and of an entry of a base. */

export async function commentListResponse(
  request: Request,
  querySchema: typeof commentListQuerySchema,
  load: (
    input: CommentListInput,
  ) => Promise<CommentPage<Record<string, unknown>> | { status: "not_found" }>,
): Promise<Response> {
  const { limit, cursor, fields, order } = parseQuery(
    querySchema,
    new URL(request.url),
  );
  const page = await load({
    descending: order === "desc",
    limit,
    after: cursor ? decodeCursor(cursor, entryCursorSchema(order)).id : null,
  });
  switch (page.status) {
    case "not_found":
      throw errors.notFound();
    case "invalid_cursor":
      throw errors.invalidRequest(
        "The cursor is not valid.",
        "cursor",
        "Request the start again without 'cursor'.",
      );
  }
  const selected = selectFields(fields, COMMENT_CORE_FIELDS);
  return listResponse(
    request,
    page.items.map((comment) => project(comment, selected)),
    page.next ? encodeCursor({ order, id: page.next }) : null,
  );
}

export const NOT_THE_AUTHOR =
  "Only whoever wrote a comment may change it, with the same token or in person.";
export const NOT_TO_DELETE = "The account may not delete this comment.";

export function throwCommentRefusal(
  refusal: CommentRefusal,
  forbidden: string,
): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(forbidden);
    case "already_deleted":
      throw errors.conflict(
        "The comment is deleted.",
        undefined,
        "Write a new comment instead.",
      );
    case "version_conflict":
      throw errors.versionConflict(refusal.currentVersion);
  }
}
