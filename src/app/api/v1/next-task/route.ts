import { claimNextTask, getNextTask } from "@/lib/agent-work";
import {
  nextTaskClaimSchema,
  nextTaskQuerySchema,
} from "@/lib/api/endpoints/agentenarbeit";
import { errors } from "@/lib/api/errors";
import { parseBody } from "@/lib/api/input";
import { parseQuery, selectFields } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { TASK_FIELDS, type TaskField } from "@/lib/tasks";

export const dynamic = "force-dynamic";

const taskFields = (fields: string | undefined) =>
  selectFields(fields, TASK_FIELDS) as TaskField[];

export const GET = apiRoute({ access: "any" }, async ({ request, auth }) => {
  const url = new URL(request.url);
  if (url.searchParams.has("claim")) {
    throw errors.invalidRequest(
      "GET does not claim a task.",
      "claim",
      "Send POST /api/v1/next-task with the filters and 'minutes' in the body.",
    );
  }
  const { fields, ...filter } = parseQuery(nextTaskQuerySchema, url);
  return Response.json({
    task: await getNextTask(auth.actor, filter, taskFields(fields)),
  });
});

export const POST = apiRoute({ access: "any" }, async ({ request, auth }) => {
  const { minutes, fields, ...filter } = await parseBody(
    nextTaskClaimSchema,
    request,
  );
  return Response.json({
    task: await claimNextTask(auth.actor, filter, minutes, taskFields(fields)),
  });
});
