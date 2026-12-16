import {
  commentChangeSchema,
  commentParamsSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  changeComment,
  deleteComment,
  getComment,
  type CommentRefusal,
} from "@/lib/tasks";

export const dynamic = "force-dynamic";

function refuse(refusal: CommentRefusal, forbidden: string): never {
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
        return refuse(
          result,
          "Only whoever wrote a comment may change it, with the same token or in person.",
        );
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
      : refuse(result, "The account may not delete this comment.");
  },
);
