import {
  FILE_USAGE_FIELDS,
  fileParamsSchema,
  fileUsageCursorSchema,
  fileUsageListQuerySchema,
} from "@/lib/api/endpoints/dateien";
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
import { listFileUsages } from "@/lib/files";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { fileId } = parseInput(fileParamsSchema, params, "parameter");
    const query = parseQuery(fileUsageListQuerySchema, new URL(request.url));
    const list = await listFileUsages(auth.actor, fileId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, fileUsageCursorSchema)
        : null,
    });
    if (!list) throw errors.notFound();
    const fields = selectFields(query.fields, FILE_USAGE_FIELDS);
    return listResponse(
      request,
      list.items.map((item) => project(item, fields)),
      list.next ? encodeCursor(list.next) : null,
      list.hidden === undefined ? {} : { hidden: list.hidden },
    );
  },
);
