import { z } from "zod";
import type { Endpoint } from "../contract";
import { listQuery } from "../query";
import {
  actorSchema,
  changedCommentSchema,
  COMMENT_CORE_FIELDS,
  commentParts,
  entryOrder,
  newCommentSchema,
} from "./aufgaben";
import { baseEntryParamsSchema } from "./base-entries";

/** The comments on an entry of a base, part of the area of the bases. */

const ENTRY = "/api/v1/bases/{baseId}/tables/{tableId}/entries/{entryId}";
const COMMENTS = `${ENTRY}/comments`;
const COMMENT = `${COMMENTS}/{commentId}`;
const MENTIONABLE = `${ENTRY}/mentionable`;
const ARCHIVED = "An archived base answers 409 base_archived.";

const baseCommentShape = {
  ...commentParts(MENTIONABLE),
  entry: z.uuid().meta({ description: "Id of the entry." }),
  author: actorSchema,
};
const baseCommentSchema = z.object(baseCommentShape);
export const baseCommentListQuerySchema = listQuery(
  Object.keys(baseCommentShape),
  COMMENT_CORE_FIELDS,
).extend({ order: entryOrder });
export const baseCommentParamsSchema = baseEntryParamsSchema.extend({
  commentId: z.uuid(),
});
export const baseCommentCreationSchema = newCommentSchema(MENTIONABLE);
export const baseCommentChangeSchema = changedCommentSchema(MENTIONABLE);

export const baseCommentEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: COMMENTS,
    summary: "The comments of an entry",
    description:
      "For everybody who may see the base. Deleted comments stay in the list without their text.",
    params: baseEntryParamsSchema,
    query: baseCommentListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(baseCommentSchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
  {
    method: "POST",
    path: COMMENTS,
    summary: "Comment on an entry",
    description: `Needs the permission to comment in the base, not the one to edit. The entry and its version stay as they are. ${ARCHIVED}`,
    params: baseEntryParamsSchema,
    body: baseCommentCreationSchema,
    responses: { 201: baseCommentSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: COMMENT,
    summary: "One comment of an entry",
    description: "For everybody who may see the base.",
    params: baseCommentParamsSchema,
    responses: { 200: baseCommentSchema },
  },
  {
    method: "PATCH",
    path: COMMENT,
    summary: "Change an own comment of an entry",
    description: `Only for whoever wrote it: a token changes what was written with it, the account in person what it wrote itself. Needs the permission to comment. 409 also for a deleted comment. ${ARCHIVED}`,
    params: baseCommentParamsSchema,
    body: baseCommentChangeSchema,
    responses: { 200: baseCommentSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: COMMENT,
    right: "delete",
    summary: "Delete a comment of an entry",
    description: `Removes the text for good, a comment without it stays. Own comments need the permission to comment, all others the one to manage the base. Needs the version in If-Match. 409 also for a comment that is already deleted. ${ARCHIVED}`,
    params: baseCommentParamsSchema,
    responses: { 200: baseCommentSchema },
    versioned: true,
  },
];
