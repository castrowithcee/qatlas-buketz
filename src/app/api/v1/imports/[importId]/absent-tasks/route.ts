import {
  ABSENT_TASK_FIELDS,
  absentTaskCursorSchema,
  absentTaskListQuerySchema,
  importParamsSchema,
} from "@/lib/api/endpoints/uebernahme";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listAbsentTasks } from "@/lib/import";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(importParamsSchema, params, "parameter");
    const { limit, cursor, fields } = parseQuery(
      absentTaskListQuerySchema,
      new URL(request.url),
    );
    const page = await listAbsentTasks(auth.actor, importId, {
      limit,
      after: cursor
        ? decodeCursor(cursor, absentTaskCursorSchema).taskId
        : null,
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "not_shown":
        throw errors.conflict(
          "The import is not executed.",
          undefined,
          "Read the status of the import. Wait while it is executing, otherwise execute its preview first.",
        );
    }
    const selected = selectFields(fields, ABSENT_TASK_FIELDS);
    return listResponse(
      request,
      page.items.map((task) => project(task, selected)),
      page.next && encodeCursor({ taskId: page.next }),
      { version: page.version },
    );
  },
);
