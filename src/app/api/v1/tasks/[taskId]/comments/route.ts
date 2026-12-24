import { commentListResponse } from "@/app/api/v1/comment-answer";
import {
  commentCreationSchema,
  commentListQuerySchema,
  taskParamsSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { addComment, listComments } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, ({ request, auth, params }) => {
  const { taskId } = parseInput(taskParamsSchema, params, "parameter");
  return commentListResponse(request, commentListQuerySchema, (input) =>
    listComments(auth.actor, taskId, input),
  );
});

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { body } = await parseBody(commentCreationSchema, request);
    const result = await addComment(auth.actor, taskId, body);
    switch (result.status) {
      case "created":
        return Response.json(result.comment, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not comment on this task.");
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
    }
  },
);
