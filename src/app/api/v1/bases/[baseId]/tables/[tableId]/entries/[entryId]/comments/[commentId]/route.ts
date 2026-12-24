import { archived } from "@/app/api/v1/bases/answer";
import {
  NOT_THE_AUTHOR,
  NOT_TO_DELETE,
  throwCommentRefusal,
} from "@/app/api/v1/comment-answer";
import {
  baseCommentChangeSchema,
  baseCommentParamsSchema,
} from "@/lib/api/endpoints/base-comments";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute, type ApiContext } from "@/lib/api/route";
import {
  changeBaseComment,
  deleteBaseComment,
  getBaseComment,
} from "@/lib/bases";

export const dynamic = "force-dynamic";

function target({ params }: ApiContext) {
  const { commentId, ...ref } = parseInput(
    baseCommentParamsSchema,
    params,
    "parameter",
  );
  return { commentId, ref };
}

export const GET = apiRoute({ access: "any" }, async (context) => {
  const { commentId, ref } = target(context);
  const comment = await getBaseComment(context.auth.actor, ref, commentId);
  if (!comment) throw errors.notFound();
  return Response.json(comment);
});

export const PATCH = apiRoute({ access: "any" }, async (context) => {
  const { request, auth } = context;
  const { commentId, ref } = target(context);
  const { version, body } = await parseBody(baseCommentChangeSchema, request);
  const result = await changeBaseComment(auth.actor, ref, commentId, {
    body,
    version: requestedVersion(request, version),
  });
  switch (result.status) {
    case "changed":
      return Response.json(result.comment);
    case "invalid":
      throw errors.invalidRequest(result.message, result.field);
    case "archived":
      throw archived();
    default:
      return throwCommentRefusal(result, NOT_THE_AUTHOR);
  }
});

export const DELETE = apiRoute({ access: "any" }, async (context) => {
  const { request, auth } = context;
  const { commentId, ref } = target(context);
  const result = await deleteBaseComment(
    auth.actor,
    ref,
    commentId,
    requestedVersion(request),
  );
  switch (result.status) {
    case "deleted":
      return Response.json(result.comment);
    case "archived":
      throw archived();
    default:
      return throwCommentRefusal(result, NOT_TO_DELETE);
  }
});
