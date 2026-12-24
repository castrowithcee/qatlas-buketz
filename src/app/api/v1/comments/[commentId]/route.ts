import {
  NOT_THE_AUTHOR,
  NOT_TO_DELETE,
  throwCommentRefusal,
} from "@/app/api/v1/comment-answer";
import {
  commentChangeSchema,
  commentParamsSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeComment, deleteComment, getComment } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { commentId } = parseInput(commentParamsSchema, params, "parameter");
  const comment = await getComment(auth.actor, commentId);
  if (!comment) throw errors.notFound();
  return Response.json(comment);
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { commentId } = parseInput(commentParamsSchema, params, "parameter");
    const { version, body } = await parseBody(commentChangeSchema, request);
    const result = await changeComment(auth.actor, commentId, {
      body,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.comment);
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      default:
        return throwCommentRefusal(result, NOT_THE_AUTHOR);
    }
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { commentId } = parseInput(commentParamsSchema, params, "parameter");
    const result = await deleteComment(
      auth.actor,
      commentId,
      requestedVersion(request),
    );
    return result.status === "deleted"
      ? Response.json(result.comment)
      : throwCommentRefusal(result, NOT_TO_DELETE);
  },
);
