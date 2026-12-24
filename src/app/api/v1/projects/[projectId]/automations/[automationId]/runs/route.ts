import {
  automationParamsSchema,
  RUN_CORE_FIELDS,
  runCursorSchema,
  runListQuerySchema,
} from "@/lib/api/endpoints/automatisierung";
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
import { listAutomationRuns } from "@/lib/automations";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId, automationId } = parseInput(
      automationParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields } = parseQuery(
      runListQuerySchema,
      new URL(request.url),
    );
    const page = await listAutomationRuns(auth.actor, projectId, automationId, {
      limit,
      after: cursor ? decodeCursor(cursor, runCursorSchema) : null,
    });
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
