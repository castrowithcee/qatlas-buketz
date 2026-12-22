import {
  VERSION_CORE_FIELDS,
  taskParamsSchema,
  versionCursorSchema,
  versionListQuerySchema,
} from "@/lib/api/endpoints/aufgaben";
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
import { listVersions } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { limit, cursor, fields, order } = parseQuery(
      versionListQuerySchema,
      new URL(request.url),
    );
    const page = await listVersions(auth.actor, taskId, {
      descending: order === "desc",
      limit,
      after: cursor
        ? decodeCursor(cursor, versionCursorSchema(order)).number
        : null,
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden(
          "The account may not see the versions of this task.",
        );
    }
    const selected = selectFields(fields, VERSION_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((entry) => project(entry, selected)),
      page.next ? encodeCursor({ order, number: page.next }) : null,
    );
  },
);
