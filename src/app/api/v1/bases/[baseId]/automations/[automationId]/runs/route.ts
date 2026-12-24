import {
  RUN_CORE_FIELDS,
  runCursorSchema,
} from "@/lib/api/endpoints/automatisierung";
import {
  baseAutomationParamsSchema,
  baseRunListQuerySchema,
} from "@/lib/api/endpoints/base-automations";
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
import { listBaseAutomationRuns } from "@/lib/automations";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, automationId } = parseInput(
      baseAutomationParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields } = parseQuery(
      baseRunListQuerySchema,
      new URL(request.url),
    );
    const page = await listBaseAutomationRuns(
      auth.actor,
      baseId,
      automationId,
      {
        limit,
        after: cursor ? decodeCursor(cursor, runCursorSchema) : null,
      },
    );
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden();
    }
    const selected = selectFields(fields, RUN_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((run) => project(run, selected)),
      page.next && encodeCursor(page.next),
    );
  },
);
