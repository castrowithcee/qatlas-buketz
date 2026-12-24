import {
  AUTOMATION_CORE_FIELDS,
  automationCreationSchema,
  automationCursorSchema,
  automationListQuerySchema,
} from "@/lib/api/endpoints/automatisierung";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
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
  createAutomation,
  listAutomations,
  MAX_AUTOMATIONS,
} from "@/lib/automations";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const { limit, cursor, fields } = parseQuery(
      automationListQuerySchema,
      new URL(request.url),
    );
    const page = await listAutomations(auth.actor, projectId, {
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
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const body = await parseBody(automationCreationSchema, request);
    const result = await createAutomation(auth.actor, projectId, body);
    switch (result.status) {
      case "created":
        return Response.json(result.automation, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden();
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "limit_reached":
        throw errors.conflict(
          `The project has ${MAX_AUTOMATIONS} rules already.`,
          undefined,
          "Delete one that is no longer needed.",
        );
    }
  },
);
