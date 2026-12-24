import { archived } from "@/app/api/v1/bases/answer";
import { commentListResponse } from "@/app/api/v1/comment-answer";
import {
  baseCommentCreationSchema,
  baseCommentListQuerySchema,
} from "@/lib/api/endpoints/base-comments";
import { baseEntryParamsSchema } from "@/lib/api/endpoints/base-entries";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { addBaseComment, listBaseComments } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, ({ request, auth, params }) => {
  const ref = parseInput(baseEntryParamsSchema, params, "parameter");
  return commentListResponse(request, baseCommentListQuerySchema, (input) =>
    listBaseComments(auth.actor, ref, input),
  );
});

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const ref = parseInput(baseEntryParamsSchema, params, "parameter");
    const { body } = await parseBody(baseCommentCreationSchema, request);
    const result = await addBaseComment(auth.actor, ref, body);
    switch (result.status) {
      case "created":
        return Response.json(result.comment, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not comment in this base.");
      case "archived":
        throw archived();
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
    }
  },
);
