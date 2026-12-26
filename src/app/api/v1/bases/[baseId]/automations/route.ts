import {
  AUTOMATION_CORE_FIELDS,
  automationCursorSchema,
} from "@/lib/api/endpoints/automatisierung";
import {
  baseAutomationCreationSchema,
  baseAutomationListQuerySchema,
} from "@/lib/api/endpoints/base-automations";
import { baseParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  createBaseAutomation,
  listBaseAutomations,
  MAX_AUTOMATIONS,
} from "@/lib/automations";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const { limit, cursor, fields } = parseQuery(
      baseAutomationListQuerySchema,
      new URL(request.url),
    );
    const page = await listBaseAutomations(auth.actor, baseId, {
      limit,
      after: cursor ? decodeCursor(cursor, automationCursorSchema) : null,
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden();
    }
    const selected = selectFields(fields, AUTOMATION_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((automation) => project(automation, selected)),
      page.next && encodeCursor(page.next),
    );
  },
);

export const POST = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const body = await parseBody(baseAutomationCreationSchema, request);
    const result = await createBaseAutomation(auth.actor, baseId, body);
    switch (result.status) {
      case "created":
        return Response.json(result.automation, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden();
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "locked":
      case "restricted":
        throw errors.baseProtected(result.status);
      case "limit_reached":
        throw errors.conflict(
          `The base has ${MAX_AUTOMATIONS} rules already.`,
          undefined,
          "Delete one that is no longer needed.",
        );
    }
  },
);
