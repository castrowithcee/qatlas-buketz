import {
  TRASH_FIELDS,
  trashCursorSchema,
  trashListQuerySchema,
} from "@/lib/api/endpoints/aufgaben";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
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
import { listTrashedTasks } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const { limit, cursor, fields } = parseQuery(
      trashListQuerySchema,
      new URL(request.url),
    );
    const page = await listTrashedTasks(auth.actor, projectId, {
      limit,
      after: cursor ? decodeCursor(cursor, trashCursorSchema) : null,
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit in this project.");
    }
    const selected = selectFields(fields, TRASH_FIELDS);
    return listResponse(
      request,
      page.items.map((item) => project(item, selected)),
      page.next && encodeCursor(page.next),
    );
  },
);
