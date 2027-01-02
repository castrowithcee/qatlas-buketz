import {
  taskChangeSchema,
  taskParamsSchema,
  taskReadQuerySchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery, selectFields } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  TASK_FIELDS,
  deleteTask,
  getTask,
  prepareTaskChange,
  storeTaskChange,
  type TaskField,
} from "@/lib/tasks";
import { withLinks } from "@/app/api/v1/links";
import { converting } from "@/app/api/v1/pages/content-answer";
import { answerChange } from "../change-answer";
import { withContext } from "../context";
import { refuseDeletion } from "./deletion-refusal";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { fields } = parseQuery(taskReadQuerySchema, new URL(request.url));
    return withLinks(
      auth.actor,
      "task",
      taskId,
      selectFields(fields, TASK_FIELDS),
      (own) =>
        withContext(auth.actor, own, (ofTask) =>
          getTask(auth.actor, taskId, ofTask as TaskField[]),
        ),
    );
  },
);

export const PATCH = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { taskId } = parseInput(taskParamsSchema, params, "parameter");
      const { version, ...change } = await parseBody(taskChangeSchema, request);
      const { description, descriptionRevision, ...others } = change;
      const mayLackVersion =
        description !== undefined &&
        descriptionRevision !== undefined &&
        Object.keys(others).length === 0 &&
        version === undefined &&
        !request.headers.has("if-match");
      return converting(
        prepareTaskChange(auth.actor, taskId, {
          ...change,
          version: mayLackVersion
            ? undefined
            : requestedVersion(request, version),
        }),
      );
    },
  },
  async ({ auth }, change) =>
    answerChange(
      await converting(storeTaskChange(auth.actor, change)),
      "The account may not edit this task.",
    ),
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const result = await deleteTask(
      auth.actor,
      taskId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "deleted":
        return Response.json({ ...result.task, subtree: result.subtree });
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return refuseDeletion(result);
    }
  },
);
